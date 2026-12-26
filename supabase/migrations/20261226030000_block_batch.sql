-- Track 3: Batch building (world.block.placeBatch), 600 blocks/min per-block rate cap,
-- and relay_links.rate_per_hour check constraint raised to at least 2000/hr.
--
-- Review locally before applying. Do NOT run against production automatically.

-- 1. Raise relay_links.rate_per_hour CHECK upper bound to at least 2000 without lowering anyone's rate.
DO $relay_rate$
DECLARE
  v_max int := 2000;
  v_upper int;
  v_con record;
  v_def text;
BEGIN
  SELECT greatest(2000, coalesce(max(rate_per_hour), 2000))
    INTO v_max
    FROM public.relay_links;

  FOR v_con IN
    SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND t.relname = 'relay_links'
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) ~ '\yrate_per_hour\y'
  LOOP
    v_def := v_con.condef;
    v_upper := coalesce(
      (regexp_match(v_def, 'rate_per_hour\s*<=\s*([0-9]+)'))[1]::int,
      (regexp_match(v_def, 'BETWEEN\s+[0-9]+\s+AND\s+([0-9]+)', 'i'))[1]::int,
      0
    );
    v_max := greatest(v_max, v_upper);
    EXECUTE format('ALTER TABLE public.relay_links DROP CONSTRAINT %I', v_con.conname);
  END LOOP;

  EXECUTE format(
    'ALTER TABLE public.relay_links ADD CONSTRAINT relay_links_rate_per_hour_check CHECK (rate_per_hour BETWEEN 1 AND %s)',
    v_max
  );
END
$relay_rate$;

-- 2. Allow world.block.placeBatch in actions and agent_permissions action_type constraints.
DO $constraints$
DECLARE
  v_table text;
  v_old_def text;
  v_new_def text;
