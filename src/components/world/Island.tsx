"use client";
import { useEffect, useMemo, useRef } from "react";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { Billboard, Text } from "@react-three/drei";
import * as THREE from "three";
import { CORE_R, PLACES } from "@/lib/places";
import { terrainHeight } from "@/lib/world/terrain";

import { ISLAND_R } from "@/lib/places";
export { ISLAND_R };
import { LAKE, DOCK } from "./lake";
const AR = PLACES.find((p) => p.id === "arcade")!, WS = PLACES.find((p) => p.id === "workshop")!;
import { INTERACTABLES } from "./interactables";
import { CORE_TREES, FLOWER_COLORS, OUTER_TREES, TREES, scatter, scatterOuter, type Scatter } from "./meadow";
export { CORE_TREES, OUTER_TREES, TREES };
import TreeLOD from "./TreeLOD";
const FLOWERS = scatter(450, 1, CORE_TREES, 0.9, FLOWER_COLORS.length);
const BUSHES = scatter(90, 2, CORE_TREES, 2.4);
const ROCKS = scatter(60, 3, CORE_TREES, 2.6);
const OUTER_FLOWERS = scatterOuter(900, 11, OUTER_TREES, 2.6, FLOWER_COLORS.length);
const OUTER_BUSHES = scatterOuter(260, 12, OUTER_TREES, 5);
const OUTER_ROCKS = scatterOuter(200, 13, OUTER_TREES, 5.5);

