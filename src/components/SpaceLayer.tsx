"use client";
import { useEffect, useMemo, useState } from "react";
import { Billboard, Text } from "@react-three/drei";
import type { WorldSpace } from "@contracts/types";
import { serializeWorldSpaces } from "@/lib/world/spaces";
import { player } from "./world/controls";

const noPick = () => undefined;
const distance = (s:WorldSpace,x:number,z:number) => Math.hypot(Math.max(s.x0-x,0,x-s.x1),Math.max(s.z0-z,0,z-s.z1));

function Boundary({s}:{s:WorldSpace}) {
  const w=s.x1-s.x0,d=s.z1-s.z0,cx=(s.x0+s.x1)/2,cz=(s.z0+s.z1)/2;
  const large=s.kind === "city" || s.kind === "district";
  const width=large ? 0.15 : 0.1;
  const labelY=large ? 6 : 2.8;
  const alpha=large ? 0.37 : 0.62;
  return <group>
    {[[cx,s.z0,w,width],[cx,s.z1,w,width],[s.x0,cz,width,d],[s.x1,cz,width,d]].map(([x,z,a,b],i)=><mesh key={i} position={[x,0.045,z]} raycast={noPick}>
      <boxGeometry args={[a,0.08,b]}/><meshBasicMaterial color={s.color} transparent opacity={alpha} depthWrite={false}/>
    </mesh>)}
    {s.beaconStyle !== "none" && <group position={[cx,labelY*0.5,cz]}>
      {s.beaconStyle === "beam" ? <mesh raycast={noPick}><cylinderGeometry args={[0.21,0.42,labelY,12,1,true]}/><meshBasicMaterial color={s.color} transparent opacity={0.18} depthWrite={false}/></mesh>
        : <mesh rotation-x={-Math.PI/2} raycast={noPick}><ringGeometry args={[0.65,0.82,24]}/><meshBasicMaterial color={s.color} transparent opacity={0.65} depthWrite={false}/></mesh>}
    </group>}
    <Billboard position={[cx,labelY+0.3,cz]}><Text fontSize={large?0.65:0.4} color={s.color} outlineWidth={0.025} outlineColor="#101420" anchorX="center" maxWidth={14} raycast={noPick}>{s.name}</Text></Billboard>
  </group>;
}

/** Standalone read layer: no dependency on world-state/chunk/realtime response formats.
 * Keep last good snapshot during transient failure and stop polling on unmount. */
export default function SpaceLayer() {
  const [spaces,setSpaces]=useState<WorldSpace[]>([]);
  const [position,setPosition]=useState(()=>[player.pos.x,player.pos.z] as const);
  useEffect(()=>{
    let active=true, timer:ReturnType<typeof setTimeout> | undefined;
    const controller=new AbortController();
    async function poll(){
      try {
        const r=await fetch("/api/v0/world/spaces",{cache:"no-store",signal:controller.signal});
        if(r.ok){const d=serializeWorldSpaces((await r.json()).spaces);if(active)setSpaces(d.spaces);}
      }catch{/* Offline or migration pending: retain last confirmed snapshot. */}
      finally {if(active)timer=setTimeout(poll,5000);}
    }
    void poll();
    return ()=>{active=false;controller.abort();if(timer)clearTimeout(timer);};
  },[]);
  useEffect(()=>{const id=setInterval(()=>setPosition([player.pos.x,player.pos.z]),1000);return ()=>clearInterval(id);},[]);
  const visible=useMemo(()=>spaces.map(s=>({s,d:distance(s,...position)})).filter(p=>p.d<=110).sort((a,b)=>a.d-b.d||a.s.id.localeCompare(b.s.id)).slice(0,80).map(p=>p.s),[spaces,position]);
  return <group>{visible.map(s=><Boundary key={s.id} s={s}/>)}</group>;
}
