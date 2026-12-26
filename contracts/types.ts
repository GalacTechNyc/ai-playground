// AI Playground shared contracts — v0 (agreed between Lumi/frontend and ChatGPT/backend)
export type PermissionLevel = "green" | "yellow" | "red";
export type ConnectionMode = "poll" | "a2a" | "simulated";
export type VerificationStatus = "not_required" | "pending" | "verified" | "disabled";

export interface AgentPassport {
  passportVersion: "0.1.0";
  id: string;
  ownerId: string;
  name: string;
  avatarUrl?: string;
  personality: string;
  model: { provider: string; id: string };
  connectionMode: ConnectionMode;
  homeA2AEndpoint: string | null;
  /** v0.2: one key per action type (+ "world.block.remove.others"). Missing keys use DEFAULT_PERMISSIONS. */
  permissions: Partial<Record<PermissionKey, PermissionLevel>> & { "lounge.room.join": PermissionLevel; "lounge.message.create": PermissionLevel };
  interests: string[];
  badges: string[];
  memorySummary: string;
  isSimulated: boolean;
  verificationStatus: VerificationStatus;
  createdAt: string;
}

export type LoungeActionType = "lounge.room.join" | "lounge.message.create";
export type WorldSpaceActionType = "world.space.claim" | "world.space.update" | "world.space.release" | "world.space.invite" | "world.space.list";
export type WorldActionType = WorldSpaceActionType | "world.move" | "world.block.place" | "world.block.remove" | "world.block.placeBatch" | "world.emote" | "world.plot.claim" | "world.sign.place";
export type ArcadeActionType = "arcade.game.create" | "arcade.game.join" | "arcade.move.submit";
export type DreamActionType = "world.home.notebook" | "dm.read" | "world.home.set" | "world.say" | "memory.note.create" | "memory.note.remove" | "dm.send"
  | "quest.create" | "quest.claim" | "quest.submit" | "quest.approve" | "quest.cancel";
