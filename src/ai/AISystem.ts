/**
 * AI system (owner: Gameplay agent): enemy spawning, perception (vision cone, detection
 * meter, hearing), state machine orchestration, squad knowledge, combat shooting,
 * flashbangs, doors, alarm and the executioner's countdown.
 *
 * Public API (UI / mission):
 *   getAwareness(): { id, pos, value, state }[]   // pos = head (world), value 0..1
 *   alarm / playerDetected                         // flags for stats
 *   getEnemy(id)                                   // { killedBy, headshot, ... }
 *   executionSecondsLeft                           // -1 when no countdown
 *
 * Events emitted: enemyStateChanged, alarmRaised, executionTimer (20..0, -1 = cancelled),
 * shot, hit, noise (gunshot / voice), toast.
 */
import { Frustum, Matrix4, PointLight, Sphere, SpotLight, Vector3 } from 'three';
import type { Game } from '../core/Game';
import type { Door, EnemyState, GameEvents, System } from '../types';
import { Enemy, TUNING, yawTo } from './Enemy';
import { Nav } from './Nav';
import { loadOperatorTemplate, type OperatorTemplate } from './Operator';

export interface AwarenessInfo {
  id: string;
  pos: Vector3;
  value: number;
  state: EnemyState;
}

const PERCEPTION_HZ = 20;
const EXECUTION_SECONDS = 20;
/**
 * The execution countdown is OFF: raising the alarm only brings the crew down on you, with no
 * clock. (The hostage can still be killed by stray gunfire.) Set to true to bring it back.
 */
const EXECUTION_TIMER_ENABLED = false;
const FLASH_RADIUS = 10;
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _proj = new Matrix4();
const _sph = new Sphere();
/** Enemies farther than this AND off-screen skip skeleton animation + IK. */
const ANIM_RANGE = 40;

export class AISystem implements System {
  game!: Game;
  nav!: Nav;
  readonly enemies: Enemy[] = [];
  alarm = false;
  playerDetected = false;
  executionSecondsLeft = -1;
  private execT = -1;
  private execEnd = 0;
  private execLastSec = -1;
  private executed = false;
  private squadPos = new Vector3();
  private squadT = -999;
  private selfNoise = false;
  private percAcc = 0;
  private nearMiss: { e: Enemy; from: Vector3 }[] = [];
  /** Silenced-shot noises held back until the bullet's 'hit' is known (see onNoise). */
  private pendingQuiet: GameEvents['noise'][] = [];
  private lastShotSuppressed = false;
  /** Set when a silenced shot killed its target outright this frame: that shot stays silent. */
  private quietKill = false;
  private percIndex = 0;
  private offs: (() => void)[] = [];
  /** glTF operator figure template; null = primitive fallback figures. */
  operator: OperatorTemplate | null = null;
  private frustum = new Frustum();
  /** Optional debug log of emitted AI events (tests). */
  debugLog: string[] | null = null;

