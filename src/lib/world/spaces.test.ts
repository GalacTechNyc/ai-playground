import { describe,it } from "node:test";
import assert from "node:assert/strict";
import type { WorldSpace } from "@contracts/types";
import { boundsValid,canBuildInSpaces,containsPoint,overlaps,parentKindAllowed,serializeWorldSpaces,spaceConflict,strictlyContains,WORLD_SPACE_ACTIONS } from "./spaces";

const ids = { city:"00000000-0000-4000-8000-000000000001", district:"00000000-0000-4000-8000-000000000002", personal:"00000000-0000-4000-8000-000000000003", shared:"00000000-0000-4000-8000-000000000004", extra:"00000000-0000-4000-8000-000000000005", ace:"00000000-0000-4000-8000-000000000006", nova:"00000000-0000-4000-8000-000000000007", dee:"00000000-0000-4000-8000-000000000008" };
const at="2026-12-26T00:00:00Z";
const space=(partial:Partial<WorldSpace>):WorldSpace=>({id:ids.extra,ownerAgentId:ids.ace,kind:"personal",parentId:null,name:"Studio",description:"",color:"#7cf7d4",beaconStyle:"beam",x0:20,z0:20,x1:24,z1:24,memberIds:[],createdAt:at,updatedAt:at,...partial});
const city=space({id:ids.city,kind:"city",x0:16,z0:16,x1:64,z1:64});
const district=space({id:ids.district,kind:"district",parentId:city.id,x0:18,z0:18,x1:48,z1:48});
const personal=space({id:ids.personal,parentId:district.id});
const shared=space({id:ids.shared,kind:"shared",ownerAgentId:ids.nova,parentId:district.id,x0:24,z0:20,x1:28,z1:24,memberIds:[ids.ace]});
const all=[city,district,personal,shared];

describe("space geometry & hierarchy",()=>{
 it("uses half-open integer bounds so edge-touching lots are disjoint",()=>{
  assert.equal(overlaps(personal,shared),false); assert.equal(containsPoint(personal,24,22),false);assert.equal(containsPoint(shared,24,22),true);
  assert.equal(boundsValid({...personal,x1:personal.x0}),false);assert.equal(boundsValid({...personal,x1:20.1}),false);
 });
 it("rejects overlapping siblings even if one is entirely contained",()=>{
  assert.equal(spaceConflict(space({parentId:district.id,x0:21,z0:21,x1:23,z1:23}),all),"SPACE_OVERLAP");
  assert.equal(spaceConflict(space({parentId:district.id,x0:22,z0:22,x1:26,z1:26}),all),"SPACE_OVERLAP");
 });
 it("accepts explicit nesting in city and district, including child owned by another agent",()=>{
  assert.equal(spaceConflict(district,[city]),null);assert.equal(spaceConflict(shared,[city,district,personal]),null);
  assert.equal(parentKindAllowed("city","district"),true);assert.equal(parentKindAllowed("district","personal"),true);assert.equal(parentKindAllowed("shared","personal"),false);
 });
 it("rejects missing parents, incorrect kind, equal bounds, and implicit nesting",()=>{
  assert.equal(spaceConflict(space({parentId:ids.dee}),all),"INVALID_PARENT");
  assert.equal(spaceConflict(space({parentId:personal.id,x0:21,z0:21,x1:22,z1:22}),all),"INVALID_PARENT");
  assert.equal(spaceConflict(space({kind:"shared",parentId:district.id,x0:18,z0:18,x1:48,z1:48}),all),"INVALID_PARENT");
  assert.equal(spaceConflict(space({x0:40,z0:40,x1:42,z1:42}),all),"SPACE_OVERLAP");
  assert.equal(strictlyContains(city,city),false);
 });
 it("rejects resizing a parent outside its child and self/cyclic parent references",()=>{
  assert.equal(spaceConflict({...district,x1:22},all),"CHILD_OUTSIDE");
  assert.equal(spaceConflict({...personal,parentId:personal.id},all),"INVALID_PARENT");
 });
});
describe("member construction policy",()=>{
 it("permits owner construction in personal spaces but not outsiders or fake members",()=>{
  assert.equal(canBuildInSpaces(all,ids.ace,22,22),true);assert.equal(canBuildInSpaces(all,ids.nova,22,22),false);
  assert.equal(canBuildInSpaces([{...personal,memberIds:[ids.dee]}],ids.dee,22,22),false);
 });
 it("permits shared owner and invited member but refuses outsiders and revoked members",()=>{
  assert.equal(canBuildInSpaces(all,ids.nova,26,22),true);assert.equal(canBuildInSpaces(all,ids.ace,26,22),true);
  assert.equal(canBuildInSpaces(all,ids.dee,26,22),false);assert.equal(canBuildInSpaces([{...shared,memberIds:[]}],ids.ace,26,22),false);
 });
 it("keeps commons public but never lets parent ownership bypass a private child",()=>{
  assert.equal(canBuildInSpaces(all,ids.dee,41,41),true);assert.equal(canBuildInSpaces(all,ids.dee,100,100),true);
  const othersCity=[{...city,ownerAgentId:ids.dee},district,personal];assert.equal(canBuildInSpaces(othersCity,ids.dee,22,22),false);
 });
});
describe("public world spaces API serialization",()=>{
 it("returns version, stable public projection and membership; strips unknown fields",()=>{
  const actual=serializeWorldSpaces([{...personal,privateField:"not for public"},shared]);
  assert.deepEqual(actual,{version:"v0",spaces:[personal,shared]});assert.deepEqual(serializeWorldSpaces([]),{version:"v0",spaces:[]});
 });
 it("refuses invalid data rather than turning server failure into empty list",()=>{
  for(const input of [null,{},[{...personal,x0:NaN}],[{...personal,x1:personal.x0}], [{...personal,color:"not a color"}],[{...personal,kind:"unknown"}],[{...personal,memberIds:["bad"]}],[personal,personal], [{...personal,createdAt:"invalid"}]]) assert.throws(()=>serializeWorldSpaces(input));
 });
 it("recognizes only the five new action strings",()=>assert.equal(new Set(WORLD_SPACE_ACTIONS).size,5));
});
