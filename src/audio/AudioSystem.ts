/**
 * Audio system (owner: UI/Audio agent). 100% synthesized Web Audio — no files.
 * Listens to game events only; the listener follows game.camera every frame.
 *
 *  shot           → player weapon (head-locked) / enemy weapon (HRTF panner at `from`,
 *                    air absorption by distance, muffled when occluded via world.raycastLOS)
 *  hit            → flesh / concrete impacts at `point`, hit-confirm tick for the player
 *  playerDamaged  → body thud
 *  doorOpened     → creak / lockpick unlock / breach explosion / kick
 *  gearUsed       → pin pull, charge placement, lockpick ticks, zip-ties, medkit, optiwand
 *  noise          → flashbang bang (+ tinnitus + 4 s duck when close), breach fallback, voice
 *  enemyStateChanged / alarmRaised → formant voice barks
 *  executionTimer → heartbeat + final-10 s clock ticks
 *  footsteps      → derived from player/enemy movement; surface from level mesh userData
 *  ambience       → traffic bed, scooters, MRT, neon hum
 *  window 'ts-ui' → menu hover/click blips (dispatched by UISystem)
 */
import { Quaternion, Raycaster, Vector3, type Object3D } from 'three';

const DOWN = new Vector3(0, -1, 0);
import type { Game } from '../core/Game';
import type { GameEvents, System } from '../types';
import { settings } from '../ui/settings';
import { Ambience } from './ambience';
import { AudioEngine, rand, type Vec } from './engine';
import * as S from './sfx';
import { bark, type BarkKind } from './voice';

interface Walker {
  last: Vector3;
  acc: number;
  seed: number;
}

export class AudioSystem implements System {
  private game!: Game;
  private e: AudioEngine | null = null;
  private amb: Ambience | null = null;
  private offs: (() => void)[] = [];
  private listenerPos = new Vector3();
  private fwd = new Vector3();
  private up = new Vector3();
  private tmp = new Vector3();
  private q = new Quaternion();
  private walkers = new Map<string, Walker>();
  private voiceSeed = new Map<string, number>();
  private barkCooldown = new Map<string, number>();
  private lastBlast = -10;
  private timerLeft = -1;
  private nextBeat = 0;
  private lastTickSec = -1;
  private pickingUntil = 0;
  private pickNext = 0;
  private ray = new Raycaster();
  private pickPos = new Vector3();
  private duckUntil = 0;
  private paused = false;

  init(game: Game): void {
    this.game = game;
    try {
      this.e = new AudioEngine();
    } catch (err) {
      console.warn('[audio] Web Audio unavailable', err);
      return;
    }
    const e = this.e;
    e.setVolume(settings.volume);
    this.offs.push(settings.onChange(() => e.setVolume(settings.volume)));
    this.amb = new Ambience(e);

    // Resume on first user gesture (autoplay policy).
    const resume = () => {
      if (e.ctx.state !== 'running') e.ctx.resume().then(() => this.onRunning()).catch(() => {});
      else this.onRunning();
    };
    for (const type of ['pointerdown', 'keydown', 'click'] as const) {
      window.addEventListener(type, resume, { capture: true });
      this.offs.push(() => window.removeEventListener(type, resume, { capture: true }));
    }
    e.ctx.addEventListener('statechange', () => {
      if (e.ctx.state === 'running') this.onRunning();
    });

    const onUi = (ev: Event) => {
      if (!e.running) return;
      const kind = (ev as CustomEvent).detail;
      const out = e.out({ bus: 'ui', life: 0.3 });
      if (kind === 'hover') S.uiHover(e, out, e.now);
      else S.uiClick(e, out, e.now);
    };
    window.addEventListener('ts-ui', onUi);
    this.offs.push(() => window.removeEventListener('ts-ui', onUi));

    this.bindEvents();
  }

  private onRunning() {
    if (!this.e || !this.amb) return;
    this.amb.start();
    if (!this.neonAttached) {
      this.neonAttached = true;
      try {
        this.amb.attachNeon(this.game.world.level?.root);
      } catch (err) {
        console.warn('[audio] neon scan failed', err);
      }
    }
  }
  private neonAttached = false;

