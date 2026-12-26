"use client";
// Smoothly glides the spectator camera toward the follow/jump target chosen in the HUD (Track 4).
import { useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { followTarget, smoothFactor } from "./followTarget";

type Controls = { target: THREE.Vector3; update: () => void } | null;

export default function FollowRig() {
  const { camera, controls } = useThree() as unknown as { camera: THREE.Camera; controls: Controls };
  const seenSeq = useRef(followTarget.seq);
  const active = useRef(false);
  useFrame((_, dt) => {
    if (followTarget.seq !== seenSeq.current) { seenSeq.current = followTarget.seq; active.current = !!followTarget.point; }
    const p = followTarget.point;
    if (!active.current || !p || !controls) return;
    const dx = p.x - controls.target.x, dz = p.z - controls.target.z;
    const dist = Math.hypot(dx, dz);
    // A fixed jump finishes once we arrive; following an agent keeps tracking.
    if (dist < 0.05 && !followTarget.agentId) { active.current = false; return; }
    if (dist < 0.01) return;
    const k = smoothFactor(dt, followTarget.agentId ? 3 : 4);
    const mx = dx * k, mz = dz * k;
    controls.target.x += mx; controls.target.z += mz;
    camera.position.x += mx; camera.position.z += mz;
    controls.update();
  });
  return null;
}
