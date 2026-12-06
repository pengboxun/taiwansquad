/**
 * Mission flow (owner: Gameplay agent): objectives, win/lose, after-action stats.
 *
 * Objectives (emitted in order, each first with done:false then done:true):
 *   infiltrate → locate → free → escort
 * Win: hostage inside LevelData.extractionZone with the player near → missionWon + setState('won').
 * Lose: playerKilled | hostageKilled | executionTimer reaching 0 → missionLost{reason} + setState('lost').
 * The execution countdown itself is driven by the AI executioner (see AISystem).
 *
 *   getStats(): MissionStats
 */
import { Vector3 } from 'three';
import type { Game } from '../core/Game';
import type { EntryId, LoseReason, System } from '../types';
import type { AISystem } from '../ai/AISystem';
import type { HostageSystem } from '../hostage/HostageSystem';

export interface MissionStats {
  /** Seconds of play time. */
  time: number;
  kills: number;
  headshots: number;
  shotsFired: number;
  shotsHit: number;
  /** shotsHit / shotsFired (0..1). */
  accuracy: number;
  detected: boolean;
  alarm: boolean;
  entry: EntryId | null;
  /** Enemies who surrendered / were stunned (non-lethal) during the mission. */
  surrendered: number;
  hostageFreed: boolean;
  result: 'inProgress' | 'won' | 'lost';
  loseReason: LoseReason | null;
}

interface Objective {
  id: string;
  text: string;
}

export const OBJECTIVES: Objective[] = [
  { id: 'infiltrate', text: '潛入大樓 Infiltrate the building' },
  { id: 'locate', text: '找到人質 Locate the hostage' },
  { id: 'free', text: '解救人質 Free the hostage' },
  { id: 'escort', text: '護送至警車 Escort to the police van' },
];

const PLAYER_NEAR = 5;
const _v = new Vector3();
const _v2 = new Vector3();

export class MissionSystem implements System {
  private game!: Game;
  private objIndex = -1;
  private started = false;
  private finished: 'won' | 'lost' | null = null;
  private pendingState: 'won' | 'lost' | null = null;
  private stats!: MissionStats;
  private entryChosen: EntryId | null = null;
  private endTime = 0;
  private lastShotT = -99;
  private offs: (() => void)[] = [];

  init(game: Game): void {
    this.game = game;
    this.resetStats();
    const ev = game.events;
    this.offs.push(
      ev.on('stateChanged', ({ to }) => {
        if (to === 'playing' && !this.started) this.begin();
      }),
      ev.on('restartRequested', ({ entry }) => {
        if (entry) this.entryChosen = entry;
        this.reset();
        if (game.state === 'playing') this.begin();
      }),
      ev.on('entrySelected', ({ entry }) => {
        this.entryChosen = entry;
        this.stats.entry = entry;
      }),
      ev.on('shot', ({ shooter }) => {
        if (shooter === 'player' && !this.finished) {
          this.stats.shotsFired++;
          this.lastShotT = this.game.time;
        }
      }),
      ev.on('hit', ({ shooter, target }) => {
        if (shooter !== 'player' || this.finished) return;
        // Count bullet hits only (not breach-charge blasts).
        if (target.kind === 'enemy' && this.game.time - this.lastShotT < 0.05) this.stats.shotsHit++;
      }),
      ev.on('enemyStateChanged', ({ id, state }) => {
        if (this.finished) return;
        if (state === 'dead') {
          const e = this.ai()?.getEnemy(id);
          if (!e || e.killedBy === 'player') {
            this.stats.kills++;
            if (e?.headshot) this.stats.headshots++;
          }
        }
        if (state === 'surrendered') this.stats.surrendered++;
        if (state === 'combat') this.stats.detected = this.stats.detected || (this.ai()?.playerDetected ?? true);
      }),
      ev.on('alarmRaised', () => {
        if (!this.finished) this.stats.alarm = true;
      }),
      ev.on('hostageFreed', () => {
        if (this.finished) return;
        this.stats.hostageFreed = true;
        this.complete('locate');
        this.complete('free');
      }),
      ev.on('doorOpened', ({ id }) => {
        const entry = this.game.world.level?.entries.find((e) => e.doorId === id);
        if (entry && !this.stats.entry) this.stats.entry = entry.id;
        if (entry) this.complete('infiltrate');
      }),
      ev.on('playerKilled', () => this.lose('playerKilled')),
      ev.on('hostageKilled', () => this.lose('hostageKilled')),
      ev.on('executionTimer', ({ secondsLeft }) => {
        if (secondsLeft === 0) this.lose('executionTimer');
      }),
    );
  }

  private ai(): AISystem | undefined {
    return this.game.getSystem<AISystem>('ai');
  }
  private hostageSys(): HostageSystem | undefined {
    return this.game.getSystem<HostageSystem>('hostage');
  }

