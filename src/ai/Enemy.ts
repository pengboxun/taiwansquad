/**
 * One enemy: physics capsule + tagged hitboxes, procedural figure, animation and brain
 * (owner: Gameplay agent). Orchestrated by AISystem.
 */
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Quaternion, Vector3, AdditiveBlending } from 'three';
import type { Collider, PhysicsCharacter } from '../core/Physics';
import type { Door, EnemyHandle, EnemyRole, EnemySpawn, EnemyState } from '../types';
import { Humanoid, makeRifle, type HumanoidLook, type RifleModel } from './Humanoid';
import { OperatorFigure, type RiflePose as OpRiflePose } from './Operator';
import type { AISystem } from './AISystem';

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------
export const TUNING = {
  fovDeg: 100,
  visionRange: 25,
  lookoutRange: 40,
  darkRangeFactor: 0.3, // range multiplier in total darkness
  crouchFactor: 0.72,
  suspiciousAt: 0.3,
  walk: 1.35,
  investigate: 1.65,
  search: 1.9,
  run: 3.4,
  reposition: 2.7,
  turnRate: 5, // rad/s
  reactionMin: 0.4,
  reactionMax: 0.8,
  spreadStartDeg: 10,
  spreadEndDeg: 1.6,
  spreadSettle: 3.5, // seconds of continuous aim to reach spreadEnd
  damage: 20,
  burstMin: 2,
  burstMax: 4,
  rpmInterval: 0.1,
  burstPauseMin: 0.7,
  burstPauseMax: 1.4,
  stunSeconds: 5,
  searchSeconds: 25,
  calloutRadius: 15,
  gunshotRadius: 45,
};

const CAPSULE_H = 1.0; // movement capsule: feet → 1.0 m (legs/hips). Upper body = separate hitboxes.
const CAPSULE_R = 0.24;
const BODY_CENTER = CAPSULE_H / 2;

const LOOKS: HumanoidLook[] = [
  { skin: '#a77d5f', top: '#1d2127', bottom: '#1f2228', shoes: '#141414', balaclava: '#121212', vest: '#2b2e24', gloves: '#161616' },
  { skin: '#b48a6a', top: '#2a2b2e', bottom: '#2a3040', shoes: '#191715', balaclava: '#1a1a1c', gloves: '#1b1b1b', hood: true, build: 1.04 },
  { skin: '#9c7457', top: '#2e3227', bottom: '#202020', shoes: '#1a1714', balaclava: '#0f0f10', vest: '#151618', build: 1.06 },
  { skin: '#b08466', top: '#18191c', bottom: '#2c2a26', shoes: '#121212', balaclava: '#24252a', gloves: '#121212', build: 0.97 },
  { skin: '#a37a5c', top: '#3a2f2a', bottom: '#1e2026', shoes: '#151515', balaclava: '#161616', vest: '#2a2c26', hood: true },
  { skin: '#ae8566', top: '#23272e', bottom: '#33302b', shoes: '#181818', balaclava: '#1c1c1e', gloves: '#202020', build: 1.02 },
];

type RiflePose = 'low' | 'aim' | 'lap' | 'hang';
type HandMode = 'rifle' | 'face' | 'up' | 'slack';

const _v = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _q = new Quaternion();
const UP = new Vector3(0, 1, 0);

