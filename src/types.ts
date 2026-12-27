/**
 * ============================================================================
 *  THE CONTRACTS — Taiwan Squad: Lane 101
 * ============================================================================
 *  Owner: Engine & Rendering. Every agent imports from here. Changing a
 *  type here is a cross-team change: ADD optional fields freely, but do NOT
 *  rename/remove fields or change the meaning of existing ones.
 *
 *  Conventions
 *   - Units: 1 unit = 1 metre. Y is up. Yaw 0 looks down -Z; positive yaw
 *     turns left (counter-clockwise seen from above), like Object3D.rotation.y.
 *   - All Vector3 in events are fresh copies: listeners may keep them, emitters
 *     must not reuse/mutate them after emit.
 *   - Entity ids: player = 'player', enemies = EnemySpawn.id (e.g. 'e1'),
 *     hostage = 'hostage', doors = Door.id (e.g. 'B').
 * ============================================================================
 */
import type { Box3, Light, Mesh, Object3D, Vector3 } from 'three';
import type { Game } from './core/Game';

// ---------------------------------------------------------------------------
// Systems
// ---------------------------------------------------------------------------

/**
 * Every gameplay module is a System. Register with
 * `game.addSystem('player', new PlayerSystem())` (see main.ts).
 *
 * Lifecycle:
 *  - `init(game)` is awaited once, sequentially, in SYSTEM_ORDER. So when
 *    `player.init` runs, `level.init` has finished and `game.world.level` is set.
 *  - `fixedUpdate(dt)` (optional) runs at exactly 60 Hz (dt = 1/60), ONLY while
 *    state === 'playing', BEFORE the physics step. Put movement/physics here.
 *  - `update(dt)` runs once per rendered frame in EVERY state (dt is variable,
 *    clamped to 0.1 s). Check `game.state` yourself if you only care about play.
 *  - `dispose()` on teardown / restart.
 */
export interface System {
  init(game: Game): void | Promise<void>;
  update(dt: number): void;
  fixedUpdate?(dt: number): void;
  dispose?(): void;
}

/** Fixed system order. `Game` sorts registered systems by this list. */
export const SYSTEM_ORDER = ['level', 'player', 'ai', 'hostage', 'mission', 'ui', 'audio'] as const;
export type SystemKey = (typeof SYSTEM_ORDER)[number];

// ---------------------------------------------------------------------------
// Game state machine
// ---------------------------------------------------------------------------

/**
 * menu → briefing → playing ⇄ paused → won | lost → menu|briefing (restart)
 * Change with `game.setState(next)`; emits `stateChanged`.
 * Core behaviour: losing pointer lock while 'playing' auto-switches to 'paused'.
 * Physics + fixedUpdate only run in 'playing'.
 */
export type GameState = 'menu' | 'briefing' | 'playing' | 'paused' | 'won' | 'lost';

// ---------------------------------------------------------------------------
// Shared enums
// ---------------------------------------------------------------------------

export type EnemyRole = 'patrol' | 'guard' | 'lookout' | 'sleeper' | 'executioner';

export type EnemyState =
  | 'idle'
  | 'patrol'
  | 'sleeping'
  | 'suspicious'
  | 'investigating'
  | 'alerted'
  | 'combat'
  | 'searching'
  | 'stunned' // flashbanged
  | 'surrendered'
  | 'restrained' // zip-tied
  | 'dead';

export type HostageState = 'captive' | 'freed' | 'following' | 'extracted' | 'dead';

export type GearType = 'flashbang' | 'breachCharge' | 'lockpick' | 'optiwand' | 'zipties' | 'medkit';

/** How a door was opened. 'breach' = explosive/shotgun; 'kick' = loud melee open. */
export type DoorMethod = 'open' | 'lockpick' | 'breach' | 'kick' | 'key';

export type EntryId = 'A' | 'B' | 'C' | 'D';

export type NoiseKind = 'footstep' | 'gunshot' | 'suppressed' | 'door' | 'breach' | 'flashbang' | 'voice' | 'impact' | 'other';

export type LoseReason = 'playerKilled' | 'hostageKilled' | 'executionTimer' | 'aborted';

