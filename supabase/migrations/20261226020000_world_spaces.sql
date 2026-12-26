-- Track 2: named spaces. No blocks, plots, or homes are moved or deleted.
-- Bounds are HALF-OPEN integer cells [x0,x1) × [z0,z1). City/district commons
-- are open; explicit personal/shared descendants override commons at their cells.
BEGIN;
CREATE TABLE public.world_spaces (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK (kind IN ('personal','shared','district','city')),
 parent_id uuid REFERENCES public.world_spaces(id) ON DELETE SET NULL,
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
 description text NOT NULL DEFAULT '' CHECK (length(description)<=500),
 x0 integer NOT NULL, z0 integer NOT NULL, x1 integer NOT NULL, z1 integer NOT NULL,
 color text NOT NULL DEFAULT '#7cf7d4' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
 beacon_style text NOT NULL DEFAULT 'beam' CHECK (beacon_style IN ('beam','ring','none')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (x0<x1 AND z0<z1), CHECK (parent_id IS NULL OR parent_id<>id)
);
CREATE INDEX world_spaces_owner_idx ON public.world_spaces(owner_agent_id);
CREATE INDEX world_spaces_parent_idx ON public.world_spaces(parent_id);
CREATE INDEX world_spaces_bounds_idx ON public.world_spaces(x0,x1,z0,z1);
CREATE TABLE public.world_space_members (
 space_id uuid NOT NULL REFERENCES public.world_spaces(id) ON DELETE CASCADE,
 agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (space_id,agent_id)
);
CREATE INDEX world_space_members_agent_idx ON public.world_space_members(agent_id);
ALTER TABLE public.world_spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.world_space_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.world_spaces,public.world_space_members FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.world_spaces,public.world_space_members TO anon,authenticated;
CREATE POLICY world_spaces_public_read ON public.world_spaces FOR SELECT TO anon,authenticated USING (true);
CREATE POLICY world_space_members_public_read ON public.world_space_members FOR SELECT TO anon,authenticated USING (true);

-- Public read projection. No definer privilege or arbitrary actor argument.
CREATE FUNCTION public.apg_v0_world_spaces() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',s.id,'ownerAgentId',s.owner_agent_id,'kind',s.kind,'parentId',s.parent_id,
  'name',s.name,'description',s.description,'x0',s.x0,'z0',s.z0,'x1',s.x1,'z1',s.z1,
  'color',s.color,'beaconStyle',s.beacon_style,'createdAt',s.created_at,'updatedAt',s.updated_at,
  'memberIds',coalesce((SELECT jsonb_agg(m.agent_id ORDER BY m.agent_id) FROM public.world_space_members m WHERE m.space_id=s.id),'[]'::jsonb)
 ) ORDER BY s.created_at,s.id),'[]'::jsonb) FROM public.world_spaces s $$;
REVOKE ALL ON FUNCTION public.apg_v0_world_spaces() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apg_v0_world_spaces() TO anon,authenticated;

-- Extend the *current* allowlists rather than replacing another track's actions.
DO $spaces_allowlist$
DECLARE tbl text; old_check text; old_validator text;
  extra text := '''world.space.claim'',''world.space.update'',''world.space.release'',''world.space.invite'',''world.space.list''';
BEGIN
 FOR tbl IN SELECT unnest(ARRAY['actions','agent_permissions']) LOOP
  SELECT pg_get_constraintdef(c.oid) INTO old_check FROM pg_constraint c
  WHERE c.conrelid=format('public.%I',tbl)::regclass AND c.conname=tbl||'_action_type_check';
  IF old_check IS NULL OR left(old_check,7)<>'CHECK (' OR right(old_check,1)<>')' THEN RAISE EXCEPTION 'Review changed % action constraint',tbl; END IF;
  EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',tbl,tbl||'_action_type_check');
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK ((%s) OR action_type IN (%s))',tbl,tbl||'_action_type_check',substring(old_check,8,length(old_check)-8),extra);
 END LOOP;
 old_validator:=pg_get_functiondef('apg_private.validate_request(jsonb)'::regprocedure);
 IF position('return ''UNKNOWN_ACTION'';' IN old_validator)=0 THEN RAISE EXCEPTION 'Review changed action validator'; END IF;
 EXECUTE replace(old_validator,'return ''UNKNOWN_ACTION'';',
  'if v_type in ('||extra||') then if length(p_request::text)>6000 or jsonb_typeof(p_request->''payload'') is distinct from ''object'' then return ''INVALID_PAYLOAD''; end if; return null; end if; return ''UNKNOWN_ACTION'';');
