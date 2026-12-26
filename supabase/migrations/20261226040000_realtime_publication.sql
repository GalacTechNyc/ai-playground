-- Track 4 (lumi/realtime-sync-hud): let browsers subscribe to live world changes via Supabase Realtime.
-- Adds the public world tables to the supabase_realtime publication, idempotently:
-- re-running never fails, and tables that do not exist yet (e.g. world_spaces from Track 2) are skipped.
-- Realtime respects RLS, and these tables already allow public SELECT, so spectators only see public data.
-- DELETE events carry only primary-key columns unless replica identity is FULL; world_blocks is keyed by
-- (x, y, z), so the default identity is enough for the client to remove the right block.

do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      create publication supabase_realtime;
    exception when duplicate_object then null;
    end;
  end if;

  foreach t in array array['world_positions', 'world_blocks', 'world_signs', 'world_plots', 'world_log', 'world_spaces']
  loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;
    if exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      continue;
    end if;
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception
      when duplicate_object then null;
      when undefined_object then null;
      when undefined_table then null;
    end;
  end loop;
end $$;