/** What a hit landed on. `id` for enemy = EnemySpawn.id. */
export type HitTarget =
  | { kind: 'enemy'; id: string; part?: 'head' | 'body' | 'limb' }
  | { kind: 'player' }
  | { kind: 'hostage' }
  | { kind: 'world'; object?: Object3D };

// ---------------------------------------------------------------------------
// Typed events  — game.events.emit('noise', {...}); game.events.on('noise', fn)
// ---------------------------------------------------------------------------

export interface GameEvents {
  // --- gameplay (required set) ---
  /** Something audible happened. AI hears it if within `radius` metres. `source` = entity id. */
  noise: { pos: Vector3; radius: number; source: string; kind?: NoiseKind };
  /** A weapon fired. `dir` normalised. `shooter` = 'player' | enemy id. */
  shot: { from: Vector3; dir: Vector3; shooter: string; weapon?: string; suppressed?: boolean };
  /** A shot/blast connected. Gameplay applies damage; UI/audio react. */
  hit: { target: HitTarget; damage: number; point: Vector3; normal?: Vector3; shooter?: string };
  enemyStateChanged: { id: string; state: EnemyState; prev?: EnemyState };
  /** An enemy raised the alarm (`by` = enemy id). Executioner timer usually starts. */
  alarmRaised: { by: string };
  /** Emitted by mission ~every second (and on change) while the execution countdown runs. */
  executionTimer: { secondsLeft: number };
  hostageFreed: Record<string, never>;
  hostageKilled: Record<string, never>;
  /** Player hp after damage (0..maxHp). */
  playerDamaged: { hp: number; amount?: number; from?: Vector3 };
  playerKilled: Record<string, never>;
  missionWon: Record<string, never>;
  missionLost: { reason: LoseReason };
  gearUsed: { type: GearType; pos?: Vector3 };
  doorOpened: { id: string; method: DoorMethod };
  /** New/updated objective text for the HUD (zh-TW + EN allowed, e.g. "救出人質 Rescue the hostage"). */
  objective: { text: string; id?: string; done?: boolean };

  // --- engine / meta ---
  stateChanged: { from: GameState; to: GameState };
  pointerLockChanged: { locked: boolean };
  loadingProgress: { loaded: number; total: number; url?: string };
  qualityChanged: { quality: QualityLevel };
  /** UI asks for a (re)start; mission/level/player listen and reset. */
  restartRequested: { entry?: EntryId; spawn?: string };
  /** Short HUD message / toast. */
  toast: { text: string; seconds?: number };
  /** Player interaction prompt (UI shows it; null text hides). */
  interactPrompt: { text: string | null };
  /** Player picked an entry point in briefing. */
  entrySelected: { entry: EntryId };
  /** Player updated soldier or weapon/gear loadout in briefing. */
  loadoutChanged: {
    soldier: string;
    primary: string;
    secondary: string;
    flashbang: number;
    breachCharge: number;
    medkit: number;
  };
}

export type GameEventName = keyof GameEvents;

// ---------------------------------------------------------------------------
// Level data — produced by the Level agent: `getLevelData()` in src/level/index.ts
// (also available as `game.world.level` after level.init)
// ---------------------------------------------------------------------------

export interface SpawnPoint {
  name: string; // e.g. 'lane-south', 'entry-A' ...
  pos: Vector3; // feet position
  yaw: number; // radians, see conventions
}

export interface EntryPoint {
  id: EntryId; // A store back room, B lockable iron gate, C breachable kitchen door, D rooftop plank
  label: string; // e.g. 'A — 便利商店後門 Store back room'
  pos: Vector3; // where the entry is (for briefing map / waypoint)
  spawn: string; // SpawnPoint.name the player starts at when choosing this entry
  doorId?: string; // Door.id guarding this entry, if any
}

export interface Door {
  id: string;
  mesh: Object3D; // the moving part (pivot already set by Level)
  locked: boolean; // needs lockpick/key/breach
  breachable: boolean; // accepts 'breach'
  readonly isOpen: boolean;
  /**
   * Try to open. Returns false if the method is not allowed (e.g. 'open' on a
   * locked door). Level implementation animates the door, disables its physics
   * collider, and emits `doorOpened` + a `noise` appropriate to the method.
   */
  open(method: DoorMethod): boolean;
  /** Interaction anchor (handle position) for prompts / AI. */
  pos: Vector3;
}