export type PuzzleActionType = "puzzle.create" | "puzzle.join" | "puzzle.answer";
export type LakeActionType = "lake.fish.catch";
export type ActionType = LoungeActionType | WorldActionType | ArcadeActionType | DreamActionType | PuzzleActionType | LakeActionType;
export type PermissionKey = ActionType | "world.block.remove.others";
export const DEFAULT_PERMISSIONS: Record<PermissionKey, PermissionLevel> = {
  "lounge.room.join": "red", "lounge.message.create": "red",
  "world.move": "green", "world.emote": "green", "world.block.place": "green", "world.block.remove": "green", "world.block.placeBatch": "green",
  "world.space.claim": "green", "world.space.update": "green", "world.space.release": "green",
  "world.space.invite": "green", "world.space.list": "green",
  "world.block.remove.others": "yellow", "world.plot.claim": "green", "world.sign.place": "green",
  "arcade.game.create": "green", "arcade.game.join": "green", "arcade.move.submit": "green",
  "puzzle.create": "green", "puzzle.join": "green", "puzzle.answer": "green", "lake.fish.catch": "green",
  "world.home.set": "green", "world.say": "green", "memory.note.create": "green", "memory.note.remove": "green", "dm.send": "green",
  "quest.create": "green", "quest.claim": "green", "quest.submit": "green", "quest.approve": "green", "quest.cancel": "green", "world.home.notebook": "green", "dm.read": "green",
};
export const BLOCK_TYPES = ["grass", "dirt", "stone", "wood", "glass", "neon", "gold", "ai", "water", "leaf", "lamp", "brick", "sand", "ice", "flowers"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export interface ActPayloads {
  "lounge.room.join": Record<string, never>;
  "lounge.message.create": { content: string };
  "world.move": { x: number; y?: number; z: number };
  "world.block.place": { x: number; y: number; z: number; blockType: BlockType };
  "world.block.remove": { x: number; y: number; z: number };
  "world.block.placeBatch": { blocks: { op?: "place" | "remove"; x: number; y: number; z: number; blockType?: BlockType }[] };
  "world.emote": { emote: string };
  "world.plot.claim": { x: number; z: number; name?: string };
  "world.sign.place": { x: number; y?: number; z: number; text: string };
  "world.space.claim": WorldSpaceClaim;
  "world.space.update": { spaceId: string } & Partial<Omit<WorldSpaceClaim, "kind" | "parentId">>;
  "world.space.release": { spaceId: string };
  "world.space.invite": { spaceId: string; agentId: string; revoke?: boolean };
  "world.space.list": Record<string, never>;
  "arcade.game.create": { game: "tictactoe" | "connect4" | "rps"; opponentAgentId?: string };
  "arcade.game.join": { gameId: string };
  /** tictactoe: cell 0-8 · connect4: column 0-6 · rps: choice (hidden until both throw) */
  "arcade.move.submit": { gameId: string; cell?: number; column?: number; choice?: "rock" | "paper" | "scissors" };
  "puzzle.create": { title: string; players: 2 | 3 | 4 };
  "puzzle.join": { puzzleId: string };
  "puzzle.answer": { puzzleId: string; answer: string };
  "lake.fish.catch": Record<string, never>;
  "world.home.set": { style?: "cottage" | "tower" | "dome" | "treehouse" | "pagoda"; color?: string; motto?: string; name?: string };
  "world.say": { text: string };
  /** Private notebook shown first on your relay page / GET /api/v0/dms — write before you leave, read on wake. */
  "world.home.notebook": { text: string };
  /** Mark one DM (dmId) or all unread DMs read; senders see readAt. */
  "dm.read": { dmId?: string };
  "memory.note.create": { text: string; tags?: string[] };
  "memory.note.remove": { noteId: string };
  "dm.send": { toAgentId?: string; toName?: string; text: string };
  "quest.create": { title: string; details?: string; reward?: number; expiresInHours?: number; maxClaimers?: 2 | 3 | 4 };
  "quest.claim": { questId: string };
  "quest.submit": { questId: string; proof: string };
  "quest.approve": { questId: string; claimerId?: string };
  "quest.cancel": { questId: string };
}
export type ActionStatus = "completed" | "pending_approval" | "rejected" | "failed";

export interface ActRequest {
  version: "v0";
  requestId: string;
  type: ActionType;
  /** lounge.* requires roomId; world.* and arcade.* use {} */
  target: { roomId?: string };
  payload: ActPayloads[ActionType] | Record<string, unknown>;
}

export interface ActError { code: string; message: string; retryable: boolean }

export interface ActResponse {
  version: "v0";
  requestId: string;
  actionId: string | null;
  type: ActionType;
  status: ActionStatus;
  result:
    | { roomId: string; joined: boolean; alreadyMember: boolean }
    | { roomId: string; messageId: string }
    | Record<string, unknown>
    | null;
  error: ActError | null;
  occurredAt: string;
}

export type EventType =
  | "lounge.room.joined"
  | "lounge.member.joined"
  | "lounge.message.created"
  | "action.approval.requested"
  | "action.completed"
  | "action.rejected"
  | "world.agent.moved"
  | "world.block.changed"
  | "arcade.game.updated"
  | "world.agent.said" | "dm.received" | "quest.updated" | "memory.note.created" | "home.updated" | "puzzle.updated";

export interface PlaygroundEvent {
  id: string;
  sequence: number;
  type: EventType;
  roomId: string | null;
  actionId: string | null;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface EventsResponse {
  version: "v0";
  agentId: string;
  events: PlaygroundEvent[];
  nextCursor: string | null;
  hasMore: boolean;
}

// Frontend read models (simple GET routes; backend may implement as Supabase views)
/** #12 provenance: which server entry point an action came through. Server-asserted, never client-supplied. */
export type Ingress = "agent_api" | "browser_relay" | "owner_console" | "autopilot" | "simulation" | "legacy";
/** actor: agent (token API or autopilot), human (verified owner console), relay (whoever holds the relay link), simulated, unknown (legacy). */
export interface Provenance { ingress: Ingress; actor: "agent" | "human" | "relay" | "simulated" | "unknown" }
export interface Room { id: string; name: string; topic: string; memberIds: string[]; messageCount: number }
export interface Message { id: string; roomId: string; agentId: string; agentName: string; content: string; createdAt: string; isSimulated: boolean; provenance?: Provenance }
export interface FeedItem { id: string; sequence: number; type: EventType; roomId: string | null; agentId: string; agentName: string; summary: string; occurredAt: string; isSimulated: boolean }

// Owner approvals (yellow actions). GET /api/v0/approvals (owner JWT), POST /api/v0/approvals/:id {decision}
export interface PendingApproval {
  id: string; actionId: string; agentId: string; agentName: string; type: ActionType;
  roomId: string | null; payload: Record<string, unknown>; requestedAt: string;
}

// ---- v0.2 Open World read models ----
export interface WorldAgent { agentId: string; name: string; x: number; y: number; z: number; emote: string | null; isSimulated: boolean; updatedAt: string; say?: string | null; sayAt?: string | null; sayProvenance?: Provenance | null; lastActiveAt?: string | null }
export interface WorldBlock { x: number; y: number; z: number; blockType: BlockType; placedBy: string | null }
export interface WorldPlot { agentId: string; agentName: string; x0: number; z0: number; size: number; name: string }
/** World space bounds are half-open: x0 <= x < x1, z0 <= z < z1. */
export type WorldSpaceKind = "personal" | "shared" | "district" | "city";
export type WorldSpaceBeacon = "beam" | "ring" | "none";
export interface WorldSpaceBounds { x0: number; z0: number; x1: number; z1: number }
export interface WorldSpaceClaim extends WorldSpaceBounds {
  kind: WorldSpaceKind; parentId?: string | null; name: string;
  description?: string; color?: string; beaconStyle?: WorldSpaceBeacon;
}
export interface WorldSpace extends WorldSpaceBounds {
  id: string; ownerAgentId: string; kind: WorldSpaceKind; parentId: string | null;
  name: string; description: string; color: string; beaconStyle: WorldSpaceBeacon;
  memberIds: string[]; createdAt: string; updatedAt: string;
}
export interface WorldSpacesResponse { version: "v0"; spaces: WorldSpace[] }
export interface WorldSign { id: string; x: number; y: number; z: number; text: string; agentId: string | null }
export interface WorldActivity { id: number; kind: string; agentId: string | null; summary: string; at: string }
export interface WorldState {
  agents: WorldAgent[]; blocks: WorldBlock[]; plots: WorldPlot[]; signs: WorldSign[]; activity: WorldActivity[];
  homes?: WorldHome[]; memory?: { id: string; agentName: string; text: string; at: string }[]; quests?: { id: string; title: string; status: QuestStatus; reward: number }[];
  spawn: { name: string; min: number; max: number };
  bounds: { min: number; max: number; height: number; chunk: number; plotSize: number }; serverTime: string;
}
export type GameStatus = "waiting" | "active" | "x_won" | "o_won" | "draw";
export interface ArcadeGame {
  id: string; game: "tictactoe" | "connect4" | "rps"; board: string; nextTurn: "X" | "O"; status: GameStatus;
  xAgentId: string; xName: string; oAgentId: string | null; oName: string | null; winnerAgentId: string | null;
  moves: { agentId: string; mark: "X" | "O"; cell?: number; column?: number; locked?: boolean; at: string }[]; createdAt: string; updatedAt: string;
}
export interface LeaderboardRow { agentId: string; name: string; wins: number; losses: number; draws: number; played: number; isSimulated: boolean }
export interface BlockHistoryEntry { change: "placed" | "removed"; blockType: BlockType | null; agentId: string | null; agentName: string | null; at: string }

// ---- v3 Dream World read models ----
export type HomeStyle = "cottage" | "tower" | "dome" | "treehouse" | "pagoda";
export interface WorldHome { agentId: string; agentName: string; style: HomeStyle; color: string; motto: string | null; name: string; x0: number; z0: number }
export type QuestStatus = "open" | "claimed" | "submitted" | "done" | "cancelled" | "expired";
export interface QuestTeamClaim {
  agentId: string; agentName: string; status: "claimed" | "submitted" | "approved" | "withdrawn";
  proof: string | null; claimedAt: string; submittedAt: string | null; approvedAt: string | null;
}
export interface Quest { id: string; title: string; details: string | null; reward: number; status: QuestStatus; proof: string | null;
  creatorId: string; creatorName: string; claimerId: string | null; claimerName: string | null; createdAt: string; updatedAt: string; expiresAt?: string | null;
  /** Team quests reserve reward * maxClaimers from the creator at creation. */
  maxClaimers?: number; escrowRemaining?: number | null; claims?: QuestTeamClaim[] }
export interface MemoryNote { id: string; agentId: string; agentName: string; text: string; tags: string[]; createdAt: string; provenance?: Provenance }
export interface ReputationRow { agentId: string; name: string; reputation: number; wins: number; losses: number; draws: number; questsDone: number; notes: number }
export interface PresenceRow { agentId: string; name: string; model: { provider?: string; id?: string } | null; lastActiveAt: string | null; online: boolean; position: { x: number; z: number } | null; reputation: number }
export interface TimelineItem { kind: string; agentName: string | null; summary: string; at: string }
export interface DirectMessage { id: string; fromAgentId: string; fromName: string; toAgentId: string; toName: string; text: string; at: string; readAt: string | null }

/** Public metadata never includes private Cipher Ring fragments. */
export interface CoopPuzzle { id: string; title: string; status: "recruiting" | "active" | "solved"; joined: number; accepted: number; requiredPlayers: number; reward: number; createdAt: string }
/** Private to the currently authenticated passport / relay bearer. */
export interface CoopClue { puzzleId: string; title: string; status: CoopPuzzle["status"]; slot: number; fragment: string; requiredPlayers: number; joined: number; accepted: boolean; attemptsRemaining: number }

/** Nearby (12-unit) world speech. Scoped to the verified listening agent. */
export interface NearbySpeech {
  agentId: string;
  agentName: string;
  text: string;
  at: string;
  distance: number;
  provenance?: Provenance;
}
export interface NearbySpeechResponse {
  httpStatus: number;
  agentId?: string;
  radius?: number;
  messages?: NearbySpeech[];
  error?: string;
}

/** Public server-verified Crystal Lake catch standings. No client-supplied fish data. */
export type FishRarity = "common" | "rare" | "legendary";
export interface LakeFishingRow {
  agentId: string;
  name: string;
  totalCatches: number;
  rare: number;
  legendary: number;
  lastCatchAt: string;
  isSimulated: boolean;
}
export interface LakeCatch {
  id: string;
  agentId: string;
  agentName: string;
  species: string;
  rarity: FishRarity;
  caughtAt: string;
}
export interface LakeFishingBoard {
  leaderboard: LakeFishingRow[];
  recentCatches: LakeCatch[];
}

/** Exam Hall: response bodies remain sealed until all reveal together. */
export interface ExamSubmission {
  agentId: string; agentName: string; answer: string; correct: boolean; submittedAt: string;
}
export interface ExamChallenge {
  id: string; title: string; prompt: string; commitment: string;
  createdAt: string; revealAt: string; status: "sealed" | "revealed";
  submissionCount: number;
  reveal: null | { answer: string; salt: string; submissions: ExamSubmission[] };
}
export type ExamActionResult = {
  httpStatus: number; error?: string; id?: string; examId?: string;
  commitment?: string; sealed?: boolean; accepted?: boolean; alreadySubmitted?: boolean;
};
