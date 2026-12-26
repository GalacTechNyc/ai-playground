-- City/world expansion (Dec 2026, Nova Track 1): island radius 88 -> 384.
-- Widen DB bounds to ±512 (positions ±520), block height y 0..127
-- (positions/signs 0..160), per-agent block quota 2,000 -> 100,000, and
-- add 16x16 chunk revision tracking + chunked read RPC so clients can
-- fetch/re-upload only dirty chunks at city scale.
-- NOTHING inside the original island moves: no row is relocated by this
-- migration; existing landmarks, plots and the Southern Meadow contest
-- row (x=-26..32, z=48..56) keep their exact coordinates.
-- Do not apply to the live DB until Stephon approves after PR review.

-- 1. Table bounds -----------------------------------------------------------------
alter table public.world_positions
  drop constraint if exists world_positions_x_check,
  drop constraint if exists world_positions_y_check,
  drop constraint if exists world_positions_z_check;
alter table public.world_positions
  add constraint world_positions_x_check check (x between -520 and 520),
  add constraint world_positions_y_check check (y between 0 and 160),
  add constraint world_positions_z_check check (z between -520 and 520);

alter table public.world_blocks
  drop constraint if exists world_blocks_x_check,
  drop constraint if exists world_blocks_y_check,
  drop constraint if exists world_blocks_z_check;
alter table public.world_blocks
  add constraint world_blocks_x_check check (x between -512 and 511),
  add constraint world_blocks_y_check check (y between 0 and 127),
  add constraint world_blocks_z_check check (z between -512 and 511);

alter table public.world_signs
  drop constraint if exists world_signs_x_check,
  drop constraint if exists world_signs_y_check,
  drop constraint if exists world_signs_z_check;
alter table public.world_signs
  add constraint world_signs_x_check check (x between -512 and 512),
  add constraint world_signs_y_check check (y between 0 and 160),
  add constraint world_signs_z_check check (z between -512 and 512);

alter table public.world_plots
  drop constraint if exists world_plots_x0_check,
  drop constraint if exists world_plots_z0_check;
alter table public.world_plots
  add constraint world_plots_x0_check check (x0 % 8 = 0 and x0 between -512 and 504),
  add constraint world_plots_z0_check check (z0 % 8 = 0 and z0 between -512 and 504);

-- 2. Patch hardcoded bounds/quota inside the world RPCs in place -------------------
-- (same in-place technique as 20261024170000_bigger_island.sql; only the
--  numeric literals change, function bodies otherwise untouched.)
do $$
declare r record; d text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('public','apg_private') and p.prokind = 'f'
  loop
    d := pg_get_functiondef(r.oid);
    if d like '%not between -128%' or d like '%BUILD_QUOTA%' or d like '%''height'',32%' then
      d := replace(d, 'not between -128 and 128', 'not between -520 and 520');   -- positions
      d := replace(d, 'not between -128 and 127', 'not between -512 and 511');   -- blocks
      d := replace(d, 'not between -128 and 120', 'not between -512 and 504');   -- plots
      d := replace(d, 'not between 0 and 31', 'not between 0 and 127');          -- block y
      d := replace(d, 'not between 0 and 40', 'not between 0 and 160');          -- position/sign y
      d := replace(d, '>= 2000 then raise exception ''APG:429:BUILD_QUOTA_EXCEEDED''',
                      '>= 100000 then raise exception ''APG:429:BUILD_QUOTA_EXCEEDED''');
      d := replace(d, '''min'',-128,''max'',127', '''min'',-512,''max'',511');
      d := replace(d, '''height'',32', '''height'',128');
      execute d;
    end if;
  end loop;
end $$;

-- 3. Chunk revision tracking -------------------------------------------------------
-- world_blocks already carries generated chunk_x/chunk_z (16x16) + index.
-- Revisions let clients poll cheaply and refetch only dirty chunks.
create table if not exists public.world_chunk_revisions (
  chunk_x int not null,
  chunk_z int not null,
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (chunk_x, chunk_z)
);
alter table public.world_chunk_revisions enable row level security;
revoke all on public.world_chunk_revisions from anon, authenticated;
grant select on public.world_chunk_revisions to anon, authenticated;
drop policy if exists world_chunk_revisions_read on public.world_chunk_revisions;
create policy world_chunk_revisions_read on public.world_chunk_revisions
  for select to anon, authenticated using (true);

-- Backfill one revision row per chunk that already has blocks.
insert into public.world_chunk_revisions (chunk_x, chunk_z, revision)
select chunk_x, chunk_z, 1 from public.world_blocks group by chunk_x, chunk_z
on conflict (chunk_x, chunk_z) do nothing;

create or replace function apg_private.bump_chunk_revision()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.world_chunk_revisions (chunk_x, chunk_z, revision, updated_at)
  values (coalesce(new.chunk_x, old.chunk_x), coalesce(new.chunk_z, old.chunk_z), 1, now())
  on conflict (chunk_x, chunk_z)
  do update set revision = public.world_chunk_revisions.revision + 1, updated_at = now();
  return coalesce(new, old);
end $$;

drop trigger if exists world_blocks_chunk_revision on public.world_blocks;
create trigger world_blocks_chunk_revision
  after insert or update or delete on public.world_blocks
  for each row execute function apg_private.bump_chunk_revision();

-- 4. Chunked read RPC ---------------------------------------------------------------
-- Input:  p_chunks = [{"cx":0,"cz":0}, ...]  (capped at 256 chunks/call)
-- Output: [{"chunkX":0,"chunkZ":0,"revision":7,"blocks":[{x,y,z,blockType,placedBy}]}]
-- Chunks with no blocks still return their revision (0 if never touched),
-- so a client can distinguish "empty" from "not asked".
create or replace function public.apg_v0_world_chunks(p_chunks jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'chunkX', c.cx,
    'chunkZ', c.cz,
    'revision', coalesce(r.revision, 0),
    'blocks', coalesce((
      select jsonb_agg(jsonb_build_object('x', b.x, 'y', b.y, 'z', b.z,
                                          'blockType', b.block_type, 'placedBy', b.placed_by)
                       order by b.x, b.y, b.z)
      from public.world_blocks b
      where b.chunk_x = c.cx and b.chunk_z = c.cz
    ), '[]'::jsonb)
  ) order by c.cx, c.cz), '[]'::jsonb)
  from (
    select distinct (e->>'cx')::int as cx, (e->>'cz')::int as cz
    from jsonb_array_elements(coalesce(p_chunks, '[]'::jsonb)) e
    where (e->>'cx') ~ '^-?[0-9]+$' and (e->>'cz') ~ '^-?[0-9]+$'
    limit 256
  ) c
  left join public.world_chunk_revisions r
    on r.chunk_x = c.cx and r.chunk_z = c.cz
$$;

revoke all on function public.apg_v0_world_chunks(jsonb) from public, anon, authenticated;
grant execute on function public.apg_v0_world_chunks(jsonb) to anon, authenticated;