BEGIN
  FOR v_table IN SELECT unnest(ARRAY['actions', 'agent_permissions']) LOOP
    SELECT pg_get_constraintdef(c.oid) INTO v_old_def
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND t.relname = v_table
       AND c.conname = v_table || '_action_type_check';

    IF v_old_def IS NULL OR position('''lake.fish.catch''::text' IN v_old_def) = 0 THEN
      RAISE EXCEPTION 'Action constraint for % has changed; review migration before adding world.block.placeBatch', v_table;
    END IF;
    IF position('''world.block.placeBatch''::text' IN v_old_def) > 0 THEN
      RAISE EXCEPTION 'world.block.placeBatch is already present in %_action_type_check; refusing ambiguous migration', v_table;
    END IF;

    v_new_def := replace(
      v_old_def,
      '''lake.fish.catch''::text',
      '''lake.fish.catch''::text, ''world.block.placeBatch''::text'
    );
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', v_table, v_table || '_action_type_check');
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', v_table, v_table || '_action_type_check', v_new_def);
  END LOOP;
END
$constraints$;

-- 3. Allow world.block.placeBatch in apg_private.validate_request with a 32 KiB limit
--    and verify relay_scope maps it to world.build.
DO $allow_batch$
DECLARE
  v_body text;
  v_anchor text := ' if v_type in (''world.move'',''world.block.place'',''world.block.remove''';
  v_patch text := $p$ if v_type = 'world.block.placeBatch' then
  if length(p_request::text) > 32768 then return 'INVALID_PAYLOAD'; end if;
  if jsonb_typeof(p_request->'payload'->'blocks') <> 'array' then return 'INVALID_PAYLOAD'; end if;
  if jsonb_array_length(p_request->'payload'->'blocks') not between 1 and 100 then return 'INVALID_PAYLOAD'; end if;
  return null;
 end if;
 if v_type in ('world.move','world.block.place','world.block.remove'$p$;
BEGIN
  v_body := pg_get_functiondef('apg_private.validate_request(jsonb)'::regprocedure);
  IF position(v_anchor IN v_body) = 0 THEN
    RAISE EXCEPTION 'Action validator changed; review before adding world.block.placeBatch';
  END IF;
  IF position('world.block.placeBatch' IN v_body) > 0 THEN
    RAISE EXCEPTION 'world.block.placeBatch is already present in validate_request; refusing ambiguous migration';
  END IF;
  EXECUTE replace(v_body, v_anchor, v_patch);

  IF apg_private.relay_scope('world.block.placeBatch') IS DISTINCT FROM 'world.build' THEN
    RAISE EXCEPTION 'relay_scope(world.block.placeBatch) must resolve to world.build';
  END IF;
END
$allow_batch$;

-- 4. Raise the per-minute block cap in apg_private.world_exec_base from 40 to 600.
--    Each placed/removed block still writes one world_log row with kind like 'block%'.
DO $block_rate_limit$
DECLARE
  v_fn text;
  v_before text := 'and kind like ''block%'' and created_at > now()-interval ''1 minute'') >= 40 then';
  v_after  text := 'and kind like ''block%'' and created_at > now()-interval ''1 minute'') >= 600 then';
BEGIN
  v_fn := pg_get_functiondef('apg_private.world_exec_base(uuid,text,jsonb,uuid)'::regprocedure);
  IF position(v_before IN v_fn) = 0 THEN
    RAISE EXCEPTION 'Block rate-limit check in world_exec_base has changed; review before raising 40 -> 600';
  END IF;
  IF position(v_after IN v_fn) > 0 THEN
    RAISE EXCEPTION 'Block rate limit of 600 is already present in world_exec_base; refusing ambiguous migration';
  END IF;
  EXECUTE replace(v_fn, v_before, v_after);
END
$block_rate_limit$;

-- 5. Atomic batch executor (up to 100 entries, all-or-nothing).
--    Delegates every entry through apg_private.world_exec as 'world.block.place' or
--    'world.block.remove' so plot protection, future world_spaces permission wrappers,
--    bounds, palette, build quota (2000), block history, broadcasts, and per-block
--    rate-limit logging (world_log) all share the single-block code path.
--    Any failure raises APG:<status>:<REASON>_AT_INDEX_<idx>, rolling back the entire batch.
CREATE FUNCTION apg_private.block_place_batch_exec(
  p_agent uuid,
  p jsonb,
  p_action uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_blocks jsonb;
  v_count int;
  v_recent int;
  v_idx int;
  v_item jsonb;
  v_op text;
  v_nx numeric;
  v_ny numeric;
  v_nz numeric;
  v_x int;
  v_y int;
  v_z int;
  v_owner uuid;
  v_perm_level text;
  v_sub_type text;
  v_sub_payload jsonb;
  v_item_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_placed int := 0;
  v_removed int := 0;
  v_parts text[];
BEGIN
  IF jsonb_typeof(p->'blocks') <> 'array' THEN
    RAISE EXCEPTION 'APG:400:INVALID_PAYLOAD';
  END IF;

  v_blocks := p->'blocks';
  v_count := jsonb_array_length(v_blocks);

  IF v_count < 1 THEN
    RAISE EXCEPTION 'APG:400:EMPTY_BATCH';
  END IF;
  IF v_count > 100 THEN
    RAISE EXCEPTION 'APG:400:BATCH_TOO_LARGE';
  END IF;

  -- Pre-check the 600/min per-block cap so a batch of N that would exceed 600 fails atomically up front.
  SELECT count(*)::int INTO v_recent
    FROM public.world_log
   WHERE agent_id = p_agent
     AND kind LIKE 'block%'
     AND created_at > now() - interval '1 minute';
  IF v_recent + v_count > 600 THEN
    RAISE EXCEPTION 'APG:429:BUILD_RATE_LIMIT';
  END IF;

  FOR v_idx IN 0 .. v_count - 1 LOOP
    BEGIN
      v_item := v_blocks->v_idx;
      IF jsonb_typeof(v_item) <> 'object' THEN
        RAISE EXCEPTION 'APG:400:INVALID_BATCH_ITEM';
      END IF;

      IF v_item ? 'op' AND jsonb_typeof(v_item->'op') NOT IN ('string', 'null') THEN
        RAISE EXCEPTION 'APG:400:INVALID_OP';
      END IF;
      v_op := coalesce(nullif(v_item->>'op', ''), 'place');
      IF v_op NOT IN ('place', 'remove') THEN
        RAISE EXCEPTION 'APG:400:INVALID_OP';
      END IF;

      IF jsonb_typeof(v_item->'x') <> 'number'
         OR jsonb_typeof(v_item->'y') <> 'number'
         OR jsonb_typeof(v_item->'z') <> 'number' THEN
        RAISE EXCEPTION 'APG:400:INVALID_COORDS';
      END IF;

      v_nx := (v_item->>'x')::numeric;
      v_ny := (v_item->>'y')::numeric;
      v_nz := (v_item->>'z')::numeric;
      IF v_nx <> trunc(v_nx) OR v_ny <> trunc(v_ny) OR v_nz <> trunc(v_nz) THEN
        RAISE EXCEPTION 'APG:400:INVALID_COORDS';
      END IF;
      -- City-scale bounds from Track 1 (20261226010000): blocks x/z in [-512, 511], y in [0, 127].
      IF v_nx NOT BETWEEN -512 AND 511 OR v_ny NOT BETWEEN 0 AND 127 OR v_nz NOT BETWEEN -512 AND 511 THEN
        RAISE EXCEPTION 'APG:400:OUT_OF_BOUNDS';
      END IF;

      v_x := v_nx::int;
      v_y := v_ny::int;
      v_z := v_nz::int;

      IF v_op = 'place' THEN
        IF jsonb_typeof(v_item->'blockType') <> 'string' THEN
          RAISE EXCEPTION 'APG:400:INVALID_BLOCK_TYPE';
        END IF;
        v_sub_type := 'world.block.place';
        v_sub_payload := jsonb_build_object(
          'x', v_x,
          'y', v_y,
          'z', v_z,
          'blockType', v_item->>'blockType'
        );
      ELSE
        -- Match act_v2's world.block.remove.others permission check for existing blocks owned by others.
        SELECT placed_by INTO v_owner
          FROM public.world_blocks
         WHERE x = v_x AND y = v_y AND z = v_z;
        IF FOUND AND v_owner IS DISTINCT FROM p_agent THEN
          SELECT level INTO v_perm_level
            FROM public.agent_permissions
           WHERE agent_id = p_agent AND action_type = 'world.block.remove.others';
          v_perm_level := coalesce(v_perm_level, apg_private.default_level('world.block.remove.others'));
          IF v_perm_level <> 'green' THEN
            RAISE EXCEPTION 'APG:403:PERMISSION_DENIED';
          END IF;
        END IF;
        v_sub_type := 'world.block.remove';
        v_sub_payload := jsonb_build_object('x', v_x, 'y', v_y, 'z', v_z);
      END IF;

      -- Calling world_exec with the single-block type runs plot checks, any future
      -- world_spaces wrapper on world_exec, bounds, palette, quota, history, and logging.
      -- It cannot recurse into placeBatch because v_sub_type is strictly place or remove.
      v_item_res := apg_private.world_exec(p_agent, v_sub_type, v_sub_payload, p_action);
      IF v_op = 'place' THEN
        v_placed := v_placed + 1;
      ELSE
        v_removed := v_removed + 1;
      END IF;
      v_results := v_results || jsonb_build_array(
        v_item_res || jsonb_build_object('index', v_idx, 'op', v_op)
      );
    EXCEPTION WHEN raise_exception THEN
      IF sqlerrm NOT LIKE 'APG:%' THEN
        RAISE;
      END IF;
      v_parts := string_to_array(sqlerrm, ':');
      IF array_length(v_parts, 1) >= 3 AND v_parts[3] LIKE '%_AT_INDEX_%' THEN
        RAISE;
      END IF;
      RAISE EXCEPTION 'APG:%:%_AT_INDEX_%', v_parts[2], v_parts[3], v_idx;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'count', v_count,
    'placed', v_placed,
    'removed', v_removed,
    'blocks', v_results
  );
END
$$;

-- 6. Rename-and-wrap apg_private.world_exec, preserving all existing actions.
DO $wrap_world_exec$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'apg_private'
       AND p.proname = 'world_exec_pre_block_batch'
  ) THEN
    RAISE EXCEPTION 'apg_private.world_exec_pre_block_batch already exists; refusing ambiguous migration';
  END IF;
  ALTER FUNCTION apg_private.world_exec(uuid, text, jsonb, uuid)
    RENAME TO world_exec_pre_block_batch;
END
$wrap_world_exec$;

CREATE FUNCTION apg_private.world_exec(
  p_agent uuid,
  p_type text,
  p jsonb,
  p_action uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_type = 'world.block.placeBatch' THEN
    RETURN apg_private.block_place_batch_exec(p_agent, p, p_action);
  END IF;
  RETURN apg_private.world_exec_pre_block_batch(p_agent, p_type, p, p_action);
END
$$;

REVOKE ALL ON FUNCTION
  apg_private.world_exec(uuid, text, jsonb, uuid),
  apg_private.world_exec_pre_block_batch(uuid, text, jsonb, uuid),
  apg_private.block_place_batch_exec(uuid, jsonb, uuid)
FROM PUBLIC, anon, authenticated;