  // ------------------------------------------------------------------ events
  private bindEvents() {
    const ev = this.game.events;
    const on = <K extends keyof GameEvents>(k: K, fn: (p: GameEvents[K]) => void) =>
      this.offs.push(
        ev.on(k, (p) => {
          if (!this.e?.running) return;
          try {
            fn(p);
          } catch (err) {
            console.warn(`[audio] ${String(k)} handler`, err);
          }
        }),
      );

    on('shot', (p) => this.onShot(p));
    on('hit', (p) => this.onHit(p));
    on('playerDamaged', ({ amount }) => {
      const e = this.e!;
      S.playerHurt(e, e.out({ life: 0.6 }), e.now, amount ?? 20);
    });
    on('doorOpened', ({ id, method }) => this.onDoor(id, method));
    on('gearUsed', ({ type, pos }) => this.onGear(type, pos));
    on('noise', ({ kind, pos, source }) => {
      if (kind === 'flashbang') this.onFlashbang(pos);
      else if (kind === 'breach') this.blast(pos);
      else if (kind === 'voice' && source !== 'player' && source !== 'hostage') this.bark(source, 'call', pos);
    });
    on('enemyStateChanged', ({ id, state, prev }) => {
      const map: Partial<Record<string, BarkKind>> = {
        suspicious: 'query',
        investigating: 'mutter',
        searching: 'call',
        alerted: 'shout',
        combat: prev === 'alerted' ? undefined : 'shout',
        surrendered: 'plead',
        stunned: 'groan',
        dead: 'death',
      };
      const k = map[state];
      if (k) this.bark(id, k, undefined, k === 'death' || k === 'shout');
    });
    on('alarmRaised', ({ by }) => {
      this.bark(by, 'shout', undefined, true);
      const e = this.e!;
      // tension sting: low swell
      const out = e.out({ life: 3, gain: 0.6 });
      e.tone(out, e.now, { f: 49, dur: 2.2, gain: 0.25, attack: 0.25 });
      e.noise(out, e.now, { dur: 2, gain: 0.08, type: 'lowpass', freq: 140, buf: e.brown, attack: 0.3 });
    });
    on('executionTimer', ({ secondsLeft }) => {
      if (this.timerLeft < 0) this.nextBeat = 0;
      this.timerLeft = secondsLeft;
    });
    on('hostageFreed', () => {
      this.timerLeft = -1;
      const e = this.e!;
      S.radioSquelch(e, e.out({ bus: 'ui', life: 1 }), e.now);
    });
    on('missionWon', () => {
      this.timerLeft = -1;
      const e = this.e!;
      S.radioSquelch(e, e.out({ bus: 'ui', life: 1 }), e.now + 0.2);
    });
    on('missionLost', () => {
      this.timerLeft = -1;
      const e = this.e!;
      S.lossSting(e, e.out({ bus: 'ui', life: 4 }), e.now);
    });
    // restart/state must also work while the context is suspended
    this.offs.push(ev.on('restartRequested', () => this.reset()), ev.on('stateChanged', ({ to }) => this.onState(to)));
  }

  private reset() {
    this.timerLeft = -1;
    this.walkers.clear();
    this.pickingUntil = 0;
    this.lastTickSec = -1;
  }

  private onState(to: string) {
    const e = this.e;
    if (!e) return;
    const t = e.now;
    // pause / menus: muffle and lower the world; gameplay: open up
    this.paused = to !== 'playing';
    const muffled = to === 'paused' || to === 'won' || to === 'lost';
    e.world.gain.setTargetAtTime(muffled ? 0.45 : 1, t, 0.15);
    if (t > this.duckUntil) e.duckLP.frequency.setTargetAtTime(muffled ? 650 : 20000, t, 0.12);
  }

  private onShot({ from, shooter, weapon, suppressed }: GameEvents['shot']) {
    const e = this.e!;
    const t = e.now;
    const w = (weapon ?? '').toLowerCase();
    const isPistol = /pistol|glock|p226|p320|handgun|sidearm|usp|m9|t75/.test(w);
    if (shooter === 'player') {
      if (w === 'minigun') S.minigun(e, e.out({ wet: 0.65, life: 1.4 }), t);
      else if (w === 'shotgun') S.shotgun(e, e.out({ wet: 0.7, life: 2.6 }), t);
      else if (w === 'dmr') S.dmr(e, e.out({ wet: 0.65, life: 2.5 }), t);
      else if (w === 'pistol_heavy') S.heavyPistol(e, e.out({ wet: 0.6, life: 2.2 }), t);
      else if (w === 'smg' && suppressed) S.suppressedSmg(e, e.out({ wet: 0.16, life: 0.9 }), t);
      else if (suppressed) S.suppressedPistol(e, e.out({ wet: 0.15, life: 1 }), t);
      else if (isPistol) S.pistol(e, e.out({ wet: 0.5, life: 2 }), t);
      else S.carbine(e, e.out({ wet: 0.6, life: 2.5 }), t);
      return;
    }
    const { lp, gain, dist } = this.propagation(from);
    const far = dist > 25;
    const out = e.out({ pos: from, ref: suppressed ? 2 : 7, lp, gain, wet: 0.45 + Math.min(0.4, dist / 60), life: 2.5 });
    if (suppressed) S.suppressedPistol(e, out, t);
    else if (isPistol) S.pistol(e, out, t, far);
    else S.carbine(e, out, t, far);
  }