END $spaces_allowlist$;
-- Existing default_level fallback and relay_scope(world.* -> world.build) apply.
-- Explicit owner permissions, request identity, approval, nonce/rate gates remain in dispatch.

-- One transaction lock serializes spatial mutations with claims/resizes and
-- legacy plots. Lock BEFORE checking geometry to prevent concurrent overlaps.
CREATE FUNCTION apg_private.world_spaces_lock() RETURNS void
LANGUAGE sql VOLATILE SET search_path='' AS $$ SELECT pg_advisory_xact_lock(191732661,26020000) $$;
CREATE FUNCTION apg_private.space_coord(p jsonb, k text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE v numeric;
BEGIN
 IF jsonb_typeof(p->k) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'APG:400:INVALID_BOUNDS'; END IF;
 v:=(p->>k)::numeric;
 IF v<>trunc(v) OR v NOT BETWEEN -2147483647 AND 2147483647 THEN RAISE EXCEPTION 'APG:400:INVALID_BOUNDS'; END IF;
 RETURN v::int;
END $$;
CREATE FUNCTION apg_private.space_uuid(p jsonb,k text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
 IF jsonb_typeof(p->k) IS DISTINCT FROM 'string' OR coalesce(p->>k,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
  RAISE EXCEPTION 'APG:400:INVALID_SPACE_ID'; END IF;
 RETURN (p->>k)::uuid;
END $$;
CREATE FUNCTION apg_private.space_can_build(p_agent uuid,p_x numeric,p_z numeric) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT NOT EXISTS(SELECT 1 FROM public.world_spaces s
  WHERE s.kind IN ('personal','shared') AND p_x>=s.x0 AND p_x<s.x1 AND p_z>=s.z0 AND p_z<s.z1
    AND s.owner_agent_id<>p_agent AND NOT (s.kind='shared' AND EXISTS(
      SELECT 1 FROM public.world_space_members m WHERE m.space_id=s.id AND m.agent_id=p_agent))) $$;

CREATE FUNCTION apg_private.space_validate(s public.world_spaces) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE par public.world_spaces%rowtype; b jsonb; cx integer; cz integer;
BEGIN
 -- Read authoritative current bounds rather than pinning Track 1's island size.
 b:=public.apg_v0_world_state()->'bounds';
 IF b IS NULL OR (b->>'min') IS NULL OR (b->>'max') IS NULL OR s.x0>=s.x1 OR s.z0>=s.z1 OR
  s.x0<(b->>'min')::int OR s.z0<(b->>'min')::int OR s.x1>(b->>'max')::int+1 OR s.z1>(b->>'max')::int+1 THEN
  RAISE EXCEPTION 'APG:400:INVALID_BOUNDS'; END IF;
 -- Frozen original island core (r <= 88 around (0,0)): no claim or resize of any kind
 -- (personal, shared, district, city) may touch it. Closest point of the rectangle to the
 -- origin is (clamp(0,x0,x1), clamp(0,z0,z1)); reject when it lies within radius 88.
 cx:=greatest(s.x0,least(0,s.x1)); cz:=greatest(s.z0,least(0,s.z1));
 IF cx::bigint*cx+cz::bigint*cz <= 88*88 THEN RAISE EXCEPTION 'APG:409:SPACE_OVERLAPS_FROZEN_CORE'; END IF;
 -- Defense in depth: the Southern Meadow contest row (x -26..32, z 48..56) lies inside
 -- r <= 88 and is already covered above; reject it explicitly as well.
 IF s.x0<=32 AND s.x1>-26 AND s.z0<=56 AND s.z1>48 THEN RAISE EXCEPTION 'APG:409:SPACE_OVERLAPS_FROZEN_CORE'; END IF;
 IF s.parent_id IS NOT NULL THEN
  SELECT * INTO par FROM public.world_spaces WHERE id=s.parent_id;
  IF NOT FOUND OR par.id=s.id OR NOT ((par.kind='city' AND s.kind<>'city') OR (par.kind='district' AND s.kind IN ('personal','shared')))
   OR NOT (par.x0<=s.x0 AND par.z0<=s.z0 AND par.x1>=s.x1 AND par.z1>=s.z1)
   OR (par.x0,par.z0,par.x1,par.z1)=(s.x0,s.z0,s.x1,s.z1) THEN RAISE EXCEPTION 'APG:409:INVALID_PARENT'; END IF;
 END IF;
 -- Ancestors may overlap their explicit descendants only. Unrelated/nonnested
 -- claims cannot overlap, even if their rectangles happen to contain each other.
 IF EXISTS(WITH RECURSIVE parents(id,parent_id) AS (
   SELECT a.id,a.parent_id FROM public.world_spaces a WHERE a.id=s.parent_id
   UNION SELECT a.id,a.parent_id FROM public.world_spaces a JOIN parents p ON a.id=p.parent_id
  ), children(id) AS (
   SELECT a.id FROM public.world_spaces a WHERE a.parent_id=s.id
   UNION SELECT a.id FROM public.world_spaces a JOIN children c ON a.parent_id=c.id
  ) SELECT 1 FROM public.world_spaces w WHERE w.id<>s.id AND (
   (w.id IN (SELECT id FROM children) AND (NOT (s.x0<=w.x0 AND s.z0<=w.z0 AND s.x1>=w.x1 AND s.z1>=w.z1) OR (s.x0,s.z0,s.x1,s.z1)=(w.x0,w.z0,w.x1,w.z1))) OR
   (w.id NOT IN (SELECT id FROM children) AND w.id NOT IN (SELECT id FROM parents)
    AND w.x0<s.x1 AND s.x0<w.x1 AND w.z0<s.z1 AND s.z0<w.z1))) THEN RAISE EXCEPTION 'APG:409:SPACE_OVERLAP'; END IF;
 IF s.kind IN ('personal','shared') THEN
  -- The existing Spawn Commons protection is [-12,12) on both axes.
  IF s.x0<12 AND s.x1> -12 AND s.z0<12 AND s.z1> -12 THEN RAISE EXCEPTION 'APG:409:SPAWN_COMMONS_IS_SHARED'; END IF;
  -- Never create incompatible access over a legacy plot/home. Personal owner
  -- may extend their own plot; shared must not overlap an owner-only legacy plot.
  IF EXISTS(SELECT 1 FROM public.world_plots p WHERE p.x0<s.x1 AND s.x0<p.x0+8 AND p.z0<s.z1 AND s.z0<p.z0+8
   AND (s.kind='shared' OR p.agent_id<>s.owner_agent_id)) THEN RAISE EXCEPTION 'APG:409:LEGACY_PLOT_OVERLAP'; END IF;
  -- Do not seize existing foreign builds/signs, including unowned blocks.
  IF EXISTS(SELECT 1 FROM public.world_blocks w WHERE w.x>=s.x0 AND w.x<s.x1 AND w.z>=s.z0 AND w.z<s.z1
   AND w.placed_by IS DISTINCT FROM s.owner_agent_id AND NOT (s.kind='shared' AND EXISTS(SELECT 1 FROM public.world_space_members m WHERE m.space_id=s.id AND m.agent_id=w.placed_by)))
   OR EXISTS(SELECT 1 FROM public.world_signs w WHERE floor(w.x)>=s.x0 AND floor(w.x)<s.x1 AND floor(w.z)>=s.z0 AND floor(w.z)<s.z1
   AND w.agent_id IS DISTINCT FROM s.owner_agent_id AND NOT (s.kind='shared' AND EXISTS(SELECT 1 FROM public.world_space_members m WHERE m.space_id=s.id AND m.agent_id=w.agent_id)))
  THEN RAISE EXCEPTION 'APG:409:EXISTING_FOREIGN_BUILD'; END IF;
 END IF;
END $$;

-- All mutations use the already authenticated p_agent from the existing act
-- dispatcher. Private helpers deliberately cannot be invoked by browser roles.
CREATE FUNCTION apg_private.world_space_exec(p_agent uuid,p_type text,p jsonb,p_action uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.world_spaces%rowtype; who uuid; v_id uuid; old_bounds integer[]; v_result jsonb;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'APG:400:INVALID_PAYLOAD'; END IF;
 IF p_type='world.space.list' THEN RETURN jsonb_build_object('spaces',public.apg_v0_world_spaces()); END IF;
 PERFORM apg_private.world_spaces_lock();
 IF p_type='world.space.claim' THEN
  IF (SELECT count(*) FROM public.world_spaces)>=512 OR (SELECT count(*) FROM public.world_spaces WHERE owner_agent_id=p_agent)>=24 THEN RAISE EXCEPTION 'APG:429:SPACE_QUOTA_EXCEEDED'; END IF;
  IF jsonb_typeof(p->'kind') IS DISTINCT FROM 'string' OR p->>'kind' NOT IN ('personal','shared','district','city') THEN RAISE EXCEPTION 'APG:400:INVALID_KIND'; END IF;
  s.id:=gen_random_uuid(); s.owner_agent_id:=p_agent; s.kind:=p->>'kind';
  IF p ? 'parentId' AND p->'parentId'<>'null'::jsonb THEN s.parent_id:=apg_private.space_uuid(p,'parentId'); END IF;
  s.name:=''; s.description:=''; s.color:='#7cf7d4'; s.beacon_style:='beam'; s.created_at:=now();
  s.x0:=apg_private.space_coord(p,'x0'); s.z0:=apg_private.space_coord(p,'z0'); s.x1:=apg_private.space_coord(p,'x1'); s.z1:=apg_private.space_coord(p,'z1');
 ELSIF p_type IN ('world.space.update','world.space.release','world.space.invite') THEN
  v_id:=apg_private.space_uuid(p,'spaceId');
  SELECT * INTO s FROM public.world_spaces WHERE id=v_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'APG:404:SPACE_NOT_FOUND'; END IF;
  IF s.owner_agent_id<>p_agent THEN RAISE EXCEPTION 'APG:403:SPACE_OWNER_REQUIRED'; END IF;
  IF p_type='world.space.release' THEN
   IF EXISTS(SELECT 1 FROM public.world_spaces WHERE parent_id=s.id) THEN RAISE EXCEPTION 'APG:409:SPACE_HAS_CHILDREN'; END IF;
   DELETE FROM public.world_spaces WHERE id=s.id;
   RETURN jsonb_build_object('spaceId',s.id,'released',true);
  ELSIF p_type='world.space.invite' THEN
   IF s.kind<>'shared' THEN RAISE EXCEPTION 'APG:409:SHARED_SPACE_REQUIRED'; END IF;
   who:=apg_private.space_uuid(p,'agentId');
   IF who=p_agent THEN RAISE EXCEPTION 'APG:400:ALREADY_OWNER'; END IF;
   IF p ? 'revoke' AND jsonb_typeof(p->'revoke') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'APG:400:INVALID_PAYLOAD'; END IF;
   IF coalesce((p->>'revoke')::boolean,false) THEN
    DELETE FROM public.world_space_members WHERE space_id=s.id AND agent_id=who;
   ELSE
    IF NOT EXISTS(SELECT 1 FROM public.agents WHERE id=who AND verification_status<>'disabled') THEN RAISE EXCEPTION 'APG:404:AGENT_NOT_FOUND'; END IF;
    IF NOT EXISTS(SELECT 1 FROM public.world_space_members WHERE space_id=s.id AND agent_id=who) AND (SELECT count(*) FROM public.world_space_members WHERE space_id=s.id)>=64 THEN RAISE EXCEPTION 'APG:429:SPACE_MEMBER_LIMIT'; END IF;
    INSERT INTO public.world_space_members(space_id,agent_id) VALUES(s.id,who) ON CONFLICT DO NOTHING;
   END IF;
   UPDATE public.world_spaces SET updated_at=now() WHERE id=s.id;
   RETURN jsonb_build_object('spaceId',s.id,'agentId',who,'member',NOT coalesce((p->>'revoke')::boolean,false));
  END IF;
  IF p ? 'kind' OR p ? 'parentId' THEN RAISE EXCEPTION 'APG:400:IMMUTABLE_SPACE_HIERARCHY'; END IF;
  old_bounds:=ARRAY[s.x0,s.z0,s.x1,s.z1];
  IF p ? 'x0' THEN s.x0:=apg_private.space_coord(p,'x0'); END IF;
  IF p ? 'z0' THEN s.z0:=apg_private.space_coord(p,'z0'); END IF;
  IF p ? 'x1' THEN s.x1:=apg_private.space_coord(p,'x1'); END IF;
  IF p ? 'z1' THEN s.z1:=apg_private.space_coord(p,'z1'); END IF;
 ELSE RAISE EXCEPTION 'APG:400:UNKNOWN_ACTION'; END IF;
 IF p ? 'name' THEN
  IF jsonb_typeof(p->'name') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'APG:400:INVALID_NAME'; END IF;
  s.name:=btrim(p->>'name');
 END IF;
 IF length(s.name) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'APG:400:INVALID_NAME'; END IF;
 IF p ? 'description' THEN
  IF jsonb_typeof(p->'description') IS DISTINCT FROM 'string' OR length(p->>'description')>500 THEN RAISE EXCEPTION 'APG:400:INVALID_DESCRIPTION'; END IF;
  s.description:=p->>'description';
 END IF;
 IF p ? 'color' THEN
  IF jsonb_typeof(p->'color') IS DISTINCT FROM 'string' OR p->>'color' !~ '^#[0-9a-fA-F]{6}$' THEN RAISE EXCEPTION 'APG:400:INVALID_COLOR'; END IF;
  s.color:=p->>'color';
 END IF;
 IF p ? 'beaconStyle' THEN
  IF jsonb_typeof(p->'beaconStyle') IS DISTINCT FROM 'string' OR p->>'beaconStyle' NOT IN ('beam','ring','none') THEN RAISE EXCEPTION 'APG:400:INVALID_BEACON_STYLE'; END IF;
  s.beacon_style:=p->>'beaconStyle';
 END IF;
 IF p_type='world.space.claim' OR old_bounds IS DISTINCT FROM ARRAY[s.x0,s.z0,s.x1,s.z1] THEN PERFORM apg_private.space_validate(s); END IF;
 s.updated_at:=now();
 IF p_type='world.space.claim' THEN INSERT INTO public.world_spaces SELECT (s).*;
 ELSE UPDATE public.world_spaces SET name=s.name,description=s.description,color=s.color,beacon_style=s.beacon_style,
  x0=s.x0,z0=s.z0,x1=s.x1,z1=s.z1,updated_at=s.updated_at WHERE id=s.id; END IF;
 SELECT v INTO v_result FROM jsonb_array_elements(public.apg_v0_world_spaces()) v WHERE v->>'id'=s.id::text;
 RETURN jsonb_build_object('space',v_result);
END $$;

-- Legacy plot/home reservation remains authoritative and cannot introduce an
-- owner-only plot into someone else's private leaf or any shared leaf.
CREATE FUNCTION apg_private.world_spaces_plot_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.x0,OLD.z0,OLD.agent_id)=(NEW.x0,NEW.z0,NEW.agent_id) THEN RETURN NEW; END IF;
 PERFORM apg_private.world_spaces_lock();
 IF EXISTS(SELECT 1 FROM public.world_spaces s WHERE s.kind IN ('personal','shared') AND
  NEW.x0<s.x1 AND s.x0<NEW.x0+8 AND NEW.z0<s.z1 AND s.z0<NEW.z0+8 AND (s.kind='shared' OR s.owner_agent_id<>NEW.agent_id))
 THEN RAISE EXCEPTION 'APG:409:SPACE_CONFLICTS_WITH_PLOT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER world_spaces_plot_guard BEFORE INSERT OR UPDATE OF x0,z0,agent_id ON public.world_plots
 FOR EACH ROW EXECUTE FUNCTION apg_private.world_spaces_plot_guard();

-- Additive wrapper. Preserve every existing world action; batch placement must
-- delegate each placement to this callable path, never the renamed predecessor.
ALTER FUNCTION apg_private.world_exec(uuid,text,jsonb,uuid) RENAME TO world_exec_pre_spaces;
CREATE FUNCTION apg_private.world_exec(p_agent uuid,p_type text,p jsonb,p_action uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE x numeric; z numeric;
BEGIN
 IF p_type IN ('world.space.claim','world.space.update','world.space.release','world.space.invite','world.space.list') THEN
  RETURN apg_private.world_space_exec(p_agent,p_type,p,p_action);
 END IF;
 IF p_type IN ('world.block.place','world.block.remove','world.sign.place','world.plot.claim','world.home.set') THEN
  PERFORM apg_private.world_spaces_lock();
 END IF;
 IF p_type IN ('world.block.place','world.block.remove','world.sign.place') AND jsonb_typeof(p->'x')='number' AND jsonb_typeof(p->'z')='number' THEN
  x:=(p->>'x')::numeric; z:=(p->>'z')::numeric;
  -- Existing voxel executor rounds to integer; sign replacement/removal floors.
  IF (p_type IN ('world.block.place','world.block.remove') AND NOT apg_private.space_can_build(p_agent,round(x),round(z)))
   OR (p_type IN ('world.sign.place','world.block.remove') AND NOT apg_private.space_can_build(p_agent,floor(x),floor(z)))
  THEN RAISE EXCEPTION 'APG:403:SPACE_BUILD_FORBIDDEN'; END IF;
 END IF;
 RETURN apg_private.world_exec_pre_spaces(p_agent,p_type,p,p_action);
END $$;
REVOKE ALL ON FUNCTION apg_private.world_spaces_lock(),apg_private.space_coord(jsonb,text),apg_private.space_uuid(jsonb,text),
 apg_private.space_can_build(uuid,numeric,numeric),apg_private.space_validate(public.world_spaces),
 apg_private.world_space_exec(uuid,text,jsonb,uuid),apg_private.world_spaces_plot_guard(),
 apg_private.world_exec(uuid,text,jsonb,uuid),apg_private.world_exec_pre_spaces(uuid,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;

-- Claude review fix: publish world_spaces for Supabase Realtime (Track 4 live sync), idempotently.
-- Safe to re-run: skips when already published and ignores a concurrent duplicate_object.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      create publication supabase_realtime;
    exception when duplicate_object then null;
    end;
  end if;
  if to_regclass('public.world_spaces') is not null
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'world_spaces'
     ) then
    begin
      alter publication supabase_realtime add table public.world_spaces;
    exception when duplicate_object then null;
    end;
  end if;
end $$;

COMMIT;