  private resetStats() {
    this.stats = {
      time: 0,
      kills: 0,
      headshots: 0,
      shotsFired: 0,
      shotsHit: 0,
      accuracy: 0,
      detected: false,
      alarm: false,
      entry: this.entryChosen,
      surrendered: 0,
      hostageFreed: false,
      result: 'inProgress',
      loseReason: null,
    };
  }

  private reset() {
    this.objIndex = -1;
    this.started = false;
    this.finished = null;
    this.pendingState = null;
    this.endTime = 0;
    this.resetStats();
  }

  private begin() {
    this.started = true;
    this.objIndex = -1;
    this.advance();
  }

  private advance() {
    this.objIndex++;
    const o = OBJECTIVES[this.objIndex];
    if (o) this.game.events.emit('objective', { text: o.text, id: o.id, done: false });
  }

  /** Mark objective `id` done (and every earlier one). */
  private complete(id: string) {
    if (!this.started || this.finished) return;
    const idx = OBJECTIVES.findIndex((o) => o.id === id);
    while (this.objIndex <= idx && this.objIndex < OBJECTIVES.length) {
      const o = OBJECTIVES[this.objIndex];
      this.game.events.emit('objective', { text: o.text, id: o.id, done: true });
      this.advance();
    }
  }

  private lose(reason: LoseReason) {
    if (this.finished) return;
    this.finished = 'lost';
    this.endTime = this.game.time;
    this.stats.result = 'lost';
    this.stats.loseReason = reason;
    this.game.events.emit('missionLost', { reason });
    this.pendingState = 'lost';
    this.applyPendingState();
  }

  private win() {
    if (this.finished) return;
    const esc = OBJECTIVES[OBJECTIVES.length - 1];
    this.game.events.emit('objective', { text: esc.text, id: esc.id, done: true });
    this.objIndex = OBJECTIVES.length;
    this.finished = 'won';
    this.endTime = this.game.time;
    this.stats.result = 'won';
    this.hostageSys()?.markExtracted();
    this.game.events.emit('missionWon', {});
    this.pendingState = 'won';
    this.applyPendingState();
  }

  private applyPendingState() {
    if (!this.pendingState) return;
    if (this.game.state === this.pendingState) {
      this.pendingState = null;
      return;
    }
    if (this.game.state === 'playing' && this.game.setState(this.pendingState)) this.pendingState = null;
  }

  update(_dt: number): void {
    const g = this.game;
    this.applyPendingState();
    if (g.state !== 'playing' || !this.started || this.finished) return;
    const level = g.world.level;
    const p = g.world.player;
    const h = g.world.hostage;
    if (!level || !p) return;

    // Entry used: first entry the player comes close to (if not picked in briefing).
    if (!this.stats.entry) {
      for (const e of level.entries) {
        if (_v.subVectors(p.pos, e.pos).setY(0).length() < 2 && Math.abs(p.pos.y - e.pos.y) < 2) {
          this.stats.entry = e.id;
          break;
        }
      }
    }
    const cur = OBJECTIVES[this.objIndex]?.id;
    if (cur === 'infiltrate') {
      const nearEntry = level.entries.some((e) => _v.subVectors(p.pos, e.pos).setY(0).length() < 1.5 && Math.abs(p.pos.y - e.pos.y) < 2);
      const upstairs = p.pos.y > 2.5; // any upper floor / roof counts as inside
      if (nearEntry || upstairs) this.complete('infiltrate');
    }
    if (cur === 'locate' && h) {
      const eye = p.getEyePos(_v);
      const head = _v2.set(h.pos.x, h.pos.y + 1.0, h.pos.z);
      const d = eye.distanceTo(head);
      if (d < 3 || (d < 9 && Math.abs(p.pos.y - h.pos.y) < 1.5 && g.world.raycastLOS(eye, head))) this.complete('locate');
    }
    if (h && (h.state === 'following' || h.state === 'freed')) {
      const z = level.extractionZone;
      const hp = h.pos;
      const inZone =
        hp.x >= z.min.x && hp.x <= z.max.x && hp.z >= z.min.z && hp.z <= z.max.z && hp.y >= z.min.y - 1 && hp.y <= z.max.y + 1;
      const playerNear =
        p.alive &&
        (p.pos.distanceTo(hp) < PLAYER_NEAR || (p.pos.x >= z.min.x - 2 && p.pos.x <= z.max.x + 2 && p.pos.z >= z.min.z - 2 && p.pos.z <= z.max.z + 2));
      if (inZone && playerNear) this.win();
    }
  }

  getStats(): MissionStats {
    const s = { ...this.stats };
    s.time = this.finished ? this.endTime : this.game.time;
    s.accuracy = s.shotsFired > 0 ? s.shotsHit / s.shotsFired : 0;
    const ai = this.ai();
    if (ai) {
      s.alarm = s.alarm || ai.alarm;
      s.detected = s.detected || ai.playerDetected;
    }
    return s;
  }

  /** Current objective id or null. */
  getObjective(): { id: string; text: string } | null {
    return OBJECTIVES[this.objIndex] ?? null;
  }

  dispose(): void {
    this.offs.forEach((o) => o());
    this.offs = [];
  }
}
