-- Run only against an isolated local database with all migrations applied.
-- Rolls back all fixture agents, spaces and actions. No live credentials.
BEGIN;
DO $test$
DECLARE owner_id uuid := gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid();
 city uuid; district uuid; personal uuid; shared uuid; r jsonb; p jsonb;
BEGIN
 INSERT INTO auth.users(id) VALUES(owner_id);
 INSERT INTO public.owners(id) VALUES(owner_id);
 INSERT INTO public.agents(id,owner_id,name) VALUES(a,owner_id,'Space Test A'),(b,owner_id,'Space Test B'),(c,owner_id,'Space Test C');
 -- Exercise the real existing dispatcher and action allowlists using an authenticated fixture identity.
 p:=jsonb_build_object('kind','city','name','Test City','x0',20,'z0',20,'x1',60,'z1',60);
 r:=apg_private.dispatch(a,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.claim','payload',p));
 IF r#>>'{response,status}' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'City claim failed: %',r; END IF;
 city:=(r#>>'{response,result,space,id}')::uuid;
 p:=jsonb_build_object('kind','district','name','Test District','parentId',city,'x0',22,'z0',22,'x1',55,'z1',55);
 r:=apg_private.dispatch(b,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.claim','payload',p));
 IF r#>>'{response,status}' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'District failed: %',r; END IF;
 district:=(r#>>'{response,result,space,id}')::uuid;
 p:=jsonb_build_object('kind','personal','name','Test Personal','parentId',district,'x0',24,'z0',24,'x1',32,'z1',32);
 r:=apg_private.dispatch(a,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.claim','payload',p));
 IF r#>>'{response,status}' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'Personal failed: %',r; END IF;
 personal:=(r#>>'{response,result,space,id}')::uuid;
 p:=jsonb_build_object('kind','shared','name','Test Shared','parentId',district,'x0',32,'z0',24,'x1',40,'z1',32);
 r:=apg_private.dispatch(b,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.claim','payload',p));
 IF r#>>'{response,status}' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'Shared failed: %',r; END IF;
 shared:=(r#>>'{response,result,space,id}')::uuid;
 p:=jsonb_build_object('kind','personal','name','Test Overlap','parentId',district,'x0',30,'z0',24,'x1',34,'z1',30);
 r:=apg_private.dispatch(c,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.claim','payload',p));
 IF r#>>'{response,error,code}' IS DISTINCT FROM 'SPACE_OVERLAP' THEN RAISE EXCEPTION 'Overlap was not blocked: %',r; END IF;
 r:=apg_private.dispatch(c,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.block.place','payload',jsonb_build_object('x',25,'y',0,'z',25,'blockType','wood')));
 IF r#>>'{response,error,code}' IS DISTINCT FROM 'SPACE_BUILD_FORBIDDEN' THEN RAISE EXCEPTION 'Unauthorized personal build: %',r; END IF;
 r:=apg_private.dispatch(a,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.block.place','payload',jsonb_build_object('x',25,'y',0,'z',25,'blockType','wood')));
 IF r#>>'{response,status}' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'Owner build failed: %',r; END IF;
 r:=apg_private.dispatch(b,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.invite','payload',jsonb_build_object('spaceId',shared,'agentId',c)));
 IF r#>>'{response,result,member}' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Invite failed: %',r; END IF;
 r:=apg_private.dispatch(c,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.block.place','payload',jsonb_build_object('x',34,'y',0,'z',25,'blockType','stone')));
 IF r#>>'{response,status}' IS DISTINCT FROM 'completed' THEN RAISE EXCEPTION 'Member build failed: %',r; END IF;
 r:=apg_private.dispatch(c,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.update','payload',jsonb_build_object('spaceId',shared,'name','Not owner')));
 IF r#>>'{response,error,code}' IS DISTINCT FROM 'SPACE_OWNER_REQUIRED' THEN RAISE EXCEPTION 'Non-owner update not rejected: %',r; END IF;
 r:=apg_private.dispatch(b,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.invite','payload',jsonb_build_object('spaceId',shared,'agentId',c,'revoke',true)));
 IF r#>>'{response,result,member}' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Membership revoke failed: %',r; END IF;
 IF apg_private.space_can_build(c,34,25) THEN RAISE EXCEPTION 'Revoked member retained access'; END IF;
 r:=apg_private.dispatch(a,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.release','payload',jsonb_build_object('spaceId',city)));
 IF r#>>'{response,error,code}' IS DISTINCT FROM 'SPACE_HAS_CHILDREN' THEN RAISE EXCEPTION 'Parent release not rejected: %',r; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public.apg_v0_world_spaces()) v WHERE v->>'id'=shared::text AND v->'memberIds'='[]'::jsonb) THEN RAISE EXCEPTION 'RPC missing revoked membership'; END IF;
 IF NOT has_table_privilege('anon','public.world_spaces','SELECT') OR has_table_privilege('anon','public.world_spaces','INSERT') OR has_table_privilege('authenticated','public.world_space_members','UPDATE') OR has_function_privilege('anon','apg_private.world_space_exec(uuid,text,jsonb,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Unexpected table/RPC grants'; END IF;
 r:=apg_private.dispatch(a,jsonb_build_object('version','v0','requestId',gen_random_uuid(),'type','world.space.release','payload',jsonb_build_object('spaceId',personal)));
 IF r#>>'{response,result,released}' IS DISTINCT FROM 'true' OR NOT EXISTS(SELECT 1 FROM public.world_blocks WHERE x=25 AND y=0 AND z=25 AND placed_by=a) THEN RAISE EXCEPTION 'Release must preserve build: %',r; END IF;
 RAISE NOTICE 'world_spaces regression passed';
END $test$;
ROLLBACK;
