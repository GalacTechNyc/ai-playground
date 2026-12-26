"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isHumanAuthored } from "@/lib/provenance";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Billboard, OrbitControls, Text, Sparkles, Stars } from "@react-three/drei";
import { EffectComposer, Bloom, Vignette } from "@react-three/postprocessing";
import * as THREE from "three";
import type { BlockType, WorldAgent, WorldBlock, WorldState } from "@contracts/types";
import { BLOCK_STYLE, PORTALS, agentHue, blockStyle } from "./blocks";
import Island, { ISLAND_R } from "./Island";
import { INTERACTABLES } from "./interactables";
import { input, player } from "./controls";
import { reconcileChunks } from "@/lib/world/chunks";
import { terrainHeight } from "@/lib/world/terrain";
import Dream from "./Dream";
import TraversalKit from "./TraversalKit";
import LampGlow from "./LampGlow";
import SignLayer from "./SignLayer";
import SpaceLayer from "@/components/SpaceLayer";
import FixItBoard from "./FixItBoard";
import ArcadeHall from "./ArcadeHall";
import CipherRingTerminal from "./CipherRingTerminal";
import ExamHall from "./ExamHall";
import Lake from "./Lake";
import LakeBoard from "./LakeBoard";
import FollowRig from "./FollowRig";
import { followTarget, stopFollowing } from "./followTarget";
import { boat, clampToLake, inLake, onDock, DOCK } from "./lake";
import Accessory from "./Accessories";
import { hearing, heardText, type Hearing } from "./proximity";
import { gait, hop, outfitFor, walkIntensity, smoothYaw, jumpPhase } from "./outfits";
import type { PortalStation } from "@/lib/world/traversal";

const PORTAL_STATIONS: PortalStation[] = PORTALS.map((p) => ({ id: p.id, label: p.label, href: p.href, color: p.color, radius: 3.2, position: { x: p.pos[0], y: 0, z: p.pos[2] } }));

export type BuildIntent = { kind: "place"; x: number; y: number; z: number } | { kind: "remove"; x: number; y: number; z: number } | { kind: "inspect"; x: number; y: number; z: number };

function BlockLayer({ type, blocks, onPick }: { type: BlockType; blocks: WorldBlock[]; onPick?: (e: ThreeEvent<PointerEvent>, b: WorldBlock) => void }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const style = blockStyle(type);
  useEffect(() => {
    const m = ref.current; if (!m) return; const o = new THREE.Object3D();
    blocks.forEach((b, i) => { o.position.set(b.x + 0.5, b.y + 0.5, b.z + 0.5); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
    m.count = blocks.length; m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere();
  }, [blocks]);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, Math.max(blocks.length, 1)]} castShadow receiveShadow
      onPointerDown={(e) => { if (e.instanceId != null && onPick) { e.stopPropagation(); onPick(e, blocks[e.instanceId]); } }}>
      <boxGeometry args={[0.98, 0.98, 0.98]} />
      <meshStandardMaterial color={style.color} emissive={style.emissive ?? "#000"} emissiveIntensity={style.intensity ?? 0}
        transparent={!!style.opacity} opacity={style.opacity ?? 1} roughness={0.55} metalness={type === "gold" ? 0.6 : 0.05} toneMapped={!style.emissive} />
    </instancedMesh>
  );
}

const SPEED = 4.5;
type AvatarMotion = { walk: number; jump: -1 | 0 | 1 };

/** Animate mesh groups directly in the R3F frame loop. This avoids the old
 * per-avatar setState(30 fps) that re-rendered labels, accessories and Text. */