  private onHit({ target, point, shooter, damage }: GameEvents['hit']) {
    const e = this.e!;
    const t = e.now;
    if (target.kind === 'world') {
      const { lp, gain } = this.propagation(point);
      S.concreteImpact(e, e.out({ pos: point, ref: 1.5, lp, gain, wet: 0.25, life: 1 }), t);
      return;
    }
    if (target.kind === 'enemy' || target.kind === 'hostage') {
      const { lp, gain } = this.propagation(point);
      S.fleshHit(e, e.out({ pos: point, ref: 1.5, lp, gain, life: 0.6 }), t, target.kind === 'enemy' && target.part === 'head');
      if (shooter === 'player' && target.kind === 'enemy' && damage > 0) {
        let dead = false;
        try {
          dead = this.game.world.enemies.get(target.id)?.alive === false;
        } catch {
          /* ignore */
        }
        S.hitTick(e, e.out({ bus: 'ui', life: 0.4 }), t + 0.02, dead);
      }
    }
  }

  private doorPos(id: string): Vec | undefined {
    try {
      const lvl = this.game.world.level;
      const d = lvl?.doors?.find((x) => x.id === id);
      if (d) return d.pos;
      return lvl?.entries?.find((x) => x.doorId === id || x.id === id)?.pos;
    } catch {
      return undefined;
    }
  }

  private onDoor(id: string, method: GameEvents['doorOpened']['method']) {
    const e = this.e!;
    const t = e.now;
    const pos = this.doorPos(id);
    const prop = pos ? this.propagation(pos) : { lp: 20000, gain: 1 };
    const out = (wet = 0.35, life = 2.5, ref = 2.5) => e.out({ pos, ref, lp: prop.lp, gain: prop.gain, wet, life });
    switch (method) {
      case 'breach':
        this.blast(pos);
        break;
      case 'kick':
        S.doorKick(e, out(0.45, 1.5, 5), t);
        S.doorCreak(e, out(0.3), t + 0.1, 0.5);
        break;
      case 'lockpick':
        this.pickingUntil = 0;
        S.unlockClunk(e, out(0.2, 1), t);
        S.doorCreak(e, out(), t + 0.35);
        break;
      case 'key':
        S.unlockClunk(e, out(0.2, 1), t);
        S.doorCreak(e, out(), t + 0.3);
        break;
      default:
        S.doorCreak(e, out(), t);
    }
  }

  private onGear(type: GameEvents['gearUsed']['type'], pos?: Vec) {
    const e = this.e!;
    const t = e.now;
    const near = e.out({ wet: 0.12, life: 2.5, gain: 0.9 });
    switch (type) {
      case 'flashbang':
        // gearUsed{flashbang} is emitted at detonation (AI stun contract); the bang
        // itself comes from noise{kind:'flashbang'}, so nothing extra here.
        break;
      case 'breachCharge':
        S.chargePlace(e, near, t);
        break;
      case 'lockpick':
        // emitted when picking STARTS: tick in short chunks until doorOpened,
        // the player moves off the lock, or ~4.5 s pass.
        this.pickingUntil = t + 4.5;
        this.pickNext = 0;
        if (this.game.world.player) this.pickPos.copy(this.game.world.player.pos);
        break;
      case 'zipties':
        S.zipTie(e, near, t);
        break;
      case 'medkit':
        S.medkit(e, near, t);
        break;
      case 'optiwand':
        S.optiwand(e, near, t);
        break;
    }
    void pos;
  }

  /** Explosion with de-dup (doorOpened 'breach' + noise 'breach' arrive together). */
  private blast(pos?: Vec) {
    const e = this.e!;
    if (e.now - this.lastBlast < 0.4) return;
    this.lastBlast = e.now;
    const p = pos ?? this.listenerPos;
    const { lp, gain, dist } = this.propagation(p);
    S.explosion(e, e.out({ pos: p, ref: 8, lp: Math.max(lp, 900), gain, wet: 0.85, life: 3.5 }), e.now);
    if (dist < 10) this.duckWorld(1.6, 0.4, 1200);
  }

