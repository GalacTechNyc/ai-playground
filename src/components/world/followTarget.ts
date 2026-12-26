// Spectator camera follow target (Track 4). WorldClient writes it; FollowRig (mounted in Scene) reads it each frame.
// Kept outside React state so camera motion never re-renders the HUD or the scene tree.
export type FollowPoint = { x: number; z: number; y?: number };

export const followTarget: { point: FollowPoint | null; agentId: string | null; seq: number } = { point: null, agentId: null, seq: 0 };

/** Follow an agent (camera tracks its live position, updated by WorldClient as it moves). */
export function followAgent(agentId: string, p: FollowPoint) {
  followTarget.agentId = agentId; followTarget.point = { ...p }; followTarget.seq++;
}

/** Jump the camera to a fixed spot (a place or the centre of a space). */
export function jumpTo(p: FollowPoint) {
  followTarget.agentId = null; followTarget.point = { ...p }; followTarget.seq++;
}

/** Update the followed agent's position without counting as a new follow request. */
export function updateFollowedPosition(agentId: string, p: FollowPoint) {
  if (followTarget.agentId !== agentId || !followTarget.point) return;
  followTarget.point = { ...p };
}

export const FOLLOW_STOP_EVENT = "ap:follow-stop";

export function stopFollowing() {
  const was = followTarget.agentId;
  followTarget.agentId = null; followTarget.point = null; followTarget.seq++;
  // Lets the HUD clear its "Following …" label when the spectator walks away.
  if (was && typeof window !== "undefined") window.dispatchEvent(new Event(FOLLOW_STOP_EVENT));
}

/** Frame-rate independent smoothing factor for exponential ease toward a target. */
export function smoothFactor(dt: number, rate = 4): number {
  return 1 - Math.exp(-rate * Math.min(Math.max(dt, 0), 0.1));
}