function Blocky({ color, emote, pants = "#1e293b", motion, children }: {
  color: THREE.Color | string; emote: string | null; pants?: string;
  motion: React.RefObject<AvatarMotion>; children?: ReactNode;
}) {
  const root = useRef<THREE.Group>(null);
  const rightArm = useRef<THREE.Group>(null);
  const leftArm = useRef<THREE.Group>(null);
  const rightLeg = useRef<THREE.Group>(null);
  const leftLeg = useRef<THREE.Group>(null);

  useFrame((state) => {
    const { walk, jump } = motion.current;
    const t = state.clock.elapsedTime;
    const gt = gait(walk);
    const sw = Math.sin(t * gt.freq) * gt.amp;
    const airborneArms = jump > 0 ? -0.95 : jump < 0 ? -0.35 : 0;
    const airborneLegs = jump > 0 ? 0.42 : jump < 0 ? -0.15 : 0;
    const wave = emote === "wave" ? -2.6 + Math.sin(t * 8) * 0.4 : emote === "cheer" ? -2.9 : 0;
    if (root.current) root.current.rotation.x = gt.lean + (jump > 0 ? -0.12 : jump < 0 ? 0.08 : 0);
    if (rightArm.current) {
      rightArm.current.rotation.x = jump ? airborneArms : emote ? 0 : sw;
      rightArm.current.rotation.z = wave ? -wave * 0.35 : 0;
    }
    if (leftArm.current) {
      leftArm.current.rotation.x = jump ? airborneArms : -sw;
      leftArm.current.rotation.z = emote === "cheer" ? 1 : 0;
    }
    if (rightLeg.current) rightLeg.current.rotation.x = jump ? airborneLegs : -sw;
    if (leftLeg.current) leftLeg.current.rotation.x = jump ? -airborneLegs : sw;
  });
  const skin = "#ffd7b0";
  return <group ref={root}>
    <mesh position={[0, 1.35, 0]} castShadow><boxGeometry args={[0.8, 0.9, 0.42]} /><meshStandardMaterial color={color} /></mesh>
    <mesh position={[0, 2.1, 0]} castShadow><boxGeometry args={[0.56, 0.56, 0.56]} /><meshStandardMaterial color={skin} /></mesh>
    <mesh position={[0.13, 2.15, 0.29]}><boxGeometry args={[0.08, 0.1, 0.02]} /><meshBasicMaterial color="#111" /></mesh>
    <mesh position={[-0.13, 2.15, 0.29]}><boxGeometry args={[0.08, 0.1, 0.02]} /><meshBasicMaterial color="#111" /></mesh>
    <group ref={rightArm} position={[0.52, 1.75, 0]}><mesh position={[0, -0.4, 0]} castShadow><boxGeometry args={[0.24, 0.8, 0.24]} /><meshStandardMaterial color={skin} /></mesh></group>
    <group ref={leftArm} position={[-0.52, 1.75, 0]}><mesh position={[0, -0.4, 0]} castShadow><boxGeometry args={[0.24, 0.8, 0.24]} /><meshStandardMaterial color={skin} /></mesh></group>
    <group ref={rightLeg} position={[0.2, 0.9, 0]}><mesh position={[0, -0.45, 0]} castShadow><boxGeometry args={[0.3, 0.9, 0.3]} /><meshStandardMaterial color={pants} /></mesh></group>
    <group ref={leftLeg} position={[-0.2, 0.9, 0]}><mesh position={[0, -0.45, 0]} castShadow><boxGeometry args={[0.3, 0.9, 0.3]} /><meshStandardMaterial color={pants} /></mesh></group>
    {children}
  </group>;
}

function ago(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const m = Math.floor(ms / 60000); if (m < 1) return "just now"; if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60); return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