  private onFlashbang(pos: Vec) {
    const e = this.e!;
    const { lp, gain, dist, clear } = this.propagation(pos);
    S.flashBang(e, e.out({ pos, ref: 9, lp: Math.max(lp, 1200), gain, wet: 0.8, life: 2.5 }), e.now);
    // tinnitus if close enough (LOS or very close)
    const strength = dist < 3 ? 1 : clear && dist < 14 ? 1 - (dist - 3) / 14 : 0;
    if (strength > 0.05) {
      const dur = 4;
      S.ringing(e, e.out({ bus: 'ring', life: dur + 0.5 }), e.now + 0.03, dur, 0.4 + 0.6 * strength);
      this.duckWorld(dur, 0.12 + (1 - strength) * 0.4, 320);
    }
  }

  /** Duck everything except the ring bus for `dur` seconds (muffled hearing). */
  private duckWorld(dur: number, depth: number, lpHz: number) {
    const e = this.e!;
    const t = e.now;
    this.duckUntil = Math.max(this.duckUntil, t + dur);
    const g = e.duck.gain, f = e.duckLP.frequency;
    g.cancelScheduledValues(t);
    f.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(depth, t + 0.03);
    g.setValueAtTime(depth, t + dur * 0.3);
    g.linearRampToValueAtTime(1, t + dur);
    f.setValueAtTime(f.value, t);
    f.exponentialRampToValueAtTime(lpHz, t + 0.04);
    f.setValueAtTime(lpHz, t + dur * 0.3);
    f.exponentialRampToValueAtTime(this.paused ? 650 : 20000, t + dur);
  }

  private bark(id: string, kind: BarkKind, pos?: Vec, force = false) {
    const e = this.e;
    if (!e?.running) return;
    const t = e.now;
    const cd = this.barkCooldown.get(id) ?? 0;
    if (!force && t < cd) return;
    let p: Vec | undefined = pos;
    if (!p) {
      try {
        p = this.game.world.enemies.get(id)?.getHeadPos(new Vector3());
      } catch {
        /* ignore */
      }
    }
    let seed = this.voiceSeed.get(id);
    if (seed === undefined) this.voiceSeed.set(id, (seed = Math.random()));
    const prop = p ? this.propagation(p) : { lp: 20000, gain: 1 };
    const out = e.out({ pos: p, ref: kind === 'shout' ? 5 : 2.5, lp: prop.lp, gain: prop.gain, wet: 0.35, life: 2.5 });
    const len = bark(e, out, t + rand(0.05, 0.25), kind, seed);
    this.barkCooldown.set(id, t + len + 1.2);
  }

  /** Distance + occlusion filtering for a world position. */
  private propagation(pos: Vec): { lp: number; gain: number; dist: number; clear: boolean } {
    const d = this.tmp.set(pos.x, pos.y, pos.z).distanceTo(this.listenerPos);
    let lp = Math.max(1800, 20000 * Math.exp(-d / 45));
    let gain = 1;
    let clear = true;
    try {
      const w = this.game.world;
      if (w.raycastLOS && d > 0.5) clear = w.raycastLOS(this.listenerPos, this.tmp);
    } catch {
      clear = true;
    }
    if (!clear) {
      lp = Math.min(lp, 650);
      gain = 0.6;
    }
    return { lp, gain, dist: d, clear };
  }

  // ------------------------------------------------------------------ frame
  update(dt: number): void {
    const e = this.e;
    if (!e) return;
    const cam = this.game.camera;
    cam.updateMatrixWorld();
    cam.getWorldPosition(this.listenerPos);
    cam.getWorldDirection(this.fwd);
    this.up.set(0, 1, 0).applyQuaternion(cam.getWorldQuaternion(this.q));
    this.lastDt = Math.max(1e-3, dt);
    if (!e.running) return;
    e.setListener(this.listenerPos, this.fwd, this.up);
    this.amb?.update(this.listenerPos);

    const playing = this.game.state === 'playing';
    if (playing) {
      this.footsteps(dt);
      this.heartbeat(dt);
      this.lockpicking();
    }
  }

  private lockpicking() {
    const e = this.e!;
    const t = e.now;
    if (t >= this.pickingUntil) return;
    const p = this.game.world.player;
    if (!p || !p.alive || p.pos.distanceTo(this.pickPos) > 0.25) {
      this.pickingUntil = 0;
      return;
    }
    if (t >= this.pickNext) {
      S.lockpickTicks(e, e.out({ wet: 0.12, life: 0.8, gain: 0.9 }), t, 0.35);
      this.pickNext = t + 0.35;
    }
  }