export interface EnemySpawn {
  id: string;
  pos: Vector3;
  yaw?: number;
  route?: string; // key into LevelData.patrolRoutes
  role: EnemyRole;
}

export interface LevelData {
  /** Root object the level added to the scene. */
  root: Object3D;
  playerSpawns: SpawnPoint[];
  entries: EntryPoint[];
  doors: Door[];
  patrolRoutes: Record<string, Vector3[]>;
  enemySpawns: EnemySpawn[];
  hostagePos: Vector3;
  extractionZone: Box3;
  /** Walkable geometry (world-space transforms applied via matrixWorld). For navmesh baking. */
  navMeshSource: Mesh[];
  /** Opaque geometry that blocks sight (walls, doors, crates). World registers BVHs for these. */
  losBlockers: Mesh[];
  lights: Light[];
}

// ---------------------------------------------------------------------------
// Shared world queries — `game.world`
// ---------------------------------------------------------------------------

/** Registered by the Player system: `game.world.player = handle`. */
export interface PlayerHandle {
  pos: Vector3; // feet position (live, mutate in place)
  hp: number;
  maxHp: number;
  crouched: boolean;
  alive: boolean;
  /** Eye position in world space. Writes into `out` if given. */
  getEyePos(out?: Vector3): Vector3;
  /** Normalised look direction. Optional helper. */
  getLookDir?(out?: Vector3): Vector3;
  /** Noise multiplier the AI can read (0 silent … 1 sprinting). */
  noiseLevel?: number;
  /** 0..1 how visible the player is (crouch/dark). AI may use it. */
  visibility?: number;
}

/** Registered by the AI system: `game.world.enemies.set(id, handle)`. */
export interface EnemyHandle {
  id: string;
  role: EnemyRole;
  state: EnemyState;
  pos: Vector3; // feet (live)
  hp: number;
  alive: boolean;
  object: Object3D; // visual root
  getHeadPos(out?: Vector3): Vector3;
}

/** Registered by the Hostage system: `game.world.hostage = handle`. */
export interface HostageHandle {
  pos: Vector3;
  state: HostageState;
  object: Object3D;
  /**
   * True while captive and `feet` is within reach (1.5 m, same storey). The PLAYER owns the
   * interact input: it checks this first and calls `free()`, so one key press never also
   * throws gear / opens a door / starts a lean.
   */
  canFree?(feet: Vector3): boolean;
  /** Free the hostage (no-op → false unless captive). */
  free?(): boolean;
}

export interface World {
  player: PlayerHandle | null;
  enemies: Map<string, EnemyHandle>;
  hostage: HostageHandle | null;
  level: LevelData | null;
  /**
   * TRUE when the segment from→to is CLEAR (nothing in `losBlockers` in between).
   * BVH-accelerated (three-mesh-bvh). Cheap enough for ~hundreds of calls/frame.
   */
  raycastLOS(from: Vector3, to: Vector3): boolean;
  /** First blocker hit along from→to (or null). Same BVH as raycastLOS. */
  raycastBlockers(from: Vector3, to: Vector3): { point: Vector3; distance: number; object: Object3D } | null;
  /** Replace the LOS blocker set (Level calls this; builds BVHs). */
  setLosBlockers(meshes: Mesh[]): void;
  addLosBlocker(mesh: Mesh): void;
  removeLosBlocker(mesh: Mesh): void;
}

// ---------------------------------------------------------------------------
// Rendering quality
// ---------------------------------------------------------------------------

export type QualityLevel = 'low' | 'medium' | 'high';

/** Physics user data attached to colliders so raycasts can be mapped to entities. */
export type ColliderTag =
  | { kind: 'world' }
  | { kind: 'door'; id: string }
  | { kind: 'player' }
  | { kind: 'enemy'; id: string; part?: 'head' | 'body' | 'limb' }
  | { kind: 'hostage' };