function Avatar({ a, bubble, low = false, badges }: { a: WorldAgent; bubble?: string; low?: boolean; badges?: readonly string[] }) {
  const g = useRef<THREE.Group>(null); const body = useRef<THREE.Group>(null);
  const motion = useRef<AvatarMotion>({ walk: 0, jump: 0 });
  const outfit = useMemo(() => outfitFor(a.name, a.agentId, badges), [a.name, a.agentId, badges]);
  const color = useMemo(() => new THREE.Color(`hsl(${agentHue(a.name)}, 80%, 58%)`), [a.name]);
  const emote = a.emote && Date.now() - Date.parse(a.updatedAt) < 20000 ? a.emote : null;
  // Truthful movement: avatars stand exactly at their server position. They only walk when the
  // server position changes (world.move / world.goto). No client-side wandering.
  const [hear, setHear] = useState<Hearing>("clear");
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setClock(Date.now()), 30000); return () => clearInterval(id); }, []);
  const wander = useRef({ tx: a.x, tz: a.z, wasTravelling: false, hopAt: -10 });
  useFrame((s, dt) => {
    const o = g.current; if (!o) return; dt = Math.min(dt, 0.05);
    const w = wander.current; const now = s.clock.elapsedTime;
    w.tx = a.x; w.tz = a.z;
    const dx = w.tx - o.position.x, dz = w.tz - o.position.z; let d = Math.hypot(dx, dz);
    const travelling = d > 4.5;
    let walk = 0;
    if (d > 150) { o.position.x = w.tx; o.position.z = w.tz; d = 0; }
    if (d > 0.05) {
      const speed = Math.max(SPEED, d / 10); // long trips finish in ~10s
      const step = Math.min(d, speed * dt); o.position.x += (dx / d) * step; o.position.z += (dz / d) * step;
      const want = Math.atan2(dx, dz); o.rotation.y = smoothYaw(o.rotation.y, want, dt, 11);
      walk = walkIntensity(speed, SPEED, travelling);
    } else if (body.current) {
      // in-place idle: gentle look-around, position untouched
      body.current.rotation.y = Math.sin(now * 0.4 + (agentHue(a.name) % 7)) * 0.35;
    }
    // Arrival hop: a long trip just ended at the server destination.
    if (w.wasTravelling && !travelling) w.hopAt = now;
    w.wasTravelling = travelling;
    const t = s.clock.elapsedTime;
    if (body.current) {
      const h = hop(now - w.hopAt);
      const gy = emote === "cheer" ? Math.abs(Math.sin(t * 6)) * 0.6 : walk ? Math.abs(Math.sin(t * gait(walk).freq)) * gait(walk).bob : Math.sin(t * 2) * 0.03;
      body.current.position.y = gy + h.y;
      body.current.scale.set(h.sx, h.sy, h.sx);
      if (emote === "dance") body.current.rotation.y = t * 4; else if (walk) body.current.rotation.y = 0; }
    const h2 = hearing(o.position.x - player.pos.x, o.position.z - player.pos.z); if (h2 !== hear) setHear(h2);
    motion.current.walk = walk;
  });
  const said = heardText(bubble, hear);
  const activeAt = Date.parse(a.lastActiveAt ?? a.updatedAt); const movedAt = Date.parse(a.updatedAt);
  const stale = !Number.isFinite(activeAt) || clock - activeAt > 30 * 60000;
  const movedAgo = ago(clock - movedAt);
  // Ghost agents inactive > 30 min so stale presence is obvious.
  useEffect(() => {
    body.current?.traverse((n) => {
      const m = (n as THREE.Mesh).material as THREE.Material | undefined; if (!m || Array.isArray(m)) return;
      const o = (m.userData.orig ??= { t: m.transparent, op: m.opacity }) as { t: boolean; op: number };
      m.transparent = stale || o.t; m.opacity = stale ? o.op * 0.35 : o.op; m.needsUpdate = true;
    });
  }, [stale, outfit]);
  // #12: when the agent's owner speaks through the owner console, say so on the name tag.
  const humanSpeaking = !!said && !!a.say && bubble === a.say && isHumanAuthored(a.sayProvenance);
  return (
    <group ref={g} position={[a.x, a.y, a.z]}>
      <group ref={body}><Blocky color={outfit.shirt ?? color} pants={outfit.pants} motion={motion} emote={emote}><Accessory outfit={outfit} low={low} /></Blocky></group>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.05, 0]}><ringGeometry args={[0.55, 0.7, 32]} /><meshBasicMaterial color={outfit.shirt ?? color} transparent opacity={0.7} toneMapped={false} /></mesh>
      <Billboard position={[0, 2.95, 0]}>
        <Text fontSize={0.36} color="#fff" outlineWidth={0.04} outlineColor="#0b1020" anchorY="bottom">{a.lastActiveAt && Date.now() - Date.parse(a.lastActiveAt) < 600000 ? "● " : "○ "}{a.name}{a.isSimulated ? " (sim)" : ""}{humanSpeaking ? " · human speaking" : ""}</Text>
        <Text position={[0, -0.22, 0]} fontSize={0.2} color={stale ? "#94a3b8" : "#cbd5e1"} outlineWidth={0.02} outlineColor="#0b1020" anchorY="top">{stale ? "inactive · " : ""}moved {movedAgo}</Text>
        {emote && <Text position={[0, 0.45, 0]} fontSize={0.3} color="#fbbf24" anchorY="bottom">✦ {emote}</Text>}
        {said && <group position={[0, emote ? 1.0 : 0.6, 0]}>
          <Text fontSize={0.3} maxWidth={5} color="#0b1020" anchorY="bottom" textAlign="center">{said}</Text>
          <mesh position={[0, 0.35, -0.02]}><planeGeometry args={[hear === "clear" ? 5.4 : 1.4, hear === "clear" ? Math.ceil(said.length / 22) * 0.4 + 0.3 : 0.6]} /><meshBasicMaterial color="#ffffff" transparent opacity={hear === "clear" ? 0.92 : 0.55} /></mesh>
        </group>}
      </Billboard>
    </group>
  );
}