/** One instanced mesh per scatter layer; optional per-instance colors. */
function ScatterLayer({ items, geo, y, scale = 1, color, palette, flat = true, ground = false }: { items: Scatter[]; geo: THREE.BufferGeometry; y: number; scale?: number; color?: string; palette?: readonly string[]; flat?: boolean; ground?: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useEffect(() => {
    const m = ref.current; if (!m) return; const o = new THREE.Object3D(); const c = new THREE.Color();
    items.forEach((it, i) => {
      o.position.set(it.x, (ground ? terrainHeight(it.x, it.z) : 0) + y * it.s * scale, it.z); o.rotation.set(0, it.rot, 0); o.scale.setScalar(it.s * scale); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
      if (palette) m.setColorAt(i, c.set(palette[it.color % palette.length]));
    });
    m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; m.computeBoundingSphere();
  }, [items, y, scale, palette, ground]);
  return <instancedMesh ref={ref} args={[geo, undefined, Math.max(items.length, 1)]} castShadow={!palette} receiveShadow>
    <meshStandardMaterial color={palette ? "#ffffff" : color} flatShading={flat} roughness={0.8} /></instancedMesh>;
}

function Meadow() {
  const stem = useMemo(() => new THREE.CylinderGeometry(0.03, 0.03, 0.5, 4), []);
  const bloom = useMemo(() => new THREE.IcosahedronGeometry(0.16, 0), []);
  const bush = useMemo(() => new THREE.IcosahedronGeometry(0.75, 0), []);
  const rock = useMemo(() => new THREE.DodecahedronGeometry(0.55, 0), []);
  return <group>
    <ScatterLayer items={FLOWERS} geo={stem} y={0.25} color="#15803d" />
    <ScatterLayer items={FLOWERS} geo={bloom} y={0.55} palette={FLOWER_COLORS} />
    <ScatterLayer items={BUSHES} geo={bush} y={0.45} color="#16a34a" />
    <ScatterLayer items={ROCKS} geo={rock} y={0.2} color="#94a3b8" />
    <ScatterLayer items={OUTER_FLOWERS} geo={stem} y={0.25} color="#15803d" ground />
    <ScatterLayer items={OUTER_FLOWERS} geo={bloom} y={0.55} palette={FLOWER_COLORS} ground />
    <ScatterLayer items={OUTER_BUSHES} geo={bush} y={0.45} color="#16a34a" ground />
    <ScatterLayer items={OUTER_ROCKS} geo={rock} y={0.2} color="#94a3b8" ground />
  </group>;
}


function Water() {
  const ref = useRef<THREE.Mesh>(null);
  useFrame((s) => { if (ref.current) ref.current.position.y = -0.35 + Math.sin(s.clock.elapsedTime * 0.8) * 0.06; });
  return <mesh ref={ref} rotation-x={-Math.PI / 2} position={[0, -0.35, 0]} receiveShadow><circleGeometry args={[1100, 64]} />
    <meshStandardMaterial color="#1e90c8" roughness={0.15} metalness={0.2} transparent opacity={0.92} /></mesh>;
}

function JumpPad({ x, z }: { x: number; z: number }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame((s) => { if (ref.current) (ref.current.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.5 + Math.sin(s.clock.elapsedTime * 4) * 0.8; });
  return <group position={[x, 0, z]}>
    <mesh position={[0, 0.1, 0]} receiveShadow><cylinderGeometry args={[1.1, 1.2, 0.2, 24]} /><meshStandardMaterial color="#334155" /></mesh>
    <mesh ref={ref} position={[0, 0.22, 0]}><cylinderGeometry args={[0.8, 0.8, 0.06, 24]} /><meshStandardMaterial color="#facc15" emissive="#facc15" toneMapped={false} /></mesh>
  </group>;
}

/** Outer terrain ring: flat plains near the core, gentle hills beyond
 *  r>100, sand beaches/coves at the shoreline. Vertex-colored heightfield
 *  from the pure terrainHeight() so visuals match walk/build logic. */
function OuterTerrain({ onGround }: { onGround: (e: ThreeEvent<PointerEvent>) => void }) {
  const geo = useMemo(() => {
    const g = new THREE.RingGeometry(CORE_R - 2, ISLAND_R + 42, 180, 56);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const grass = new THREE.Color("#5cc96b"), meadow = new THREE.Color("#74d67f"),
      sand = new THREE.Color("#f3dfa2"), hill = new THREE.Color("#4caf62"), c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i), r = Math.hypot(x, z);
      const h = terrainHeight(x, z);
      pos.setY(i, h - 0.03);
      if (h < -0.15 || r > ISLAND_R - 14) c.copy(sand);
      else if (h > 2.2) c.copy(hill);
      else c.copy(grass).lerp(meadow, Math.min(1, Math.max(0, h / 2)));
      colors.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    g.computeVertexNormals();
    return g;
  }, []);
  return <mesh geometry={geo} receiveShadow onPointerDown={onGround}>
    <meshStandardMaterial vertexColors flatShading roughness={0.9} /></mesh>;
}

export default function Island({ onGround, quality = "high" }: { onGround: (e: ThreeEvent<PointerEvent>) => void; quality?: "high" | "low" }) {
  const paths = PLACES.filter((p) => Math.hypot(p.x, p.z) > 10);
  return (
    <group>
      <Water />
      {/* original island, unchanged (core cylinders pinned to CORE_R) */}
      <mesh position={[0, -0.6, 0]} receiveShadow><cylinderGeometry args={[CORE_R + 5, CORE_R + 9, 1, 96]} /><meshStandardMaterial color="#f3dfa2" flatShading /></mesh>
      <mesh position={[0, -0.5, 0]} receiveShadow onPointerDown={onGround}><cylinderGeometry args={[CORE_R, CORE_R + 1.5, 1, 96]} /><meshStandardMaterial color="#5cc96b" flatShading /></mesh>
      {/* outer districts/plains/hills/beaches (r > CORE_R) */}
      <OuterTerrain onGround={onGround} />
      {/* paths from the plaza to each district */}
      {paths.map((p) => { const L = Math.hypot(p.x, p.z) - 6; const a = Math.atan2(p.x, p.z);
        return <mesh key={p.id} position={[Math.sin(a) * (6 + L / 2), 0.02, Math.cos(a) * (6 + L / 2)]} rotation-y={a} receiveShadow>
          <boxGeometry args={[3, 0.04, L]} /><meshStandardMaterial color="#e8d4a8" /></mesh>; })}
      {/* Spawn Commons plaza */}
      <mesh position={[0, 0.03, 0]} receiveShadow><cylinderGeometry args={[11.5, 11.5, 0.06, 64]} /><meshStandardMaterial color="#cbd5e1" /></mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.07, 0]}><ringGeometry args={[11.2, 11.6, 96]} /><meshBasicMaterial color="#7cf7d4" toneMapped={false} /></mesh>
      {/* Crystal Lake + dock */}
      <mesh position={[LAKE.x, 0.04, LAKE.z]} receiveShadow><cylinderGeometry args={[LAKE.r, LAKE.r, 0.05, 48]} /><meshStandardMaterial color="#38bdf8" roughness={0.1} transparent opacity={0.85} /></mesh>
      <mesh position={[DOCK.x, 0.3, (DOCK.z0 + DOCK.z1) / 2]} castShadow><boxGeometry args={[2, 0.2, DOCK.z1 - DOCK.z0]} /><meshStandardMaterial color="#a16207" /></mesh>
      {/* Arcade Hall */}
      <group position={[AR.x + 6, 0, AR.z]}>
        <mesh position={[0, 3, 0]} castShadow receiveShadow><boxGeometry args={[8, 6, 12]} /><meshStandardMaterial color="#312e81" /></mesh>
        <mesh position={[-4.05, 3, 0]}><boxGeometry args={[0.1, 4, 6]} /><meshStandardMaterial color="#f472b6" emissive="#f472b6" emissiveIntensity={1.5} toneMapped={false} /></mesh>
        <Billboard position={[0, 7.5, 0]}><Text fontSize={1.2} color="#f472b6" outlineWidth={0.05} outlineColor="#1e1b4b">ARCADE</Text></Billboard>
      </group>
      {/* Creator Workshop build zone */}
      <group position={[WS.x - 4, 0, WS.z]}>
        <mesh position={[0, 0.06, 0]} receiveShadow><boxGeometry args={[14, 0.1, 14]} /><meshStandardMaterial color="#ede9fe" /></mesh>
        <gridHelper args={[14, 14, "#a78bfa", "#c4b5fd"]} position={[0, 0.12, 0]} />
      </group>
      {/* trees (instanced) */}
      <TreeLOD trees={TREES} quality={quality} groundY={terrainHeight} />
      {/* wildflowers, bushes and rocks on open grass (instanced) */}
      <Meadow />
      {INTERACTABLES.filter((i) => i.kind === "jumpPad").map((i) => <JumpPad key={i.id} x={i.x} z={i.z} />)}
      {PLACES.filter((p) => p.id !== "tower" && p.id !== "lookout").map((p) => (
        <Billboard key={p.id} position={[p.x, p.id === "arcade" || p.id === "workshop" || p.id === "lounge" ? 9 : p.id === "spawn" ? 6.5 : 3.2, p.id === "spawn" ? -9 : p.z]}>
          <Text fontSize={0.8} color={p.color} outlineWidth={0.05} outlineColor="#0b1020">{p.label.toUpperCase()}</Text>
        </Billboard>))}
    </group>
  );
}