  private heartbeat(dt: number) {
    if (this.timerLeft < 0) return;
    const e = this.e!;
    this.timerLeft = Math.max(0, this.timerLeft - dt);
    const t = e.now;
    if (this.nextBeat === 0) this.nextBeat = t + 0.1;
    if (t >= this.nextBeat && this.timerLeft > 0) {
      const urgency = 1 - Math.min(1, this.timerLeft / 60);
      S.heartbeat(e, e.out({ bus: 'ui', life: 0.6 }), t, 0.6 + urgency * 0.5);
      this.nextBeat = t + (1.05 - urgency * 0.5);
    }
    const sec = Math.ceil(this.timerLeft);
    if (sec !== this.lastTickSec) {
      this.lastTickSec = sec;
      if (sec <= 10 && sec > 0) S.clockTick(e, e.out({ bus: 'ui', life: 0.3 }), t, sec <= 5 ? 1.4 : 1);
    }
  }

  private footsteps(_dt: number) {
    const w = this.game.world;
    // player
    const p = w.player;
    if (p && p.alive) this.walk('player', p.pos, p.crouched, true);
    // enemies
    try {
      for (const en of w.enemies.values()) if (en.alive && en.state !== 'restrained' && en.state !== 'surrendered') this.walk(en.id, en.pos, false, false);
    } catch {
      /* ignore */
    }
  }

  private walk(id: string, pos: Vector3, crouched: boolean, isPlayer: boolean) {
    const e = this.e!;
    let wk = this.walkers.get(id);
    if (!wk) {
      this.walkers.set(id, (wk = { last: pos.clone(), acc: 0, seed: Math.random() }));
      return;
    }
    const dx = pos.x - wk.last.x, dz = pos.z - wk.last.z, dy = pos.y - wk.last.y;
    const d = Math.hypot(dx, dz);
    wk.last.copy(pos);
    if (d > 1.5 || Math.abs(dy) > 1.0) return; // teleport / respawn
    const speed = d / Math.max(1e-3, this.lastDt);
    if (speed < 0.3) {
      wk.acc = Math.min(wk.acc, 0.5);
      return;
    }
    const stride = crouched ? 0.55 : speed > 4 ? 1.05 : 0.78;
    wk.acc += d;
    if (wk.acc < stride) return;
    wk.acc -= stride;
    const loud = (crouched ? 0.35 : speed > 4 ? 1.35 : 0.8) * (isPlayer ? 0.7 : 1);
    const surface = this.surfaceAt(pos);
    if (isPlayer) S.footstep(e, e.out({ wet: 0.1, life: 0.5 }), e.now, surface, loud);
    else {
      const { lp, gain } = this.propagation(this.tmp.copy(pos).setY(pos.y + 0.1));
      S.footstep(e, e.out({ pos, ref: 1.6, lp, gain, wet: 0.2, life: 0.6 }), e.now, surface, loud);
    }
  }
  private lastDt = 1 / 60;

  /**
   * Surface under a position. Level can tag meshes with
   * `userData.surface = 'metal' | 'wood' | 'tile' | 'concrete'`; otherwise we
   * guess from mesh/material names.
   */
  private surfaceAt(pos: Vector3): S.Surface {
    try {
      // Walkable geometry (floors, stair ramps, plank, fire-escape grating) — most of it is
      // NOT a LOS blocker, so raycast the level's navMeshSource instead of raycastBlockers.
      const nav = this.game.world.level?.navMeshSource;
      let o: Object3D | null = null;
      if (nav?.length) {
        this.ray.set(this.tmp.set(pos.x, pos.y + 0.3, pos.z), DOWN);
        this.ray.far = 0.9;
        const hits = this.ray.intersectObjects(nav, false);
        o = hits[0]?.object ?? null;
      }
      if (!o) {
        const hit = this.game.world.raycastBlockers?.(new Vector3(pos.x, pos.y + 0.3, pos.z), new Vector3(pos.x, pos.y - 0.6, pos.z));
        o = hit?.object ?? null;
      }
      while (o) {
        const s = o.userData?.surface;
        if (s === 'metal' || s === 'wood' || s === 'tile' || s === 'concrete') return s;
        const name = `${o.name} ${(o as unknown as { material?: { name?: string } }).material?.name ?? ''}`.toLowerCase();
        if (/metal|iron|steel|grate|grating|sheet|鐵/.test(name)) return 'metal';
        if (/wood|plank|timber|木/.test(name)) return 'wood';
        if (/tile|磁磚/.test(name)) return 'tile';
        o = o.parent;
      }
    } catch {
      /* ignore */
    }
    return 'concrete';
  }

  dispose(): void {
    this.offs.forEach((o) => o());
    this.offs = [];
    this.e?.ctx.close().catch(() => {});
    this.e = null;
  }
}