function Player({ building }: { building: boolean }) {
  const g = useRef<THREE.Group>(null); const vel = useRef({ vy: 0, y: 0, vx: 0, vz: 0 });
  const motion = useRef<AvatarMotion>({ walk: 0, jump: 0 });
  const { camera, controls } = useThree() as unknown as { camera: THREE.Camera; controls: { target: THREE.Vector3; update: () => void } | null };
  const keys = useRef(new Set<string>());
  useEffect(() => {
    const ok = (e: KeyboardEvent) => !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement);
    const dn = (e: KeyboardEvent) => { if (!ok(e)) return; keys.current.add(e.code); if (e.code === "Space") e.preventDefault(); };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    window.addEventListener("keydown", dn); window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", dn); window.removeEventListener("keyup", up); };
  }, []);
  const color = useMemo(() => new THREE.Color("#f8fafc"), []);
  useFrame((s, dt) => {
    const o = g.current; if (!o) return; dt = Math.min(dt, 0.05);
    const k = keys.current;
    let ix = input.x + (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    let iz = input.z + (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const m = Math.hypot(ix, iz); if (m > 1) { ix /= m; iz /= m; }
    const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const v = vel.current;
    const swimming = !boat.riding && v.y <= 0.001 && inLake(o.position.x, o.position.z);
    const speed = (k.has("ShiftLeft") || input.run ? 10 : 6) * dt * (swimming ? 0.55 : 1);
    const before = o.position.clone();
    const mv = fwd.multiplyScalar(iz).add(right.multiplyScalar(ix));
    if (boat.riding) {
      // rowing: WASD/joystick steer the boat; the player sits in it
      if (mv.lengthSq() > 0.0001) { const b = clampToLake(boat.x + mv.x * speed * 0.8, boat.z + mv.z * speed * 0.8); boat.x = b.x; boat.z = b.z; boat.rot = Math.atan2(mv.x, mv.z); o.rotation.y = boat.rot; }
      o.position.set(boat.x, 0.35 + Math.sin(s.clock.elapsedTime * 1.6) * 0.05, boat.z); v.y = 0; v.vy = 0; input.jump = false;
    } else {
    if (mv.lengthSq() > 0.0001) { o.position.addScaledVector(mv, speed); o.rotation.y = smoothYaw(o.rotation.y, Math.atan2(mv.x, mv.z), dt, 14); }
    const r = Math.hypot(o.position.x, o.position.z); if (r > ISLAND_R - 1) o.position.multiplyScalar((ISLAND_R - 1) / r);
    const floor = onDock(o.position.x, o.position.z) ? DOCK.top : terrainHeight(o.position.x, o.position.z);
    if (v.y <= floor + 0.001 && (k.has("Space") || input.jump)) { v.vy = swimming ? 7 : 9; input.jump = false; }
    const pad = v.y <= floor + 0.001 ? INTERACTABLES.find((i) => i.kind === "jumpPad" && Math.hypot(o.position.x - i.x, o.position.z - i.z) < i.radius) : undefined; if (pad) v.vy = pad.launch;
    if (player.impulse) { v.vy = player.impulse.y; v.vx = player.impulse.x; v.vz = player.impulse.z; player.impulse = null; }
    if (v.y > floor || v.vy > 0) { o.position.x += v.vx * dt; o.position.z += v.vz * dt; } else { v.vx = 0; v.vz = 0; }
    v.vy -= 25 * dt; v.y = Math.max(floor, v.y + v.vy * dt); if (v.y === floor) v.vy = Math.max(v.vy, 0);
    o.position.y = v.y + (swimming ? -0.8 + Math.sin(s.clock.elapsedTime * 3) * 0.06 : 0);
    }
    player.pos.x = o.position.x; player.pos.y = o.position.y; player.pos.z = o.position.z;
    const delta = o.position.clone().sub(before);
    camera.position.add(delta);
    // Track 4: while the spectator follows an agent or jumps to a place, FollowRig owns the camera target.
    // Walking yourself releases the follow so the camera comes back to you.
    if (followTarget.point && mv.lengthSq() > 0.0001) stopFollowing();
    if (controls && !followTarget.point) { controls.target.set(o.position.x, o.position.y + 1.6, o.position.z); }
    const walk = mv.lengthSq() > 0.0001 && !boat.riding && v.y <= 0.401 ? (k.has("ShiftLeft") || input.run ? 1.5 : 1) : 0;
    const floorHere = onDock(o.position.x, o.position.z) ? DOCK.top : terrainHeight(o.position.x, o.position.z);
    const jump = boat.riding || swimming ? 0 : jumpPhase(v.y - floorHere, v.vy);
    motion.current.walk = walk; motion.current.jump = jump;
  });
  return (<group ref={g} position={[0, 0, 8]}>
    <Blocky color={color} motion={motion} emote={null} />
    <Billboard position={[0, 2.75, 0]}><Text fontSize={0.34} color="#7cf7d4" outlineWidth={0.04} outlineColor="#0b1020" anchorY="bottom">{building ? "You (builder)" : "You"}</Text></Billboard>
  </group>);
}

function DayNight({ low = false }: { low?: boolean }) {
  const sun = useRef<THREE.DirectionalLight>(null); const hemi = useRef<THREE.HemisphereLight>(null);
  const { scene } = useThree();
  const day = useMemo(() => new THREE.Color("#8fd3ff"), []), dusk = useMemo(() => new THREE.Color("#f59e8b"), []), night = useMemo(() => new THREE.Color("#0b1030"), []);
  const c = useMemo(() => new THREE.Color(), []);
  useFrame(() => {
    const ph = ((Date.now() / 1000) % 300) / 300; // 5-minute day
    const ang = ph * Math.PI * 2, h = Math.sin(ang);
    if (h > 0.25) c.copy(day); else if (h > -0.1) c.copy(night).lerp(dusk, (h + 0.1) / 0.35).lerp(day, Math.max(0, (h - 0.05) / 0.2)); else c.copy(night);
    if (!(scene.background instanceof THREE.Color)) scene.background = new THREE.Color(); (scene.background as THREE.Color).copy(c);
    if (scene.fog) (scene.fog as THREE.Fog).color.copy(c);
    if (sun.current) { sun.current.position.set(player.pos.x + Math.cos(ang) * 120, Math.max(8, h * 140), player.pos.z + 45); sun.current.target.position.set(player.pos.x, 0, player.pos.z); sun.current.target.updateMatrixWorld(); sun.current.intensity = Math.max(0.15, h * 2.4); }
    if (hemi.current) hemi.current.intensity = 0.35 + Math.max(0, h) * 0.8;
  });
  return (<>
    <hemisphereLight ref={hemi} args={["#dbeafe", "#3f6212", 0.9]} />
    <directionalLight ref={sun} position={[30, 50, 20]} intensity={2} castShadow={!low} shadow-mapSize={low ? [1024, 1024] : [2048, 2048]} shadow-camera-left={-150} shadow-camera-right={150} shadow-camera-top={150} shadow-camera-bottom={-150} shadow-camera-far={520} />
  </>);
}

function Portal({ p, onEnter }: { p: (typeof PORTALS)[number]; onEnter: (href: string) => void }) {
  const ring = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => { if (ring.current) ring.current.rotation.z += dt * 0.6; });
  const facing = Math.atan2(-p.pos[0], -p.pos[2]);
  return (
    <group position={p.pos} rotation-y={facing}>
      <mesh ref={ring} position={[0, 2.2, 0]} onClick={() => onEnter(p.href)} onPointerOver={() => (document.body.style.cursor = "pointer")} onPointerOut={() => (document.body.style.cursor = "")}>
        <torusGeometry args={[1.6, 0.14, 16, 64]} /><meshStandardMaterial color={p.color} emissive={p.color} emissiveIntensity={3} toneMapped={false} />
      </mesh>
      <mesh position={[0, 2.2, 0]} onClick={() => onEnter(p.href)}><circleGeometry args={[1.5, 48]} />
        <meshBasicMaterial color={p.color} transparent opacity={0.18} side={THREE.DoubleSide} toneMapped={false} /></mesh>
      <Sparkles position={[0, 2.2, 0]} count={40} scale={[3, 3, 1]} size={3} color={p.color} speed={0.6} />
      <Billboard position={[0, 4.4, 0]}><Text fontSize={0.5} color={p.color} outlineWidth={0.03} outlineColor="#07060d">{p.label}</Text></Billboard>
    </group>
  );
}

