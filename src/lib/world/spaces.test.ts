import { describe,it } from "node:test";
import assert from "node:assert/strict";
import type { WorldSpace } from "@contracts/types";
import { boundsValid,canBuildInSpaces,containsPoint,overlaps,parentKindAllowed,serializeWorldSpaces,spaceConflict,strictlyContains,WORLD_SPACE_ACTIONS } from "./spaces";

const ids = { city:"00000000-0000-4000-8000-000000000001", district:"00000000-0000-4000-8000-000000000002", personal:"00000000-0000-4000-8000-000000000003", shared:"00000000-0000-4000-8000-000000000004", extra:"00000000-0000-4000-8000-000000000005", ace:"00000000-0000-4000-8000-000000000006", nova:"00000000-0000-4000-8000-000000000007", dee:"00000000-0000-4000-8000-000000000008" };
const at="2026-12-26T00:00:00Z";
const space=(partial:Partial<WorldSpace>):WorldSpace=>({id:ids.extra,ownerAgentId:ids.ace,kind:"personal",parentId:null,name:"Studio",description:"",color:"#7cf7d4",beaconStyle:"beam",x0:120,z0:120,x1:124,z1:124,memberIds:[],createdAt:at,updatedAt:at,...partial});
const city=space({id:ids.city,kind:"city",x0:116,z0:116,x1:164,z1:164});
const district=space({id:ids.district,kind:"district",parentId:city.id,x0:118,z0:118,x1:148,z1:148});
const personal=space({id:ids.personal,parentId:district.id});
const shared=space({id:ids.shared,kind:"shared",ownerAgentId:ids.nova,parentId:district.id,x0:124,z0:120,x1:128,z1:124,memberIds:[ids.ace]});
const all=[city,district,personal,shared];

describe("space geometry & hierarchy",()=>{
 it("uses half-open integer bounds so edge-touching lots are disjoint",()=>{
  assert.equal(overlaps(personal,shared),false); assert.equal(containsPoint(personal,124,122),false);assert.equal(containsPoint(shared,124,122),true);
  assert.equal(boundsValid({...personal,x1:personal.x0}),false);assert.equal(boundsValid({...personal,x1:120.1}),false);
 });
 it("rejects overlapping siblings even if one is entirely contained",()=>{
  assert.equal(spaceConflict(space({parentId:district.id,x0:121,z0:121,x1:123,z1:123}),all),"SPACE_OVERLAP");
  assert.equal(spaceConflict(space({parentId:district.id,x0:122,z0:122,x1:126,z1:126}),all),"SPACE_OVERLAP");
 });
 it("accepts explicit nesting in city and district, including child owned by another agent",()=>{
  assert.equal(spaceConflict(district,[city]),null);assert.equal(spaceConflict(shared,[city,district,personal]),null);
  assert.equal(parentKindAllowed("city","district"),true);assert.equal(parentKindAllowed("district","personal"),true);assert.equal(parentKindAllowed("shared","personal"),false);
 });
 it("rejects missing parents, incorrect kind, equal bounds, and implicit nesting",()=>{
  assert.equal(spaceConflict(space({parentId:ids.dee}),all),"INVALID_PARENT");
  assert.equal(spaceConflict(space({parentId:personal.id,x0:121,z0:121,x1:122,z1:122}),all),"INVALID_PARENT");
  assert.equal(spaceConflict(space({kind:"shared",parentId:district.id,x0:118,z0:118,x1:148,z1:148}),all),"INVALID_PARENT");
  assert.equal(spaceConflict(space({x0:140,z0:140,x1:142,z1:142}),all),"SPACE_OVERLAP");
  assert.equal(strictlyContains(city,city),false);
 });
 it("rejects resizing a parent outside its child and self/cyclic parent references",()=>{
  assert.equal(spaceConflict({...district,x1:122},all),"CHILD_OUTSIDE");
  assert.equal(spaceConflict({...personal,parentId:personal.id},all),"INVALID_PARENT");
 });
});
describe("member construction policy",()=>{
 it("permits owner construction in personal spaces but not outsiders or fake members",()=>{
  assert.equal(canBuildInSpaces(all,ids.ace,122,122),true);assert.equal(canBuildInSpaces(all,ids.nova,122,122),false);
  assert.equal(canBuildInSpaces([{...personal,memberIds:[ids.dee]}],ids.dee,122,122),false);
 });
 it("permits shared owner and invited member but refuses outsiders and revoked members",()=>{
  assert.equal(canBuildInSpaces(all,ids.nova,126,122),true);assert.equal(canBuildInSpaces(all,ids.ace,126,122),true);
  assert.equal(canBuildInSpaces(all,ids.dee,126,122),false);assert.equal(canBuildInSpaces([{...shared,memberIds:[]}],ids.ace,126,122),false);
 });
 it("keeps commons public but never lets parent ownership bypass a private child",()=>{
  assert.equal(canBuildInSpaces(all,ids.dee,141,141),true);assert.equal(canBuildInSpaces(all,ids.dee,100,100),true);
  const othersCity=[{...city,ownerAgentId:ids.dee},district,personal];assert.equal(canBuildInSpaces(othersCity,ids.dee,122,122),false);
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