function rand(a: number, b: number) {
  return a + Math.random() * (b - a);
}
function angleWrap(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
/** yaw that makes -Z face along (dx,dz). */
export function yawTo(dx: number, dz: number) {
  return Math.atan2(-dx, -dz);
}
function damp(cur: number, target: number, rate: number, dt: number) {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

interface Hitbox {
  c: Collider;
  part: 'head' | 'body' | 'limb';
  kind: 'head' | 'torso' | 'upperL' | 'upperR' | 'foreL' | 'foreR';
}

export class Enemy {
  readonly id: string;
  readonly role: EnemyRole;
  readonly spawn: EnemySpawn;
  readonly handle: EnemyHandle;
  /** Primitive fallback figure (only when operator.glb failed to load). */
  readonly model: Humanoid | null;
  /** glTF operator figure (null = fallback). */
  readonly op: OperatorFigure | null;
  /** Visual root of whichever figure is in use. */
  readonly root: Group;
  readonly rifle: RifleModel;
  char: PhysicsCharacter | null;
  private hitboxes: Hitbox[] = [];
  private tracer: Mesh;

  state: EnemyState;
  hp = 100;
  awareness = 0;
  yaw: number;
  desiredYaw: number;
  private vy = 0;
  /** Measured horizontal speed (m/s) for the walk cycle. */
  private speed = 0;
  private lastPos = new Vector3();
  private moveSpeed = 0;

  // brain
  stateT = 0; // seconds in current state
  stimulus: Vector3 | null = null;
  lastKnown = new Vector3();
  hasLastKnown = false;
  lastSeenT = -999;
  seesPlayer = false;
  private sawPlayerPrevTick = false;
  private reaction = 0;
  private aimTime = 0;
  private burstLeft = 0;
  private nextShotT = 0;
  private magAmmo = 24;
  private reloadT = 0;
  private coverPos: Vector3 | null = null;
  private coverT = 0;
  stunT = 0;
  private lookT = 0;
  private lookBase = 0;
  private routeIdx = 0;
  private routeDir = 1;
  private waitT = 0;
  private path: Vector3[] = [];
  private pathGoal = new Vector3(Infinity, 0, 0);
  private pathT = 0;
  private progressT = 0;
  private progressPos = new Vector3();
  private doorCheckT = 0;
  private searchGoal: Vector3 | null = null;
  calloutT = -99;
  everAlerted = false;
  aimAtHostage = false;
  seenBodies = new Set<string>();

  // death / stats
  killedBy: string | null = null;
  headshot = false;
  private deathT = -1;
  private fallAxis = new Vector3(1, 0, 0);
  private droppedRifle: Group | null = null;
  private rifleVel = new Vector3();
  private rifleSpin = new Vector3();

  // animation state
  private phase = 0;
  private crouch = 0;
  private crouchTarget = 0;
  private sit = 0;
  private riflePose: RiflePose = 'low';
  private handMode: HandMode = 'rifle';
  private rp = new Vector3(0.1, 0.2, -0.24); // rifle position (spine space)
  private rr = new Vector3(-0.55, 0.35, 0); // rifle euler
  private flinch = 0;
  private flashT = 0;
  private breath = Math.random() * 10;
  private headYawAnim = 0;
  private aimPt = new Vector3();
  private aimPtValid = false;
  private shadowsOn = true;
  private tmpL = new Vector3();
  private tmpR = new Vector3();

  constructor(private ai: AISystem, spawn: EnemySpawn, index: number) {
    const game = ai.game;
    this.id = spawn.id;
    this.role = spawn.role;
    this.spawn = spawn;
    this.yaw = this.desiredYaw = this.lookBase = spawn.yaw ?? 0;

    const tpl = ai.operator;
    if (tpl) {
      this.model = null;
      this.op = new OperatorFigure(tpl, index);
      this.root = this.op.root;
      this.rifle = { group: this.op.rifle as Group, gripR: tpl.gripPos.R.clone(), gripL: tpl.gripPos.L.clone(), muzzle: this.op.muzzle, flash: this.op.flash };
    } else {
      const look = LOOKS[index % LOOKS.length];
      this.model = new Humanoid(look);
      this.op = null;
      this.root = this.model.root;
      this.rifle = makeRifle();
      this.model.chestMount.add(this.rifle.group);
    }
    this.root.name = `enemy-${this.id}`;
    game.scene.add(this.root);

    const tracerMat = new MeshBasicMaterial({ color: '#ffd59a', transparent: true, opacity: 0.55, blending: AdditiveBlending, depthWrite: false });
    this.tracer = new Mesh(new BoxGeometry(0.012, 0.012, 1), tracerMat);
    this.tracer.visible = false;
    this.tracer.frustumCulled = false;
    game.scene.add(this.tracer);

    const feet = spawn.pos.clone();
    feet.y += 0.02;
    this.char = game.physics.createCharacter(feet, {
      radius: CAPSULE_R,
      height: CAPSULE_H,
      stepHeight: 0.32,
      tag: { kind: 'enemy', id: this.id, part: 'limb' },
    });
    this.createHitboxes();

    this.state = this.defaultState();
    if (this.state === 'sleeping') this.sit = 1;
    this.root.position.copy(this.char.position);
    this.lastPos.copy(this.char.position);
    this.routeIdx = this.closestRouteIndex();

    const self = this;
    this.handle = {
      id: this.id,
      role: this.role,
      get state() {
        return self.state;
      },
      set state(s: EnemyState) {
        self.setState(s);
      },
      pos: this.char.position.clone(),
      get hp() {
        return self.hp;
      },
      set hp(v: number) {
        self.hp = v;
      },
      get alive() {
        return self.state !== 'dead';
      },
      object: this.root,
      getHeadPos: (out = new Vector3()) => self.getHeadPos(out),
    };
    this.syncVisual(0);
  }

  // -------------------------------------------------------------------------
  // Physics
  // -------------------------------------------------------------------------
  private createHitboxes() {
    const { physics } = this.ai.game;
    const R = physics.R;
    const body = this.char!.body;
    const mk = (desc: ReturnType<typeof R.ColliderDesc.ball>, part: Hitbox['part'], kind: Hitbox['kind']) => {
      const c = physics.world.createCollider(desc, body);
      physics.tag(c, { kind: 'enemy', id: this.id, part });
      this.hitboxes.push({ c, part, kind });
    };
    mk(R.ColliderDesc.ball(0.118), 'head', 'head');
    mk(R.ColliderDesc.capsule(0.12, 0.175), 'body', 'torso');
    mk(R.ColliderDesc.capsule(0.1, 0.06), 'limb', 'upperL');
    mk(R.ColliderDesc.capsule(0.1, 0.06), 'limb', 'upperR');
    mk(R.ColliderDesc.capsule(0.1, 0.05), 'limb', 'foreL');
    mk(R.ColliderDesc.capsule(0.1, 0.05), 'limb', 'foreR');
  }

  /** Is this collider one of ours? */
  owns(c: Collider): boolean {
    return c === this.char?.collider || this.hitboxes.some((h) => h.c === c);
  }

  private updateHitboxes() {
    if (!this.char) return;
    if (this.op) return this.updateHitboxesOperator();
    const m = this.model!;
    const head = m.headLocal(_v);
    for (const h of this.hitboxes) {
      if (h.kind === 'head') {
        h.c.setTranslationWrtParent({ x: head.x, y: head.y - BODY_CENTER, z: head.z });
      } else if (h.kind === 'torso') {
        const c = m.chestLocal(_v);
        h.c.setTranslationWrtParent({ x: c.x, y: c.y - BODY_CENTER - 0.02, z: c.z });
      } else {
        const side = h.kind === 'upperL' || h.kind === 'foreL' ? -1 : 1;
        const elbow = _v2, hand = _v3;
        m.armLocal(side, elbow, hand);
        const a = _v.copy(side < 0 ? m.shoulderPosL : m.shoulderPosR);
        // shoulder in root-local
        m.spine.updateWorldMatrix(true, false);
        a.applyMatrix4(m.spine.matrixWorld);
        m.root.worldToLocal(a);
        const from = h.kind.startsWith('upper') ? a : elbow;
        const to = h.kind.startsWith('upper') ? elbow : hand;
        const mid = from.clone().add(to).multiplyScalar(0.5);
        const dir = to.clone().sub(from);
        if (dir.lengthSq() > 1e-6) _q.setFromUnitVectors(UP, dir.normalize());
        h.c.setTranslationWrtParent({ x: mid.x, y: mid.y - BODY_CENTER, z: mid.z });
        h.c.setRotationWrtParent({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
      }
    }
  }

  private removePhysics() {
    if (!this.char) return;
    const physics = this.ai.game.physics;
    for (const h of this.hitboxes) physics.removeCollider(h.c);
    this.hitboxes = [];
    physics.removeCollider(this.char.collider);
    this.char.dispose();
    this.char = null;
  }

  dispose() {
    this.removePhysics();
    this.root.removeFromParent();
    this.op?.dispose();
    this.tracer.removeFromParent();
    (this.tracer.material as MeshBasicMaterial).dispose();
    this.tracer.geometry.dispose();
    this.droppedRifle?.removeFromParent();
    if (!this.op) (this.rifle.flash.material as MeshBasicMaterial).dispose();
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------
  get pos(): Vector3 {
    return this.handle.pos;
  }
  get alive(): boolean {
    return this.state !== 'dead';
  }
  /** Able to perceive/act (not dead, stunned, surrendered). */
  get active(): boolean {
    return this.state !== 'dead' && this.state !== 'stunned' && this.state !== 'surrendered' && this.state !== 'restrained';
  }
  get calm(): boolean {
    return this.state === 'idle' || this.state === 'patrol' || this.state === 'sleeping';
  }
  get hostile(): boolean {
    return this.state === 'alerted' || this.state === 'combat' || this.state === 'searching';
  }
  getHeadPos(out = new Vector3()): Vector3 {
    return this.op ? this.op.getHeadWorld(out) : this.model!.getHeadWorld(out);
  }
  /** Eye/gun origin used for LOS and shooting. */
  eye(out = new Vector3()): Vector3 {
    this.getHeadPos(out);
    out.y += 0.02;
    return out;
  }
  forward(out = new Vector3()): Vector3 {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }
  defaultState(): EnemyState {
    if ((this.role === 'patrol' || this.role === 'lookout') && this.route().length > 1) return 'patrol';
    if (this.role === 'sleeper' && !this.everAlerted && !this.ai.alarm) return 'sleeping';
    return 'idle';
  }
  route(): Vector3[] {
    const r = this.spawn.route ? this.ai.game.world.level?.patrolRoutes[this.spawn.route] : undefined;
    return r ?? [];
  }
  private closestRouteIndex(): number {
    const r = this.route();
    let best = 0, bd = Infinity;
    r.forEach((p, i) => {
      const d = p.distanceToSquared(this.spawn.pos);
      if (d < bd) (bd = d), (best = i);
    });
    return best;
  }
  /** UI awareness 0..1 */
  displayAwareness(): number {
    switch (this.state) {
      case 'alerted':
      case 'combat':
      case 'stunned':
        return 1;
      case 'searching':
        return Math.max(0.75, this.awareness);
      case 'suspicious':
      case 'investigating':
        return Math.max(TUNING.suspiciousAt, this.awareness);
      case 'dead':
      case 'surrendered':
      case 'restrained':
        return 0;
      default:
        return this.awareness;
    }
  }

  // -------------------------------------------------------------------------
  // State machine
  // -------------------------------------------------------------------------
  setState(next: EnemyState) {
    const prev = this.state;
    if (prev === next || prev === 'dead') return;
    this.state = next;
    this.stateT = 0;
    this.path = [];
    this.pathGoal.set(Infinity, 0, 0);
    if (next === 'combat' || next === 'alerted') {
      this.everAlerted = true;
      this.coverPos = null;
      this.coverT = 0;
    }
    if (next === 'searching') this.searchGoal = null;
    if (next === 'investigating' || next === 'searching') this.lookT = 0;
    this.ai.onStateChanged(this, next, prev);
  }

  /** Something worth looking at (sight glimpse, noise). */
  notice(pos: Vector3, amount: number) {
    if (!this.active) return;
    this.awareness = Math.min(1, this.awareness + amount);
    this.stimulus = pos.clone();
    if (this.calm) {
      this.setState('suspicious');
      this.desiredYaw = yawTo(pos.x - this.pos.x, pos.z - this.pos.z);
    } else if (this.state === 'investigating') {
      this.path = [];
    }
    if (this.awareness >= 1 && !this.hostile) this.alert(pos);
  }

  /** Knows there is a threat around `pos`. */
  alert(pos: Vector3 | null, fromCallout = false) {
    if (!this.active) return;
    if (pos) {
      this.stimulus = pos.clone();
      if (!this.hasLastKnown || this.ai.game.time - this.lastSeenT > 1) {
        this.lastKnown.copy(pos);
        this.hasLastKnown = true;
      }
    }
    this.awareness = 1;
    if (this.state === 'combat') return;
    if (this.state !== 'alerted') this.setState('alerted');
    if (!fromCallout) this.callout();
  }

  callout() {
    const t = this.ai.game.time;
    if (t - this.calloutT < 5) return;
    this.calloutT = t;
    this.ai.emitVoice(this);
  }

  enterCombat() {
    if (!this.active) return;
    if (this.state !== 'combat') {
      const wasHostile = this.hostile;
      this.setState('combat');
      this.reaction = rand(TUNING.reactionMin, TUNING.reactionMax);
      this.aimTime = 0;
      if (!wasHostile) this.callout();
      else if (this.ai.game.time - this.calloutT > 8) this.callout();
    }
  }

  stun(seconds: number) {
    if (!this.alive || this.state === 'surrendered' || this.state === 'restrained') return;
    this.stunT = seconds;
    this.burstLeft = 0;
    this.setState('stunned');
  }

  surrender() {
    if (!this.alive) return;
    this.setState('surrendered');
    this.dropRifle(new Vector3(0, 0.5, 0));
  }

  /** Apply damage. Returns true if this killed us. */
  damage(amount: number, part: 'head' | 'body' | 'limb' | undefined, from: Vector3 | null, shooter?: string): boolean {
    if (!this.alive) return false;
    // The weapon already scales damage per part (see player Weapons); a head hit is always lethal.
    const dmg = part === 'head' ? Math.max(100, amount) : amount;
    this.hp = Math.max(0, this.hp - dmg);
    this.flinch = 1;
    if (this.hp > 0) this.op?.hit(part === 'head');
    if (this.hp <= 0) {
      this.killedBy = shooter ?? null;
      this.headshot = part === 'head';
      this.die(from);
      return true;
    }
    if (from && shooter === 'player') {
      this.lastKnown.copy(from);
      this.hasLastKnown = true;
      this.lastSeenT = this.ai.game.time - 0.5;
      this.ai.reportPlayer(from);
    }
    if (this.state === 'surrendered' || this.state === 'restrained') return false;
    if (this.state === 'stunned') return false;
    // Low hp + player close → may give up.
    const p = this.ai.game.world.player;
    if (this.hp < 35 && p && p.pos.distanceTo(this.pos) < 7 && Math.random() < 0.3) {
      this.surrender();
      return false;
    }
    if (this.state === 'sleeping') this.sit = 0.6;
    this.enterCombat();
    this.coverT = 0; // immediately seek cover or reposition when hit
    this.reaction = Math.max(this.reaction, 0.45);
    if (from) this.desiredYaw = yawTo(from.x - this.pos.x, from.z - this.pos.z);
    return false;
  }

  private die(from: Vector3 | null) {
    // fall away from the shooter (else backwards)
    const dir = from ? _v.subVectors(this.pos, from).setY(0) : this.forward(_v).negate();
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, 1);
    dir.normalize();
    dir.applyAxisAngle(UP, rand(-0.5, 0.5));
    // world dir → root-local
    dir.applyAxisAngle(UP, -this.yaw);
    this.fallAxis.crossVectors(UP, dir).normalize();
    this.deathT = 0;
    this.burstLeft = 0;
    // operator figure: the death clip topples backwards, so turn to face the shooter first
    if (this.op) this.op.die((from ? yawTo(from.x - this.pos.x, from.z - this.pos.z) : this.yaw) + rand(-0.35, 0.35));
    this.setState('dead');
    this.removePhysics();
    if (this.droppedRifle === null) this.dropRifle(dir.clone().applyAxisAngle(UP, this.yaw).multiplyScalar(1.2).setY(1));
  }

  private dropRifle(vel: Vector3) {
    if (this.droppedRifle) return;
    const g = this.rifle.group;
    g.updateWorldMatrix(true, false);
    const scene = this.ai.game.scene;
    scene.attach(g);
    this.droppedRifle = g;
    this.rifleVel.copy(vel);
    this.rifleSpin.set(rand(-3, 3), rand(-2, 2), rand(-3, 3));
    this.rifle.flash.visible = false;
  }

  // -------------------------------------------------------------------------
  // Brain (fixed step)
  // -------------------------------------------------------------------------
  think(dt: number) {
    if (!this.char) return;
    const game = this.ai.game;
    const now = game.time;
    this.stateT += dt;
    const player = game.world.player;
    const playerAlive = !!player && player.alive;
    this.moveSpeed = 0;
    let wantMove: Vector3 | null = null;
    let speed = 0;
    this.aimAtHostage = false;
    this.aimPtValid = false;

    // awareness decay when not seeing anything
    if (!this.seesPlayer) {
      const decay = this.calm ? 0.12 : this.state === 'suspicious' || this.state === 'investigating' ? 0.05 : 0;
      this.awareness = Math.max(0, this.awareness - decay * dt);
    }

    switch (this.state) {
      case 'sleeping':
        this.crouchTarget = 0;
        break;
      case 'idle': {
        // Return to post, then scan.
        const post = this.spawn.pos;
        if (_v.subVectors(post, this.pos).setY(0).length() > 0.6 && this.stateT > 0.5) {
          wantMove = post;
          speed = TUNING.walk;
        } else {
          this.lookT += dt;
          const amp = this.role === 'lookout' ? 1.2 : this.role === 'executioner' ? 0.35 : 0.85;
          const period = this.role === 'lookout' ? 14 : 11;
          this.desiredYaw = (this.spawn.yaw ?? 0) + Math.sin((this.lookT / period) * Math.PI * 2) * amp;
        }
        break;
      }
      case 'patrol': {
        const route = this.route();
        if (route.length < 2) {
          this.setState('idle');
          break;
        }
        if (this.waitT > 0) {
          this.waitT -= dt;
          this.lookT += dt;
          this.desiredYaw = this.lookBase + Math.sin(this.lookT * 0.9) * 0.9;
          break;
        }
        const target = route[this.routeIdx];
        if (this.moveTo(target, TUNING.walk, dt)) {
          this.lookBase = this.yaw;
          this.lookT = 0;
          this.waitT = rand(1.5, 4);
          const closed = route.length > 2 && route[0].distanceTo(route[route.length - 1]) < 1.0;
          if (closed) this.routeIdx = (this.routeIdx + 1) % route.length;
          else {
            if (this.routeIdx + this.routeDir >= route.length || this.routeIdx + this.routeDir < 0) this.routeDir *= -1;
            this.routeIdx += this.routeDir;
          }
        }
        break;
      }
      case 'suspicious': {
        if (this.stimulus) this.desiredYaw = yawTo(this.stimulus.x - this.pos.x, this.stimulus.z - this.pos.z);
        if (this.stateT > 1.8 && !this.seesPlayer) {
          if (this.stimulus && this.role !== 'executioner') this.setState('investigating');
          else if (this.awareness < 0.08 || this.stateT > 6) this.setState(this.defaultState());
        }
        break;
      }
      case 'investigating': {
        if (!this.stimulus) {
          this.setState(this.defaultState());
          break;
        }
        const leash = this.role === 'lookout' ? 12 : 30;
        if (this.stateT > 30 || this.spawn.pos.distanceTo(this.stimulus) > leash) {
          this.stimulus = null;
          break;
        }
        if (_v.subVectors(this.stimulus, this.pos).setY(0).length() > 1.2) {
          if (this.moveTo(this.stimulus, TUNING.investigate, dt)) this.lookT = 0;
        } else {
          this.lookT += dt;
          this.desiredYaw += Math.sin(this.lookT * 1.4) * dt * 1.5;
          if (this.lookT > 5) {
            this.stimulus = null;
            this.awareness = Math.min(this.awareness, 0.15);
            this.setState(this.defaultState());
          }
        }
        break;
      }
      case 'alerted': {
        if (this.seesPlayer && playerAlive) {
          this.enterCombat();
          break;
        }
        this.crouchTarget = 0;
        const target = this.ai.squadLastKnown(this) ?? this.stimulus;
        if (this.role === 'executioner') {
          if (this.ai.hostageCaptive()) this.faceHostage();
          else if (target) this.desiredYaw = yawTo(target.x - this.pos.x, target.z - this.pos.z);
          break;
        }
        if (this.stateT < 0.8) {
          if (target) this.desiredYaw = yawTo(target.x - this.pos.x, target.z - this.pos.z);
          break;
        }
        if (target && _v.subVectors(target, this.pos).setY(0).length() > 1.6) {
          if (this.moveTo(target, this.stateT < 6 ? TUNING.run : TUNING.reposition, dt)) this.setState('searching');
        } else this.setState('searching');
        break;
      }
      case 'combat':
        ({ wantMove, speed } = this.combat(dt, now));
        break;
      case 'searching': {
        if (this.stateT > TUNING.searchSeconds) {
          this.stimulus = null;
          this.awareness = 0.2;
          this.setState(this.defaultState());
          break;
        }
        const around = this.ai.squadLastKnown(this) ?? this.lastKnown;
        if (this.role === 'executioner') {
          this.lookT += dt;
          this.desiredYaw = (this.spawn.yaw ?? 0) + Math.sin(this.lookT * 0.7) * 1.2;
          if (_v.subVectors(this.spawn.pos, this.pos).setY(0).length() > 0.8) this.moveTo(this.spawn.pos, TUNING.walk, dt);
          break;
        }
        if (!this.searchGoal) {
          this.searchGoal =
            this.ai.nav.randomNodeNear(around, 10) ??
            around.clone().add(new Vector3(rand(-4, 4), 0, rand(-4, 4)));
          this.lookT = 0;
        }
        if (this.moveTo(this.searchGoal, TUNING.search, dt)) {
          this.lookT += dt;
          this.desiredYaw += Math.sin(this.lookT * 1.3) * dt * 1.8;
          if (this.lookT > 3) this.searchGoal = null;
        }
        if (this.stateT > 0 && this.path.length === 0 && this.lookT === 0 && this.progressT > 3) this.searchGoal = null;
        break;
      }
      case 'stunned':
        this.stunT -= dt;
        this.desiredYaw += Math.sin(now * 3) * dt * 0.6;
        if (this.stunT <= 0) {
          // Disoriented & hurt / alone → maybe give up.
          const alone = this.ai.aliveCount() <= 2;
          if ((this.hp < 60 || alone) && Math.random() < 0.4) this.surrender();
          else {
            this.awareness = 1;
            this.setState('alerted');
            if (this.seesPlayer) this.enterCombat();
          }
        }
        break;
      case 'surrendered':
      case 'restrained':
        if (player) this.desiredYaw = yawTo(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
        break;
      case 'dead':
        return;
    }

    // Movement integration (moveTo already accumulated the wish into this.wish)
    if (wantMove) this.moveTo(wantMove, speed, dt);
    this.integrate(dt);
  }

  private combat(dt: number, now: number): { wantMove: Vector3 | null; speed: number } {
    const game = this.ai.game;
    const player = game.world.player;
    if (!player || !player.alive) {
      this.burstLeft = 0;
      if (this.stateT > 3) this.setState('searching');
      return { wantMove: null, speed: 0 };
    }
    const sees = this.seesPlayer;
    let target: Vector3 | null = null; // aim point
    if (sees) {
      this.aimTime += dt;
      target = player.getEyePos(_v3);
      target.y -= player.crouched ? 0.25 : 0.38; // chest
      this.lastKnown.copy(player.pos);
      this.hasLastKnown = true;
    } else {
      this.aimTime = Math.max(0, this.aimTime - dt * 2);
      // Shoot a visible freed hostage when the player is hidden.
      const h = this.ai.hostageTarget(this);
      if (h) {
        target = h;
        this.aimAtHostage = true;
      }
    }
    // Enemy reloading window (ducks behind cover for 1.8s every 24 rounds)
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      this.burstLeft = 0;
      this.crouchTarget = 0.85;
      if (this.reloadT <= 0) this.magAmmo = 24;
    }
    if (target) {
      this.aimPt.copy(target);
      this.aimPtValid = true;
      this.desiredYaw = yawTo(target.x - this.pos.x, target.z - this.pos.z);
      if (this.reloadT > 0) {
        /* reloading */
      } else if (this.reaction > 0) this.reaction -= dt;
      else this.fireLogic(target, now, sees);
    } else {
      this.burstLeft = 0;
      const lk = this.ai.squadLastKnown(this) ?? this.lastKnown;
      this.desiredYaw = yawTo(lk.x - this.pos.x, lk.z - this.pos.z);
      if (now - this.lastSeenT > 1.0) this.reaction = Math.max(this.reaction, rand(TUNING.reactionMin, TUNING.reactionMax));
    }

    // --- positioning ---
    const lk = this.ai.squadLastKnown(this) ?? this.lastKnown;
    this.coverT -= dt;
    const sinceSeen = now - this.lastSeenT;
    if (this.role === 'executioner') {
      const post = this.spawn.pos;
      this.crouchTarget = sees ? 0 : 0.3;
      if (_v.subVectors(post, this.pos).setY(0).length() > 2.5) return { wantMove: post, speed: TUNING.reposition };
      return { wantMove: null, speed: 0 };
    }
    if (!sees && sinceSeen > 3.5) {
      // Push to last known, then search.
      this.crouchTarget = 0;
      if (_v.subVectors(lk, this.pos).setY(0).length() < 1.5 && Math.abs(lk.y - this.pos.y) < 1.2) {
        this.setState('searching');
        return { wantMove: null, speed: 0 };
      }
      return { wantMove: lk, speed: TUNING.reposition };
    }
    if (this.coverT <= 0 || (!sees && sinceSeen > 1.5 && this.coverPos && this.pos.distanceTo(this.coverPos) < 0.6)) {
      this.coverPos = this.ai.pickCover(this, lk);
      this.coverT = rand(4.0, 7.5);
    }
    if (this.coverPos && _v.subVectors(this.coverPos, this.pos).setY(0).length() > 0.5) {
      this.crouchTarget = 0;
      return { wantMove: this.coverPos, speed: TUNING.reposition };
    }
    // Holding position: peek by alternating crouch (stays crouched while reloading).
    if (this.reloadT <= 0) this.crouchTarget = Math.sin(now * 0.7 + this.id.length) > 0.3 ? 0.55 : 0;
    return { wantMove: null, speed: 0 };
  }

  private fireLogic(target: Vector3, now: number, atPlayer: boolean) {
    // Need to be roughly facing the target first.
    if (Math.abs(angleWrap(this.desiredYaw - this.yaw)) > 0.35) return;
    if (now < this.nextShotT || this.reloadT > 0) return;
    if (this.magAmmo <= 0) {
      this.reloadT = 1.8;
      this.burstLeft = 0;
      this.coverT = 0;
      return;
    }
    if (this.burstLeft <= 0) {
      this.burstLeft = Math.floor(rand(TUNING.burstMin, TUNING.burstMax + 1));
    }
    const settle = Math.min(1, this.aimTime / TUNING.spreadSettle);
    let spread = TUNING.spreadStartDeg + (TUNING.spreadEndDeg - TUNING.spreadStartDeg) * settle;
    if (this.speed > 0.6) spread *= 1.8;
    if (this.aimAtHostage) spread *= 1.6;
    const p = this.ai.game.world.player;
    if (atPlayer && p?.crouched) spread *= 0.9;
    // Verify live LOS right before firing so enemies never shoot into a wall between perception ticks.
    if (!this.ai.game.world.raycastLOS(this.eye(_v), target)) {
      this.burstLeft = 0;
      return;
    }
    if (this.ai.friendInLine(this, target)) {
      // Don't shoot through a teammate: shuffle sideways instead.
      this.burstLeft = 0;
      this.nextShotT = now + 0.4;
      this.coverT = 0;
      return;
    }
    this.ai.fireShot(this, target, spread);
    this.magAmmo--;
    this.flashT = 0.05;
    this.burstLeft--;
    this.nextShotT = now + (this.burstLeft > 0 ? TUNING.rpmInterval : rand(TUNING.burstPauseMin, TUNING.burstPauseMax));
  }

  faceHostage() {
    const h = this.ai.game.world.hostage;
    if (h) this.desiredYaw = yawTo(h.pos.x - this.pos.x, h.pos.z - this.pos.z);
  }

  // -------------------------------------------------------------------------
  // Locomotion
  // -------------------------------------------------------------------------
  private wish = new Vector3();

  /** Steer toward `target` via nav path. Returns true when arrived. */
  moveTo(target: Vector3, speed: number, dt: number): boolean {
    const now = this.ai.game.time;
    if (target.distanceToSquared(this.pathGoal) > 0.75 * 0.75 || now - this.pathT > 2.5) {
      this.path = this.ai.nav.findPath(this.pos, target);
      this.pathGoal.copy(target);
      this.pathT = now;
    }
    // Skip reached / shortcut waypoints
    while (this.path.length) {
      const wp = this.path[0];
      const flat = _v.subVectors(wp, this.pos).setY(0).length();
      if (flat < 0.35 && Math.abs(wp.y - this.pos.y) < 1.4) this.path.shift();
      else break;
    }
    if (this.path.length > 1 && (this.doorCheckT -= dt) <= 0) {
      this.doorCheckT = 0.25;
      if (Math.abs(this.path[1].y - this.pos.y) < 0.4 && this.ai.nav.clear(this.pos, this.path[1])) this.path.shift();
      this.tryOpenDoors();
    } else if ((this.doorCheckT -= dt) <= 0) {
      this.doorCheckT = 0.25;
      this.tryOpenDoors();
    }
    if (!this.path.length) {
      return _v.subVectors(target, this.pos).setY(0).length() < 0.6;
    }
    const wp = this.path[0];
    _v.subVectors(wp, this.pos).setY(0);
    const d = _v.length();
    if (d > 1e-3) {
      this.wish.copy(_v).divideScalar(d);
      this.moveSpeed = speed;
      if (!(this.state === 'combat' && this.seesPlayer)) this.desiredYaw = yawTo(this.wish.x, this.wish.z);
    }
    // stuck detection
    this.progressT += dt;
    if (this.progressT > 1.5) {
      if (this.progressPos.distanceTo(this.pos) < 0.15 && this.moveSpeed > 0) {
        this.path = this.ai.nav.findPath(this.pos, target);
        this.pathT = now;
        if (this.state === 'patrol' && this.progressT > 4) {
          this.routeIdx = (this.routeIdx + 1) % Math.max(1, this.route().length);
          this.progressT = 0;
        }
        if (this.state === 'investigating' && this.progressT > 5) this.stimulus = null;
        if (this.state === 'searching' && this.progressT > 4) this.searchGoal = null;
        if (this.progressT > 6) this.progressT = 0;
        return false;
      }
      this.progressPos.copy(this.pos);
      this.progressT = 0;
    }
    return false;
  }

  private tryOpenDoors() {
    const level = this.ai.game.world.level;
    if (!level || this.moveSpeed <= 0) return;
    for (const door of level.doors) {
      if (door.isOpen || door.locked) continue;
      _v2.subVectors(door.pos, this.pos).setY(0);
      const d = _v2.length();
      if (d > 1.4 || Math.abs(door.pos.y - (this.pos.y + 1)) > 1.2) continue;
      if (d > 0.2 && _v2.divideScalar(d).dot(this.wish) < 0.2) continue;
      this.ai.openDoor(this, door);
    }
  }

  private integrate(dt: number) {
    const ch = this.char!;
    // turn
    const dy = angleWrap(this.desiredYaw - this.yaw);
    const maxTurn = (this.state === 'idle' && this.moveSpeed === 0 ? 1.2 : TUNING.turnRate) * dt;
    this.yaw = angleWrap(this.yaw + Math.max(-maxTurn, Math.min(maxTurn, dy)));
    // move
    const sp = this.moveSpeed * (1 - this.crouch * 0.5);
    this.vy = ch.grounded ? -1 : Math.max(-30, this.vy - 9.81 * dt);
    _v.set(this.wish.x * sp * dt, this.vy * dt, this.wish.z * sp * dt);
    if (this.moveSpeed === 0) _v.x = _v.z = 0;
    ch.move(_v);
    if (ch.position.y < -30) ch.teleport(this.spawn.pos);
    _q.setFromAxisAngle(UP, this.yaw);
    ch.body.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
    this.handle.pos.copy(ch.position);
  }

  // -------------------------------------------------------------------------
  // Visuals (per rendered frame)
  // -------------------------------------------------------------------------
  syncVisual(dt: number) {
    if (this.op) return this.syncOperator(dt);
    const m = this.model!;
    const p = m.pose;
    const root = m.root;
    if (this.char) {
      root.position.copy(this.char.position);
      this.handle.pos.copy(this.char.position);
    }
    root.rotation.y = this.yaw;

    // measured speed
    if (dt > 0) {
      const inst = _v.subVectors(root.position, this.lastPos).setY(0).length() / dt;
      this.speed = damp(this.speed, Math.min(inst, 6), 10, dt);
    }
    this.lastPos.copy(root.position);

    // fire flash / tracer
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.rifle.flash.visible = this.flashT > 0 && !this.droppedRifle;
      this.rifle.flash.rotation.z = Math.random() * 6;
      if (this.flashT <= 0) this.tracer.visible = false;
    }

    if (this.state === 'dead') {
      this.animateDeath(dt);
      this.animateDroppedRifle(dt);
      m.apply();
      return;
    }
    this.animateDroppedRifle(dt);

    // --- targets per state ---
    let riflePose: RiflePose = 'low';
    let hands: HandMode = 'rifle';
    let sitT = 0;
    let headPitch = 0.05;
    switch (this.state) {
      case 'sleeping':
        riflePose = 'lap';
        sitT = 1;
        headPitch = 0.55;
        break;
      case 'combat':
        riflePose = this.seesPlayer || this.aimAtHostage || this.burstLeft > 0 ? 'aim' : 'low';
        break;
      case 'alerted':
        riflePose = this.role === 'executioner' && this.ai.hostageCaptive() ? 'aim' : 'low';
        if (this.role === 'executioner' && this.ai.hostageCaptive()) headPitch = 0.25;
        break;
      case 'searching':
        riflePose = 'aim';
        break;
      case 'stunned':
        riflePose = 'hang';
        hands = 'face';
        headPitch = 0.35;
        break;
      case 'surrendered':
      case 'restrained':
        hands = 'up';
        headPitch = 0.15;
        break;
    }
    if (this.droppedRifle && hands === 'rifle') hands = 'slack';
    this.riflePose = riflePose;
    this.handMode = hands;
    this.sit = damp(this.sit, sitT, 2.5, dt);
    this.crouch = damp(this.crouch, this.state === 'stunned' ? 0.35 : this.crouchTarget, 6, dt);

    // --- legs: walk cycle / crouch / sit ---
    const walkAmt = Math.min(1, this.speed / 1.2);
    const run = Math.min(1, Math.max(0, (this.speed - 2) / 1.4));
    this.phase += dt * this.speed * (Math.PI * 2) / (1.35 + run * 0.6);
    const A = (0.38 + run * 0.22) * walkAmt;
    const s = Math.sin(this.phase);
    const c = Math.cos(this.phase);
    const cr = this.crouch;
    let hipL = A * s + cr * 0.95;
    let hipR = -A * s + cr * 0.95;
    let kneeL = 0.08 + walkAmt * (0.15 + 0.9 * Math.max(0, c) * (0.6 + run * 0.6)) + cr * 1.85;
    let kneeR = 0.08 + walkAmt * (0.15 + 0.9 * Math.max(0, -c) * (0.6 + run * 0.6)) + cr * 1.85;
    // sitting on floor against a wall
    const st = this.sit;
    hipL = hipL * (1 - st) + 1.45 * st;
    hipR = hipR * (1 - st) + 1.3 * st;
    kneeL = kneeL * (1 - st) + 0.7 * st;
    kneeR = kneeR * (1 - st) + 1.1 * st;
    p.hipL = hipL;
    p.hipR = hipR;
    p.kneeL = kneeL;
    p.kneeR = kneeR;
    p.hipsY = null;
    m.apply(); // to compute FK hip height
    if (st > 0.01) {
      const standY = m.hips.position.y;
      p.hipsY = standY * (1 - st) + 0.13 * st;
    } else p.hipsY = null;
    p.hipsZ = 0;
    // bob
    this.breath += dt;
    const bob = walkAmt * Math.abs(c) * 0.03;
    // spine
    p.spinePitch = -0.08 * walkAmt - 0.12 * run - cr * 0.3 + st * 0.3 - this.flinch * 0.25 + Math.sin(this.breath * 1.6) * 0.008;
    p.spineYaw = -A * s * 0.15 + (riflePose === 'aim' ? 0.18 : 0);
    p.spineRoll = this.state === 'stunned' ? Math.sin(this.breath * 2.3) * 0.08 : 0;
    this.flinch = damp(this.flinch, 0, 8, dt);
    // head
    this.headYawAnim = damp(this.headYawAnim, riflePose === 'aim' ? -0.18 : 0, 6, dt);
    p.headYaw = this.headYawAnim;
    p.headPitch = damp(p.headPitch, headPitch + (riflePose === 'aim' ? 0.12 : 0), 5, dt);
    p.headRoll = riflePose === 'aim' ? -0.1 : 0;

    // --- rifle pose (spine space) ---
    const rpT = _v2, rrT = _v3;
    switch (riflePose) {
      case 'aim':
        rpT.set(0.08, 0.47, -0.3);
        rrT.set(0.02, 0, 0);
        break;
      case 'lap':
        rpT.set(0.12, 0.08, -0.28);
        rrT.set(0.0, 1.35, 0.1);
        break;
      case 'hang':
        rpT.set(0.06, 0.22, -0.16);
        rrT.set(-1.25, 0.3, 0);
        break;
      default:
        rpT.set(0.1, 0.22 + bob * 0.5, -0.26);
        rrT.set(-0.55 + Math.sin(this.phase * 2) * 0.03 * walkAmt, 0.4, 0.1);
    }
    const rk = 9;
    this.rp.x = damp(this.rp.x, rpT.x, rk, dt);
    this.rp.y = damp(this.rp.y, rpT.y, rk, dt);
    this.rp.z = damp(this.rp.z, rpT.z, rk, dt);
    this.rr.x = damp(this.rr.x, rrT.x, rk, dt);
    this.rr.y = damp(this.rr.y, rrT.y, rk, dt);
    this.rr.z = damp(this.rr.z, rrT.z, rk, dt);
    if (!this.droppedRifle) {
      const g = this.rifle.group;
      g.position.copy(this.rp);
      g.rotation.set(this.rr.x, this.rr.y, this.rr.z, 'YXZ');
      // recoil kick
      if (this.flashT > 0) g.position.z += 0.025;
      g.updateMatrix();
    }

    // --- hands ---
    const L = this.tmpL, R = this.tmpR;
    switch (this.handMode) {
      case 'rifle': {
        const g = this.rifle.group;
        L.copy(this.rifle.gripL).applyMatrix4(g.matrix);
        R.copy(this.rifle.gripR).applyMatrix4(g.matrix);
        p.poleL.set(-0.5, -1, 0.2);
        p.poleR.set(0.8, -1, 0.4);
        break;
      }
      case 'face':
        L.set(-0.07, 0.6, -0.17);
        R.set(0.08, 0.62, -0.17);
        p.poleL.set(-1, -0.6, 0);
        p.poleR.set(1, -0.6, 0);
        break;
      case 'up':
        L.set(-0.3, 0.86, -0.02);
        R.set(0.3, 0.86, -0.02);
        p.poleL.set(-1, -0.2, 0.3);
        p.poleR.set(1, -0.2, 0.3);
        break;
      default:
        L.set(-0.25, -0.08 + s * 0.02, -0.03 - s * 0.06 * walkAmt);
        R.set(0.25, -0.08 - s * 0.02, -0.03 + s * 0.06 * walkAmt);
        p.poleL.set(-0.3, 0, 1);
        p.poleR.set(0.3, 0, 1);
    }
    p.handL.lerp(L, 1 - Math.exp(-14 * dt));
    p.handR.lerp(R, 1 - Math.exp(-14 * dt));
    if (dt === 0) {
      p.handL.copy(L);
      p.handR.copy(R);
    }
    m.apply();
    if (bob > 0 && p.hipsY === null) m.hips.position.y -= bob;
    this.updateHitboxes();
  }

  // -------------------------------------------------------------------------
  // glTF operator figure (per rendered frame)
  // -------------------------------------------------------------------------
  private syncOperator(dt: number) {
    const op = this.op!;
    const root = this.root;
    const dead = this.state === 'dead';
    if (this.char) {
      root.position.copy(this.char.position);
      this.handle.pos.copy(this.char.position);
    }
    if (!dead) root.rotation.y = this.yaw;

    // measured speed (drives the gait)
    if (dt > 0) {
      const inst = _v.subVectors(root.position, this.lastPos).setY(0).length() / dt;
      this.speed = damp(this.speed, Math.min(inst, 6), 10, dt);
    }
    this.lastPos.copy(root.position);

    if (this.flashT > 0) {
      this.flashT -= dt;
      this.rifle.flash.visible = this.flashT > 0 && !this.droppedRifle;
      this.rifle.flash.rotation.z = Math.random() * 6;
      if (this.flashT <= 0) this.tracer.visible = false;
    }
    this.animateDroppedRifle(dt);

    let riflePose: OpRiflePose = 'low';
    let hands: 'rifle' | 'face' | 'up' | 'slack' = 'rifle';
    let aim: Vector3 | null = null;
    switch (this.state) {
      case 'sleeping':
        riflePose = 'floor';
        hands = 'slack';
        break;
      case 'combat':
        riflePose = this.seesPlayer || this.aimAtHostage || this.burstLeft > 0 ? 'aim' : 'low';
        if (this.aimPtValid) aim = this.aimPt;
        break;
      case 'alerted':
        if (this.role === 'executioner' && this.ai.hostageCaptive()) {
          riflePose = 'aim';
          const h = this.ai.game.world.hostage;
          if (h) aim = _v3.set(h.pos.x, h.pos.y + 1.1, h.pos.z);
        }
        break;
      case 'searching':
        riflePose = 'aim';
        break;
      case 'stunned':
        riflePose = 'hang';
        hands = 'face';
        break;
      case 'surrendered':
      case 'restrained':
        hands = 'up';
        break;
    }
    if (this.droppedRifle && hands === 'rifle') hands = 'slack';
    this.crouch = damp(this.crouch, this.state === 'stunned' ? 0.35 : this.crouchTarget, 6, dt);
    this.flinch = damp(this.flinch, 0, 8, dt);

    const animate = dead ? !op.finished : this.ai.shouldAnimate(root.position);
    // far figures stop casting shadows (skinned shadow passes are the main per-enemy cost)
    const near = this.ai.nearCamera(root.position, 28);
    if (near !== this.shadowsOn) {
      this.shadowsOn = near;
      op.setShadows(near);
    }
    op.update(
      {
        dt,
        speed: this.speed,
        crouch: this.crouch,
        state: this.state,
        riflePose,
        hands,
        aimTarget: aim,
        recoil: this.flashT > 0 ? 1 : 0,
        hasRifle: !this.droppedRifle,
      },
      animate || dt === 0,
    );
    if (animate) this.updateHitboxes();
  }

  private updateHitboxesOperator() {
    const op = this.op!;
    const a = _v, b = _v2;
    for (const h of this.hitboxes) {
      if (h.kind === 'head') {
        op.headLocalPos(a);
        h.c.setTranslationWrtParent({ x: a.x, y: a.y - BODY_CENTER, z: a.z });
      } else if (h.kind === 'torso') {
        op.chestBox(a, b);
        _q.setFromUnitVectors(UP, b);
        h.c.setTranslationWrtParent({ x: a.x, y: a.y - BODY_CENTER, z: a.z });
        h.c.setRotationWrtParent({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
      } else {
        op.limb(h.kind, a, b);
        const mid = _v3.copy(a).add(b).multiplyScalar(0.5);
        const dir = b.sub(a);
        if (dir.lengthSq() > 1e-6) _q.setFromUnitVectors(UP, dir.normalize());
        h.c.setTranslationWrtParent({ x: mid.x, y: mid.y - BODY_CENTER, z: mid.z });
        h.c.setRotationWrtParent({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
      }
    }
  }

  private animateDeath(dt: number) {
    const m = this.model!;
    const p = m.pose;
    this.deathT += dt;
    const t = this.deathT;
    // knees buckle first, then topple with gravity-like acceleration, small bounce
    const buckle = Math.min(1, t / 0.25);
    const ft = Math.max(0, t - 0.12);
    let ang = Math.min(Math.PI / 2, 0.5 * 9 * ft * ft); // ~0.75 s to the floor
    if (ang >= Math.PI / 2) {
      const after = t - (0.12 + Math.sqrt(Math.PI / 9));
      ang = Math.PI / 2 - Math.max(0, Math.sin(Math.min(1, after / 0.25) * Math.PI) * 0.06);
    }
    m.fall.quaternion.setFromAxisAngle(this.fallAxis, ang);
    const lie = ang / (Math.PI / 2);
    m.fall.position.y = 0.11 * lie;
    const cr = buckle * (1 - lie * 0.75) * 0.5;
    p.hipL = cr * 0.95 + lie * 0.15;
    p.hipR = cr * 0.95 - lie * 0.1;
    p.kneeL = cr * 1.8 + lie * 0.25;
    p.kneeR = cr * 1.8 + lie * 0.1;
    p.hipsY = null;
    p.spinePitch = damp(p.spinePitch, -0.2 * (1 - lie), 6, dt);
    p.spineRoll = damp(p.spineRoll, 0.15, 3, dt);
    p.headPitch = damp(p.headPitch, 0.1, 4, dt);
    p.headRoll = damp(p.headRoll, 0.6 * lie, 4, dt);
    p.headYaw = damp(p.headYaw, 0.5 * lie, 3, dt);
    // arms flop outward as the body lands
    const L = _v.set(-0.3 - 0.22 * lie, 0.05 + 0.3 * lie, -0.05 + 0.1 * lie);
    const R = _v2.set(0.32 + 0.18 * lie, 0.1 + 0.2 * lie, 0.05 + 0.08 * lie);
    p.handL.lerp(L, 1 - Math.exp(-8 * dt));
    p.handR.lerp(R, 1 - Math.exp(-8 * dt));
    p.poleL.set(-0.5, 0, 1);
    p.poleR.set(0.5, 0, 1);
  }

  private animateDroppedRifle(dt: number) {
    const g = this.droppedRifle;
    if (!g || dt <= 0) return;
    const floorY = this.pos.y + 0.04;
    if (g.position.y > floorY || this.rifleVel.y > 0) {
      this.rifleVel.y -= 9.81 * dt;
      g.position.addScaledVector(this.rifleVel, dt);
      g.rotation.x += this.rifleSpin.x * dt;
      g.rotation.y += this.rifleSpin.y * dt;
      g.rotation.z += this.rifleSpin.z * dt;
      if (g.position.y <= floorY) {
        g.position.y = floorY;
        this.rifleVel.set(0, 0, 0);
        // lie flat on its side
        g.rotation.set(0, g.rotation.y, Math.PI / 2);
      }
    }
  }

  /** Show a tracer from the muzzle to `to`. */
  showTracer(to: Vector3) {
    const from = this.muzzleWorld(_v);
    const d = _v2.subVectors(to, from);
    const len = d.length();
    if (len < 0.5) return;
    this.tracer.position.copy(from).addScaledVector(d, 0.5);
    this.tracer.scale.set(1, 1, len);
    this.tracer.lookAt(to);
    this.tracer.visible = Math.random() < 0.6;
  }

  muzzleWorld(out = new Vector3()): Vector3 {
    const g = this.rifle.group;
    g.updateWorldMatrix(true, false);
    return out.copy(this.rifle.muzzle).applyMatrix4(g.matrixWorld);
  }

  /** Door helper for the system. */
  isNear(door: Door, r: number) {
    return door.pos.distanceTo(this.pos) < r;
  }
}
