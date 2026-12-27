/**
 * Defensive accessors for APIs owned by other agents (player / ai / mission).
 * Everything is optional-chained + try/catch so the UI never crashes while
 * those systems are still being written; callers get sane placeholders.
 */
import type { Game } from '../core/Game';
import type { EntryId, GearType } from '../types';

export interface HudState {
  hp: number;
  maxHp: number;
  weapon: string;
  soldierLabel: string;
  ammo: number | null;
  reserve: number | null;
  gear: Partial<Record<GearType, number>>;
  selectedGear: GearType | null;
  stance: string; // 'stand' | 'crouch' | 'prone' | 'sprint' ...
  lean: number; // -1 left … 0 … 1 right
  ads: boolean;
  reloading: boolean;
  /** 0..1 flashbang blindness reported by the player */
  flashed: number;
  /** 0..1 lockpick progress, null when not picking */
  lockpick: number | null;
  /** true when real data came from player.getHudState() */
  live: boolean;
}

export interface AwarenessEntry {
  id: string;
  pos: { x: number; y: number; z: number };
  value: number; // 0..1
  state: string;
}

export interface MissionStats {
  time: number;
  kills: number;
  headshots: number;
  shotsFired: number;
  shotsHit: number;
  detected: number;
  alarm: boolean;
  entry: EntryId | string | null;
}

type AnySys = Record<string, unknown> | undefined;

function sys(game: Game, key: 'player' | 'ai' | 'mission'): AnySys {
  try {
    return game.getSystem(key) as unknown as AnySys;
  } catch {
    return undefined;
  }
}

function call<T>(obj: AnySys, fn: string): T | undefined {
  try {
    const f = obj?.[fn];
    return typeof f === 'function' ? ((f as () => T).call(obj) ?? undefined) : undefined;
  } catch (err) {
    return undefined;
  }
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function readHud(game: Game): HudState {
  const raw = call<Record<string, unknown>>(sys(game, 'player'), 'getHudState');
  const p = game.world.player;
  const maxHp = num(raw?.maxHp, num(p?.maxHp, 100));
  let lean = 0;
  const rl = raw?.lean;
  if (typeof rl === 'number') lean = rl;
  else if (rl === 'left') lean = -1;
  else if (rl === 'right') lean = 1;
  return {
    hp: num(raw?.hp, num(p?.hp, 100)),
    maxHp,
    weapon: typeof raw?.weaponLabel === 'string' ? raw.weaponLabel : typeof raw?.weapon === 'string' ? raw.weapon : '—',
    soldierLabel: typeof raw?.soldierLabel === 'string' ? raw.soldierLabel : '',
    ammo: typeof raw?.ammo === 'number' ? raw.ammo : null,
    reserve: typeof raw?.reserve === 'number' ? raw.reserve : null,
    gear: (raw?.gear && typeof raw.gear === 'object' ? raw.gear : {}) as HudState['gear'],
    selectedGear: (typeof raw?.selectedGear === 'string' ? raw.selectedGear : null) as GearType | null,
    stance: normStance(typeof raw?.stance === 'string' ? raw.stance : p?.crouched ? 'crouch' : 'stand'),
    lean,
    ads: raw?.ads === true,
    reloading: raw?.reloading === true,
    flashed: num(raw?.flashed, 0),
    lockpick: typeof raw?.lockpick === 'number' ? raw.lockpick : null,
    live: !!raw,
  };
}

/** Player reports 'standing' | 'crouching' | 'sprinting'; normalise to stand/crouch/sprint/prone. */
function normStance(s: string): string {
  if (/crouch/.test(s)) return 'crouch';
  if (/sprint/.test(s)) return 'sprint';
  if (/prone/.test(s)) return 'prone';
  return 'stand';
}

const STATE_AWARE: Record<string, number> = {
  suspicious: 0.45,
  investigating: 0.65,
  searching: 0.6,
  alerted: 1,
  combat: 1,
};

export function readAwareness(game: Game): AwarenessEntry[] {
  const raw = call<unknown>(sys(game, 'ai'), 'getAwareness');
  if (Array.isArray(raw)) {
    return raw
      .filter((a) => a && typeof a === 'object' && a.pos)
      .map((a) => ({ id: String(a.id), pos: a.pos, value: num(a.value, 0), state: String(a.state ?? '') }));
  }
  // Fallback: derive a coarse value from enemy handles' states.
  const out: AwarenessEntry[] = [];
  try {
    for (const e of game.world.enemies.values()) {
      if (!e.alive) continue;
      const v = STATE_AWARE[e.state] ?? 0;
      if (v > 0) out.push({ id: e.id, pos: e.getHeadPos(), value: v, state: e.state });
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function readStats(game: Game): Partial<MissionStats> | undefined {
  return call<Partial<MissionStats>>(sys(game, 'mission'), 'getStats');
}