export type Quality = "high" | "low";

/** Blocks grouped by 16x16 chunk (mirrors DB chunk columns + apg_v0_world_chunks).
 *  Only chunks whose contents changed get new instance buffers. */
function ChunkedBlocks({ blocks, onPick }: { blocks: WorldBlock[]; onPick: (e: ThreeEvent<PointerEvent>, b: WorldBlock) => void }) {
  const prev = useRef(new Map<string, Map<BlockType, WorldBlock[]>>());
  const chunks = useMemo(() => {
    const { chunks: next } = reconcileChunks(prev.current, blocks);
    prev.current = next;
    return next;
  }, [blocks]);
  return <>{[...chunks].flatMap(([k, byType]) =>
    [...byType].map(([type, bs]) => <BlockLayer key={`${k}:${type}`} type={type} blocks={bs} onPick={onPick} />))}</>;
}

export default function Scene({ state, onIntent, onNavigate, building, bloom, bubbles, avatarBadges, quality = "high" }: {
  quality?: Quality; bubbles?: Record<string, string>; avatarBadges?: Record<string, readonly string[]>; state: WorldState | null; onIntent: (i: BuildIntent) => void; onNavigate: (href: string) => void; building: boolean; bloom: boolean;
}) {
  const byType = useMemo(() => {
    const m = new Map<BlockType, WorldBlock[]>(); for (const b of state?.blocks ?? []) { if (!m.has(b.blockType)) m.set(b.blockType, []); m.get(b.blockType)!.push(b); } return m;
  }, [state?.blocks]);
  const [hover] = useState(false);
  const low = quality === "low";
  const pickBlock = (e: ThreeEvent<PointerEvent>, b: WorldBlock) => {
    if (!building) return onIntent({ kind: "inspect", x: b.x, y: b.y, z: b.z });
    if (e.button === 2 || e.shiftKey) return onIntent({ kind: "remove", x: b.x, y: b.y, z: b.z });
    const n = e.face?.normal ?? new THREE.Vector3(0, 1, 0);
    onIntent({ kind: "place", x: b.x + Math.round(n.x), y: b.y + Math.round(n.y), z: b.z + Math.round(n.z) });
  };
  const pickGround = (e: ThreeEvent<PointerEvent>) => { if (!building || e.button !== 0) return; e.stopPropagation(); onIntent({ kind: "place", x: Math.floor(e.point.x), y: 0, z: Math.floor(e.point.z) }); };
  return (
    <Canvas key={quality} shadows={!low} dpr={low ? [0.75, 1] : [1, 1.75]} camera={{ position: [0, 7, 19], fov: 55, near: 0.1, far: 2400 }} onContextMenu={(e) => e.preventDefault()} gl={{ antialias: !low, powerPreference: low ? "low-power" : "high-performance" }}>
      <fog attach="fog" args={["#8fd3ff", 160, 950]} />
      <Stars radius={950} depth={120} count={low ? 400 : 1500} factor={4} fade speed={0.5} />
      <DayNight low={low} />
      <Island onGround={pickGround} quality={quality} />
      <Player building={building} />
      <FollowRig />
      {(state?.plots ?? []).map((p) => (
        <group key={p.agentId}>
          <mesh rotation-x={-Math.PI / 2} position={[p.x0 + 4, 0.015, p.z0 + 4]}><planeGeometry args={[8, 8]} /><meshBasicMaterial color={`hsl(${agentHue(p.agentName)},70%,55%)`} transparent opacity={0.12} /></mesh>
          <Billboard position={[p.x0 + 4, 0.4, p.z0 + 8.3]}><Text fontSize={0.35} color="#e7e5f4">{p.name}</Text></Billboard>
        </group>
      ))}
      <Dream state={state} onNavigate={onNavigate} />
      <FixItBoard onNavigate={onNavigate} />
      <ArcadeHall onNavigate={onNavigate} />
      <CipherRingTerminal onNavigate={onNavigate} />
      <ExamHall onNavigate={onNavigate} />
      <Lake enabled={!building} />
      <LakeBoard onNavigate={onNavigate} />
      <ChunkedBlocks blocks={state?.blocks ?? []} onPick={pickBlock} />
      <LampGlow blocks={byType.get("lamp") ?? []} playerPosition={player.pos} />
      <SignLayer signs={state?.signs ?? []} quality={quality} />
      <SpaceLayer />
      {PORTALS.map((p) => <Portal key={p.id} p={p} onEnter={onNavigate} />)}
      <TraversalKit playerPosition={player.pos} enabled={!building} showPortals={false} portals={PORTAL_STATIONS}
        onLaunch={(_, impulse) => { player.impulse = { ...impulse }; }} onEnterPortal={(portal) => onNavigate(portal.href)} />
      {(state?.agents ?? []).map((a) => <Avatar key={a.agentId} a={a} low={low} badges={avatarBadges?.[a.agentId]} bubble={a.say || bubbles?.[a.agentId]} />)}
      <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI / 2.05} minDistance={3} maxDistance={320} target={[0, 1.6, 8]} enablePan={false} />
      {bloom && !low && !hover && (
        <EffectComposer multisampling={0}>
          <Bloom intensity={0.6} luminanceThreshold={0.85} luminanceSmoothing={0.2} mipmapBlur />
          <Vignette eskil={false} offset={0.3} darkness={0.4} />
        </EffectComposer>
      )}
    </Canvas>
  );
}