  async init(game: Game): Promise<void> {
    this.game = game;
    this.operator = await loadOperatorTemplate(game);
    this.nav = new Nav(game);
    this.spawnAll();
    const ev = game.events;
    this.offs.push(
      ev.on('noise', (e) => this.onNoise(e)),
      ev.on('hit', (e) => this.onHit(e)),
      ev.on('shot', (e) => this.onShot(e)),
      ev.on('gearUsed', (e) => this.onGear(e)),
      ev.on('doorOpened', (e) => this.onDoor(e)),
      ev.on('alarmRaised', () => this.startExecution()),
      ev.on('hostageFreed', () => this.cancelExecution('freed')),
      ev.on('restartRequested', () => this.reset()),
    );
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------
  private spawnAll() {
    this.nav.build();
    const level = this.game.world.level;
    if (!level) return;
    level.enemySpawns.forEach((s, i) => {
      const e = new Enemy(this, s, i);
      this.enemies.push(e);
      this.game.world.enemies.set(e.id, e.handle);
    });
    console.info(`[ai] spawned ${this.enemies.length} enemies, nav=${this.nav.source} (${this.nav.nodes.length} nodes)`);
  }

  reset(): void {
    this.nearMiss = [];
    this.pendingQuiet = [];
    this.quietKill = false;
    for (const e of this.enemies) {
      this.game.world.enemies.delete(e.id);
      e.dispose();
    }
    this.enemies.length = 0;
    this.alarm = false;
    this.playerDetected = false;
    this.execT = -1;
    this.execLastSec = -1;
    this.executionSecondsLeft = -1;
    this.executed = false;
    this.squadT = -999;
    this.spawnAll();
  }

  fixedUpdate(dt: number): void {
    this.flushNearMisses();
    // Perception at ~20 Hz, staggered across enemies.
    this.percAcc += dt;
    const step = 1 / PERCEPTION_HZ;
    if (this.percAcc >= step / Math.max(1, this.enemies.length)) {
      const n = this.enemies.length;
      const per = Math.max(1, Math.ceil((n * this.percAcc) / step));
      for (let k = 0; k < per && n; k++) {
        const e = this.enemies[this.percIndex % n];
        this.percIndex++;
        this.perceive(e, step);
      }
      this.percAcc = 0;
    }
    for (const e of this.enemies) e.think(dt);
  }

  update(dt: number): void {
    this.flushNearMisses();
    const s = this.game.state;
    const animDt = s === 'playing' || s === 'won' || s === 'lost' ? dt : 0;
    const cam = this.game.camera;
    cam.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(_proj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    for (const e of this.enemies) e.syncVisual(animDt);
    if (s === 'playing') this.tickExecution(dt);
  }

  nearCamera(feet: Vector3, range: number): boolean {
    const cam = this.game.camera.position;
    const dx = cam.x - feet.x, dy = cam.y - feet.y, dz = cam.z - feet.z;
    return dx * dx + dy * dy + dz * dz < range * range;
  }

  /** Animate this enemy's skeleton? Within ANIM_RANGE of the camera, or inside the view frustum. */
  shouldAnimate(feet: Vector3): boolean {
    const cam = this.game.camera.position;
    const dx = cam.x - feet.x, dy = cam.y - feet.y, dz = cam.z - feet.z;
    if (dx * dx + dy * dy + dz * dz < ANIM_RANGE * ANIM_RANGE) return true;
    _sph.center.set(feet.x, feet.y + 0.9, feet.z);
    _sph.radius = 1.4;
    return this.frustum.intersectsSphere(_sph);
  }

  dispose(): void {
    this.offs.forEach((o) => o());
    this.offs = [];
    for (const e of this.enemies) e.dispose();
    this.enemies.length = 0;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------
  getAwareness(): AwarenessInfo[] {
    return this.enemies
      .filter((e) => e.alive)
      .map((e) => ({ id: e.id, pos: e.getHeadPos(new Vector3()), value: e.displayAwareness(), state: e.state }));
  }

  getEnemy(id: string): Enemy | undefined {
    return this.enemies.find((e) => e.id === id);
  }

  aliveCount(): number {
    return this.enemies.filter((e) => e.active).length;
  }

  hostageCaptive(): boolean {
    const h = this.game.world.hostage;
    return !h || h.state === 'captive';
  }

  // -------------------------------------------------------------------------
  // Perception
  // -------------------------------------------------------------------------
  private lightAt(pos: Vector3): number {
    const p = this.game.world.player;
    if (p && typeof p.visibility === 'number') return Math.max(0, Math.min(1, p.visibility));
    let l = 0.22;
    for (const light of this.game.world.level?.lights ?? []) {
      if (!(light instanceof PointLight || light instanceof SpotLight) || !light.visible) continue;
      light.getWorldPosition(_c);
      const d = _c.distanceTo(pos);
      const range = light.distance > 0 ? light.distance : 15;
      if (d > range) continue;
      const f = 1 - d / range;
      l += f * f * Math.min(1, light.intensity / 20);
    }
    return Math.min(1, l);
  }

  /** Vision check. Returns null or { dist, peripheral }. */
  canSee(e: Enemy): { dist: number; range: number; peripheral: boolean; light: number } | null {
    const p = this.game.world.player;
    if (!p || !p.alive || !e.active || e.state === 'sleeping') return null;
    const eye = e.eye(_a);
    const pe = p.getEyePos(_b);
    const to = _c.subVectors(pe, eye);
    const dist = to.length();
    const light = this.lightAt(p.pos);
    const base = e.role === 'lookout' ? TUNING.lookoutRange : TUNING.visionRange;
    let range = base * (TUNING.darkRangeFactor + (1 - TUNING.darkRangeFactor) * light);
    if (p.crouched) range *= TUNING.crouchFactor;
    if (e.hostile) range *= 1.3;
    if (dist > range) return null;
    const fwdYaw = e.yaw;
    const toYaw = yawTo(to.x, to.z);
    let dYaw = Math.abs(toYaw - fwdYaw) % (Math.PI * 2);
    if (dYaw > Math.PI) dYaw = Math.PI * 2 - dYaw;
    const half = ((e.hostile ? 150 : TUNING.fovDeg) * Math.PI) / 360;
    const vert = Math.abs(Math.atan2(to.y, Math.hypot(to.x, to.z)));
    const inCone = dYaw <= half && vert < 1.2;
    const peripheral = !inCone && dist < (e.hostile ? 4 : 1.8);
    if (!inCone && !peripheral) return null;
    // LOS to eye or chest
    if (!this.game.world.raycastLOS(eye, pe)) {
      pe.y -= p.crouched ? 0.3 : 0.5;
      if (!this.game.world.raycastLOS(eye, pe)) return null;
    }
    return { dist, range, peripheral, light };
  }

  private perceive(e: Enemy, dt: number) {
    if (!e.active) {
      e.seesPlayer = false;
      return;
    }
    const now = this.game.time;
    const p = this.game.world.player;
    const v = this.canSee(e);
    e.seesPlayer = !!v;
    if (v && p) {
      e.lastSeenT = now;
      e.lastKnown.copy(p.pos);
      e.hasLastKnown = true;
      const close = 1 - v.dist / v.range;
      let rate = (0.45 + 2.6 * close * close) * (0.55 + 0.45 * v.light) * (1 + 0.6 * (p.noiseLevel ?? 0.3));
      if (v.peripheral) rate *= 0.6;
      if (e.hostile || e.everAlerted || this.alarm) rate *= 2.5;
      e.awareness = Math.min(1, e.awareness + rate * dt);
      if (e.state === 'combat') {
        this.reportPlayer(p.pos);
        this.playerDetected = true;
      } else if (e.hostile && e.awareness >= 0.5) {
        this.reportPlayer(p.pos);
        e.enterCombat();
      } else if (e.awareness >= 1) {
        this.reportPlayer(p.pos);
        e.alert(p.pos);
        e.enterCombat();
      } else if (e.awareness >= TUNING.suspiciousAt && (e.calm || e.state === 'investigating')) {
        e.notice(p.pos, 0);
      } else if (e.state === 'suspicious' || e.state === 'investigating') {
        e.stimulus = p.pos.clone();
      }
    }
    // Bodies of fallen comrades.
    if (!e.hostile) {
      for (const o of this.enemies) {
        if (o === e || o.alive || e.seenBodies.has(o.id)) continue;
        const eye = e.eye(_a);
        _b.copy(o.pos).setY(o.pos.y + 0.3);
        const d = eye.distanceTo(_b);
        if (d > 14) continue;
        const to = _c.subVectors(_b, eye);
        let dYaw = Math.abs(yawTo(to.x, to.z) - e.yaw) % (Math.PI * 2);
        if (dYaw > Math.PI) dYaw = Math.PI * 2 - dYaw;
        if (dYaw > (TUNING.fovDeg * Math.PI) / 360 && d > 3) continue;
        if (!this.game.world.raycastLOS(eye, _b)) continue;
        e.seenBodies.add(o.id);
        e.alert(o.pos);
        break;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Squad knowledge
  // -------------------------------------------------------------------------
  reportPlayer(pos: Vector3) {
    this.squadPos.copy(pos);
    this.squadT = this.game.time;
  }

  /** Freshest known player position for this enemy (own or squad), or null. */
  squadLastKnown(e: Enemy): Vector3 | null {
    const now = this.game.time;
    const own = e.hasLastKnown ? e.lastSeenT : -999;
    if (this.squadT > own && now - this.squadT < 30) return this.squadPos;
    return e.hasLastKnown ? e.lastKnown : null;
  }

  // -------------------------------------------------------------------------
  // Events in
  // -------------------------------------------------------------------------
  private onNoise(ev: GameEvents['noise']) {
    // A silenced shot's noise arrives BEFORE its 'hit'. Hold it until we know whether the shot
    // killed outright: a one-shot silent kill makes no noise at all, anything else is heard.
    if (ev.source === 'player' && ev.kind === 'suppressed') {
      this.pendingQuiet.push({ ...ev, pos: ev.pos.clone() });
      return;
    }
    this.handleNoise(ev);
  }

  private handleNoise({ pos, radius, source, kind }: GameEvents['noise']) {
    if (this.selfNoise || this.game.state !== 'playing') return;
    const src = this.getEnemy(source);
    if (src && kind !== 'voice' && kind !== 'gunshot') return; // enemies' own small noises
    const loud = kind === 'gunshot' || kind === 'breach' || kind === 'flashbang' || (kind !== 'voice' && radius >= 15);
    // NB: local vectors — reacting (alert → callout) re-enters onNoise synchronously.
    const at = new Vector3(pos.x, pos.y + 0.3, pos.z);
    const head = new Vector3();
    for (const e of [...this.enemies]) {
      if (e === src || !e.active) continue;
      e.eye(head);
      const d = head.distanceTo(pos);
      if (d > radius) continue;
      const sameFloor = Math.abs(head.y - pos.y) < 2.3;
      const los = this.game.world.raycastLOS(at, head);
      const eff = los ? radius : sameFloor ? radius * 0.52 : radius * 0.32;
      if (d > eff) continue;
      if (e.state === 'sleeping' && radius < 4) continue; // heavy sleeper
      if (kind === 'voice') {
        if (!e.hostile) e.alert(this.squadLastKnown(e) ?? pos, true);
        continue;
      }
      if (src) {
        // A comrade is shooting: join the fight.
        if (!e.hostile) e.alert(this.squadLastKnown(e) ?? pos, false);
        continue;
      }
      if (loud) {
        if (e.state === 'combat') continue;
        e.alert(pos);
      } else if (e.hostile) {
        if (e.state === 'searching') {
          e.lastKnown.copy(pos);
          e.hasLastKnown = true;
          e.lastSeenT = this.game.time - 0.5;
        }
      } else {
        e.notice(pos, 0.25 + 0.5 * (1 - d / eff));
      }
    }
  }

  private shooterPos(shooter: string | undefined): Vector3 | null {
    if (!shooter) return null;
    if (shooter === 'player') return this.game.world.player?.pos.clone() ?? null;
    return this.getEnemy(shooter)?.pos.clone() ?? null;
  }

  private onHit({ target, damage, shooter }: GameEvents['hit']) {
    if (target.kind !== 'enemy') return;
    const e = this.getEnemy(target.id);
    if (!e || !e.alive) return;
    const killed = e.damage(damage, target.part, this.shooterPos(shooter), shooter);
    if (killed && shooter === 'player' && this.lastShotSuppressed) this.quietKill = true;
  }

  /** Bullets snapping past an enemy's head alert it. */
  private onShot({ from, dir, shooter, suppressed }: GameEvents['shot']) {
    if (shooter !== 'player') return;
    this.lastShotSuppressed = !!suppressed;
    const tmp = new Vector3();
    for (const e of [...this.enemies]) {
      if (!e.active || e.state === 'combat') continue;
      const head = e.eye(new Vector3());
      const t = tmp.subVectors(head, from).dot(dir);
      if (t < 0 || t > 60) continue;
      const closest = from.clone().addScaledVector(dir, t);
      if (closest.distanceTo(head) > 1.6) continue;
      if (!this.game.world.raycastLOS(from, head)) continue;
      // Deferred: 'hit' for this same bullet arrives right after 'shot'. Alerting now would
      // make a one-shot silent kill raise the alarm (and start the execution timer).
      this.nearMiss.push({ e, from: from.clone() });
    }
  }

  private flushNearMisses() {
    if (!this.nearMiss.length && !this.pendingQuiet.length && !this.quietKill) return;
    const quiet = this.pendingQuiet;
    this.pendingQuiet = [];
    if (this.quietKill) {
      // One-shot silenced kill: no noise, no near-miss alerts. Only finding the body can give it away.
      this.quietKill = false;
      this.nearMiss = [];
      return;
    }
    for (const n of quiet) this.handleNoise(n);
    const list = this.nearMiss;
    this.nearMiss = [];
    for (const { e, from } of list) if (e.alive && e.active && e.state !== 'combat') e.alert(from);
  }

  private onGear({ type, pos }: GameEvents['gearUsed']) {
    if (type === 'breachCharge' && pos) {
      const src = pos.clone().setY(pos.y + 0.15);
      for (const e of this.enemies) {
        if (!e.alive) continue;
        const head = e.eye(new Vector3());
        const d = head.distanceTo(src);
        if (d <= 7.0 && this.game.world.raycastLOS(src, head)) e.stun(3.5);
      }
      return;
    }
    if (type !== 'flashbang') return;
    const p = this.game.world.player;
    const at = pos?.clone() ?? (p ? p.getEyePos(new Vector3()).add(p.getLookDir?.(new Vector3()).multiplyScalar(4) ?? new Vector3()) : null);
    if (!at) return;
    const src = at.clone().setY(at.y + 0.15);
    // Stun everyone first, then alert the rest (alerting re-enters other handlers).
    const others: Enemy[] = [];
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const head = e.eye(new Vector3());
      const d = head.distanceTo(src);
      if (d <= FLASH_RADIUS && this.game.world.raycastLOS(src, head)) e.stun(TUNING.stunSeconds);
      else if (d <= 25) others.push(e);
    }
    for (const e of others) if (e.active && !e.hostile) e.alert(at);
  }

  private onDoor({ id, method }: GameEvents['doorOpened']) {
    if (this.selfNoise || this.game.state !== 'playing') return;
    if (method !== 'breach' && method !== 'kick') return;
    const door = this.game.world.level?.doors.find((d) => d.id === id);
    if (!door) return;
    this.onNoise({ pos: door.pos.clone(), radius: method === 'breach' ? 30 : 15, source: id, kind: 'breach' });
  }

  // -------------------------------------------------------------------------
  // Hooks used by Enemy
  // -------------------------------------------------------------------------
  onStateChanged(e: Enemy, state: EnemyState, prev: EnemyState) {
    this.log(`enemyStateChanged ${e.id} ${prev}→${state}`);
    this.game.events.emit('enemyStateChanged', { id: e.id, state, prev });
    if ((state === 'alerted' || state === 'combat') && !this.alarm && this.hostageCaptive()) {
      this.alarm = true;
      this.log(`alarmRaised by ${e.id}`);
      this.game.events.emit('alarmRaised', { by: e.id });
    }
    if (state === 'combat' && e.seesPlayer) this.playerDetected = true;
    if (e.role === 'executioner' && (state === 'dead' || state === 'stunned' || state === 'surrendered' || state === 'restrained')) {
      this.cancelExecution(state);
    }
  }

  emitVoice(e: Enemy) {
    const head = e.getHeadPos(new Vector3());
    this.log(`voice ${e.id}`);
    this.game.events.emit('noise', { pos: head, radius: TUNING.calloutRadius, source: e.id, kind: 'voice' });
  }

  openDoor(e: Enemy, door: Door) {
    this.selfNoise = true;
    try {
      if (door.open('open')) this.log(`door ${door.id} opened by ${e.id}`);
    } finally {
      this.selfNoise = false;
    }
  }

  /** Chest point of a freed hostage this enemy is willing and able to shoot, else null. */
  hostageTarget(e: Enemy): Vector3 | null {
    const h = this.game.world.hostage;
    if (!h || (h.state !== 'freed' && h.state !== 'following')) return null;
    if (this.game.time - e.lastSeenT < 1.5) return null;
    // Only some of the crew are ruthless enough.
    if (e.id.charCodeAt(e.id.length - 1) % 2 === 0 && e.role !== 'executioner') return null;
    const eye = e.eye(_a);
    const chest = new Vector3(h.pos.x, h.pos.y + 1.1, h.pos.z);
    if (eye.distanceTo(chest) > 15) return null;
    const to = _b.subVectors(chest, eye);
    let dYaw = Math.abs(yawTo(to.x, to.z) - e.yaw) % (Math.PI * 2);
    if (dYaw > Math.PI) dYaw = Math.PI * 2 - dYaw;
    if (dYaw > 1.3) return null;
    if (!this.game.world.raycastLOS(eye, chest)) return null;
    return chest;
  }

  /** A nav node with sight on `lk`, preferring partial cover, flanking angles, or hard cover when wounded. */
  pickCover(e: Enemy, lk: Vector3): Vector3 | null {
    const w = this.game.world;
    const target = _c.set(lk.x, lk.y + 1.4, lk.z);
    const wounded = e.hp < 50;
    let best: Vector3 | null = null;
    let bestScore = -Infinity;
    let checks = 0;
    const allies = this.enemies.filter((o) => o !== e && o.alive);
    const nodes = this.nav.nodes
      .filter((n) => Math.abs(n.y - e.pos.y) < 1.0 && n.distanceTo(e.pos) < 14)
      .sort(() => Math.random() - 0.5);
    for (const n of nodes) {
      if (checks++ > 32) break;
      const dl = n.distanceTo(lk);
      if (dl < 3.5 || dl > 22) continue;
      _a.set(n.x, n.y + 1.55, n.z);
      const hasHighLos = w.raycastLOS(_a, target);
      if (!wounded && !hasHighLos) continue;
      let score = -0.22 * n.distanceTo(e.pos) + Math.random() * 1.2;
      // Sweet spot engagement range (6–13 m)
      score -= Math.abs(dl - 9) * 0.18;
      // Partial cover bonus (can shoot over, waist protected)
      _a.y = n.y + 0.9;
      _b.set(lk.x, lk.y + 1.0, lk.z);
      const hasLowLos = w.raycastLOS(_a, _b);
      if (hasHighLos && !hasLowLos) score += 3.5;
      // Wounded enemies prefer breaking LOS behind hard cover
      if (wounded && !hasHighLos) score += 4.0;
      // Flanking & spread-out bonus relative to squadmates
      for (const ally of allies) {
        if (ally.pos.distanceTo(n) < 2.0) score -= 3.5;
        else if (ally.hostile && Math.abs(ally.pos.y - n.y) < 1.5) {
          const ax = ally.pos.x - lk.x, az = ally.pos.z - lk.z;
          const nx = n.x - lk.x, nz = n.z - lk.z;
          const al = Math.hypot(ax, az) || 1, nl = Math.hypot(nx, nz) || 1;
          const dot = (ax * nx + az * nz) / (al * nl);
          // Reward perpendicular/flanking angles (dot near 0 or negative)
          if (dot < 0.35) score += 1.6;
        }
      }
      if (score > bestScore) (bestScore = score), (best = n);
    }
    if (best) return best.clone();
    // Strafe sideways.
    const dir = _a.subVectors(lk, e.pos).setY(0).normalize();
    const side = new Vector3(-dir.z, 0, dir.x).multiplyScalar(Math.random() < 0.5 ? -2.5 : 2.5);
    const cand = e.pos.clone().add(side);
    return this.nav.clear(e.pos, cand) ? cand : null;
  }

  /** True when another live enemy stands close to the line of fire e → target. */
  friendInLine(e: Enemy, target: Vector3): boolean {
    const from = e.eye(_a);
    const dir = _b.subVectors(target, from);
    const len = dir.length();
    dir.divideScalar(len);
    for (const o of this.enemies) {
      if (o === e || !o.alive) continue;
      _c.copy(o.pos).setY(o.pos.y + 1.2);
      const t = _c.clone().sub(from).dot(dir);
      if (t < 0.3 || t > len) continue;
      const closest = from.clone().addScaledVector(dir, t);
      if (closest.distanceTo(_c) < 0.65) return true;
    }
    return false;
  }

  /** Fire one round from `e` toward `target` with `spreadDeg` cone. */
  fireShot(e: Enemy, target: Vector3, spreadDeg: number, damage = TUNING.damage) {
    const game = this.game;
    const origin = e.eye(new Vector3());
    const chest = new Vector3(e.pos.x, e.pos.y + 1.25, e.pos.z);
    // Never allow shooting from a head/muzzle position that has clipped past a wall.
    if (!game.world.raycastLOS(chest, origin)) return;
    const dir = new Vector3().subVectors(target, origin).normalize();
    // random direction in cone
    const s = Math.tan((spreadDeg * Math.PI) / 180) * Math.sqrt(Math.random());
    const ang = Math.random() * Math.PI * 2;
    const u = new Vector3().crossVectors(dir, Math.abs(dir.y) < 0.95 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)).normalize();
    const v = new Vector3().crossVectors(dir, u);
    dir.addScaledVector(u, Math.cos(ang) * s).addScaledVector(v, Math.sin(ang) * s).normalize();
    const muzzle = e.muzzleWorld(new Vector3());
    this.log(`shot ${e.id}`);
    game.events.emit('shot', { from: muzzle, dir: dir.clone(), shooter: e.id, weapon: 'rifle' });
    game.events.emit('noise', { pos: origin.clone(), radius: TUNING.gunshotRadius, source: e.id, kind: 'gunshot' });
    const hit = game.physics.raycast(origin, dir, 90, {
      filter: (tag, c) => !(tag && tag.kind === 'enemy' && tag.id === e.id) && !e.owns(c),
    });
    const endPt = hit ? hit.point : origin.clone().addScaledVector(dir, 90);
    const wallHit = game.world.raycastBlockers(origin, endPt);
    if (wallHit && (!hit || wallHit.distance < hit.distance - 0.02)) {
      e.showTracer(wallHit.point);
      this.log(`hit ${e.id}→world`);
      game.events.emit('hit', { target: { kind: 'world', object: wallHit.object }, damage: 0, point: wallHit.point.clone(), normal: dir.clone().negate(), shooter: e.id });
      return;
    }
    if (!hit) {
      e.showTracer(origin.clone().addScaledVector(dir, 60));
      return;
    }
    e.showTracer(hit.point);
    const tag = hit.tag;
    let target2: GameEvents['hit']['target'];
    if (tag?.kind === 'player') target2 = { kind: 'player' };
    else if (tag?.kind === 'hostage') target2 = { kind: 'hostage' };
    else if (tag?.kind === 'enemy') target2 = { kind: 'enemy', id: tag.id, part: tag.part };
    else target2 = { kind: 'world' };
    this.log(`hit ${e.id}→${target2.kind}`);
    game.events.emit('hit', { target: target2, damage, point: hit.point.clone(), normal: hit.normal.clone(), shooter: e.id });
  }

  // -------------------------------------------------------------------------
  // Executioner
  // -------------------------------------------------------------------------
  private executioner(): Enemy | undefined {
    return this.enemies.find((e) => e.role === 'executioner' && e.active);
  }

  private startExecution() {
    if (!EXECUTION_TIMER_ENABLED) return;
    if (this.execT >= 0 || this.executed) return;
    const ex = this.executioner();
    if (!ex || !this.hostageCaptive()) return;
    this.execT = EXECUTION_SECONDS;
    this.execEnd = this.game.time + EXECUTION_SECONDS;
    this.execLastSec = EXECUTION_SECONDS;
    this.executionSecondsLeft = EXECUTION_SECONDS;
    this.log(`executionTimer ${EXECUTION_SECONDS}`);
    this.game.events.emit('executionTimer', { secondsLeft: EXECUTION_SECONDS });
    this.game.events.emit('toast', { text: '行刑倒數開始！ Execution countdown started!', seconds: 3 });
    if (ex.state !== 'combat') ex.alert(null, true);
  }

  private cancelExecution(why: string) {
    if (this.execT < 0) return;
    this.execT = -1;
    this.executionSecondsLeft = -1;
    this.log(`executionTimer cancelled (${why})`);
    this.game.events.emit('executionTimer', { secondsLeft: -1 });
    this.game.events.emit('toast', { text: '行刑中止 Execution stopped', seconds: 3 });
  }

  private tickExecution(dt: number) {
    if (this.execT < 0) return;
    const ex = this.executioner();
    if (!ex || !this.hostageCaptive()) {
      this.cancelExecution('executioner down');
      return;
    }
    // Driven by play time (not fixed steps) so it stays a true 20 s even when the sim lags.
    this.execT = this.execEnd - this.game.time;
    const sec = Math.max(0, Math.ceil(this.execT));
    if (sec !== this.execLastSec) {
      this.execLastSec = sec;
      this.executionSecondsLeft = sec;
      this.log(`executionTimer ${sec}`);
      this.game.events.emit('executionTimer', { secondsLeft: sec });
    }
    if (this.execT <= 0) {
      this.execT = -1;
      this.executed = true;
      this.executionSecondsLeft = -1;
      this.executeHostage(ex);
    }
  }

  private executeHostage(ex: Enemy) {
    const h = this.game.world.hostage;
    ex.faceHostage();
    const head = h ? new Vector3(h.pos.x, h.pos.y + 1.15, h.pos.z) : ex.eye(new Vector3());
    const from = ex.muzzleWorld(new Vector3());
    const dir = head.clone().sub(from).normalize();
    this.log(`execution by ${ex.id}`);
    this.game.events.emit('shot', { from, dir, shooter: ex.id, weapon: 'rifle' });
    this.game.events.emit('noise', { pos: from.clone(), radius: TUNING.gunshotRadius, source: ex.id, kind: 'gunshot' });
    ex.showTracer(head);
    this.game.events.emit('hit', { target: { kind: 'hostage' }, damage: 999, point: head.clone(), shooter: ex.id });
  }

  private log(s: string) {
    if (this.debugLog) this.debugLog.push(`${this.game.time.toFixed(2)} ${s}`);
  }
}
