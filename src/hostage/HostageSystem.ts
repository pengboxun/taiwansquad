/**
 * Hostage (owner: Gameplay agent): seated & tied to a chair at LevelData.hostagePos.
 * Player presses E or F within 1.5 m to free (input + prompt are owned by the player's Gear,
 * via HostageHandle.canFree/free, so one key press does exactly one thing) → follows the player at
 * ~2 m along the nav graph, crouches with the player, can be shot (100 hp).
 *
 * captive → freed (stand-up, 1.2 s) → following → extracted | dead
 * Emits: hostageFreed, hostageKilled.
 * Sets game.world.hostage.
 */
import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  TorusGeometry,
  Vector3,
  Quaternion,
} from 'three';
import type { Game } from '../core/Game';
import type { PhysicsCharacter } from '../core/Physics';
import type { GameEvents, HostageHandle, HostageState, System } from '../types';
import { Humanoid, mat } from '../ai/Humanoid';
import { Nav } from '../ai/Nav';
import type { AISystem } from '../ai/AISystem';

const FREE_RADIUS = 1.5;
const FOLLOW_DIST = 2.0;
const SEATED_H = 1.25;
const STAND_H = 1.7;
const CROUCH_H = 1.15;
const RADIUS = 0.28;
const UP = new Vector3(0, 1, 0);
const _v = new Vector3();
const _v2 = new Vector3();
const _q = new Quaternion();

function damp(cur: number, target: number, rate: number, dt: number) {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}
function angleWrap(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class HostageSystem implements System {
  private game!: Game;
  private nav!: Nav;
  private model!: Humanoid;
  private chair = new Group();
  private ropes: Mesh[] = [];
  private char: PhysicsCharacter | null = null;
  handle!: HostageHandle;
  state: HostageState = 'captive';
  hp = 100;
  private yaw = 0;
  private stateT = 0;
  private vy = 0;
  private wish = new Vector3();
  private moveSpeed = 0;
  private speed = 0;
  private lastPos = new Vector3();
  private phase = 0;
  private stand = 0; // 0 seated → 1 standing
  private crouch = 0;
  private path: Vector3[] = [];
  private pathT = -99;
  private deathT = -1;
  private fallAxis = new Vector3(1, 0, 0);
  private struggleT = 0;
  private offs: (() => void)[] = [];
  private doorT = 0;

  init(game: Game): void {
    this.game = game;
    const ai = game.getSystem<AISystem>('ai');
    this.nav = ai?.nav ?? new Nav(game).build();
    this.build();
    this.spawn();
    this.offs.push(
      game.events.on('hit', (e) => this.onHit(e)),
      game.events.on('restartRequested', () => this.spawn()),
      game.events.on('qualityChanged', () => this.applyShadowQuality()),
    );
  }

  // -------------------------------------------------------------------------
  // Model
  // -------------------------------------------------------------------------
  private build() {
    this.model = new Humanoid({
      skin: '#c89d7c',
      top: '#cfcac0', // dirty white dress shirt
      bottom: '#2d323c', // dark slacks
      shoes: '#2b1f17',
      hair: '#141110',
      bareForearms: true,
      build: 0.97,
    });
    this.model.root.name = 'hostage';
    // Gag
    const gag = new Mesh(new CylinderGeometry(0.098, 0.098, 0.035, 18, 1, true).scale(0.95, 1, 1.05), mat('#8a8173', 0.95));
    gag.position.set(0, 0.055, 0.0);
    gag.castShadow = true;
    this.model.head.add(gag);
    this.ropes.push(gag);

    // Chair: worn metal folding chair
    const metal = mat('#4a4c4f', 0.55, 0.6);
    const seatMat = mat('#5a4636', 0.8);
    const add = (m: Mesh, x: number, y: number, z: number) => {
      m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true;
      this.chair.add(m);
      return m;
    };
    add(new Mesh(new BoxGeometry(0.44, 0.03, 0.42), seatMat), 0, 0.445, 0.02);
    const legG = new CylinderGeometry(0.012, 0.012, 0.44, 6);
    for (const [x, z] of [
      [-0.2, -0.17],
      [0.2, -0.17],
      [-0.2, 0.2],
      [0.2, 0.2],
    ])
      add(new Mesh(legG, metal), x, 0.22, z);
    const postG = new CylinderGeometry(0.012, 0.012, 0.5, 6);
    add(new Mesh(postG, metal), -0.2, 0.7, 0.22);
    add(new Mesh(postG, metal), 0.2, 0.7, 0.22);
    add(new Mesh(new BoxGeometry(0.42, 0.16, 0.025), seatMat), 0, 0.86, 0.23);

    // Ropes: around chest + chair back, around ankles to chair legs
    const ropeMat = mat('#a08a62', 0.95);
    const chestRope = new Mesh(new TorusGeometry(0.2, 0.012, 6, 28).rotateX(Math.PI / 2).scale(1.05, 1, 1.0), ropeMat);
    chestRope.position.set(0, 0.32, 0.03);
    this.model.spine.add(chestRope);
    const chestRope2 = chestRope.clone();
    chestRope2.position.y = 0.2;
    this.model.spine.add(chestRope2);
    const wristRope = new Mesh(new TorusGeometry(0.05, 0.012, 6, 14).rotateY(Math.PI / 2), ropeMat);
    wristRope.position.set(0, 0.06, 0.24);
    this.model.spine.add(wristRope);
    const ankleRope = new Mesh(new TorusGeometry(0.06, 0.012, 6, 14).rotateX(Math.PI / 2), ropeMat);
    for (const knee of [this.model.kneeL, this.model.kneeR]) {
      const r = ankleRope.clone();
      r.position.set(0, -0.36, 0);
      knee.add(r);
      this.ropes.push(r);
    }
    this.ropes.push(chestRope, chestRope2, wristRope);
    for (const r of this.ropes) r.castShadow = true;
    this.game.scene.add(this.model.root, this.chair);
  }

  // -------------------------------------------------------------------------
  // Spawn / reset
  // -------------------------------------------------------------------------
  private spawn() {
    const level = this.game.world.level;
    const pos = level?.hostagePos.clone() ?? new Vector3();
    // Face the room: toward the nearest door if any, else keep level-agnostic default.
    let yaw = 0;
    const door = level?.doors
      .filter((d) => Math.abs(d.pos.y - (pos.y + 1)) < 1.5)
      .sort((a, b) => a.pos.distanceTo(pos) - b.pos.distanceTo(pos))[0];
    if (door && door.pos.distanceTo(pos) < 12) yaw = Math.atan2(-(door.pos.x - pos.x), -(door.pos.z - pos.z));
    this.yaw = yaw;
    this.chair.position.copy(pos);
    this.chair.rotation.y = yaw;
    this.chair.visible = true;

    if (this.char) {
      this.game.physics.removeCollider(this.char.collider);
      this.char.dispose();
    }
    this.char = this.game.physics.createCharacter(pos.clone().setY(pos.y + 0.02), {
      radius: RADIUS,
      height: SEATED_H,
      stepHeight: 0.32,
      tag: { kind: 'hostage' },
    });
    this.state = 'captive';
    this.hp = 100;
    this.stateT = 0;
    this.stand = 0;
    this.crouch = 0;
    this.deathT = -1;
    this.path = [];
    this.model.fall.quaternion.identity();
    this.model.fall.position.set(0, 0, 0);
    for (const r of this.ropes) r.visible = true;
    this.lastPos.copy(pos);
    if (!this.handle) {
      const self = this;
      this.handle = {
        pos: pos.clone(),
        get state() {
          return self.state;
        },
        set state(s: HostageState) {
          self.state = s;
        },
        object: this.model.root,
        canFree: (feet: Vector3) => self.canFree(feet),
        free: () => self.free(),
      };
    }
    this.handle.pos.copy(pos);
    this.game.world.hostage = this.handle;
    this.applyShadowQuality();
    this.syncVisual(0);
  }

  /** Low quality: the hostage casts no shadows (35 draw calls per shadow pass for nearly nothing). */
  private applyShadowQuality() {
    const cast = this.game.renderer.quality !== 'low';
    this.model?.root.traverse((o) => {
      if ((o as any).isMesh) (o as any).castShadow = cast;
    });
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------
  canFree(feet: Vector3): boolean {
    if (this.state !== 'captive' || this.game.state !== 'playing') return false;
    const d = _v2.subVectors(feet, this.handle.pos).setY(0).length();
    return d <= FREE_RADIUS && Math.abs(feet.y - this.handle.pos.y) < 1.3;
  }

  /** Free the hostage (called by the player's Gear on E/F in range). */
  free(): boolean {
    if (this.state !== 'captive') return false;
    this.state = 'freed';
    this.stateT = 0;
    for (const r of this.ropes) r.visible = false;
    this.char?.setHeight(STAND_H);
    this.game.events.emit('hostageFreed', {});
    this.game.events.emit('toast', { text: '人質已解救 Hostage freed — 跟我走 Follow me', seconds: 3 });
    return true;
  }

  markExtracted(): void {
    if (this.state === 'dead') return;
    this.state = 'extracted';
    this.moveSpeed = 0;
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------
  private onHit({ target, damage, point, shooter }: GameEvents['hit']) {
    if (target.kind !== 'hostage' || this.state === 'dead' || this.state === 'extracted') return;
    this.hp = Math.max(0, this.hp - damage);
    if (this.hp > 0) return;
    this.state = 'dead';
    this.deathT = 0;
    const from = shooter === 'player' ? this.game.world.player?.pos : this.game.world.enemies.get(shooter ?? '')?.pos;
    const dir = from ? _v.subVectors(this.handle.pos, from).setY(0) : _v.set(0, 0, 1);
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, 1);
    dir.normalize().applyAxisAngle(UP, -this.yaw);
    this.fallAxis.crossVectors(UP, dir).normalize();
    void point;
    if (this.char) {
      this.game.physics.removeCollider(this.char.collider);
      this.char.dispose();
      this.char = null;
    }
    this.game.events.emit('hostageKilled', {});
  }

  // -------------------------------------------------------------------------
  // Update
  // -------------------------------------------------------------------------
  update(dt: number): void {
    const s = this.game.state;
    this.syncVisual(s === 'playing' || s === 'won' || s === 'lost' ? dt : 0);
  }

  fixedUpdate(dt: number): void {
    if (!this.char) return;
    this.stateT += dt;
    this.moveSpeed = 0;
    const p = this.game.world.player;
    if (this.state === 'freed' && this.stateT > 1.2) {
      this.state = 'following';
      this.stateT = 0;
    }
    if (this.state === 'following' && p) {
      const wantCrouch = p.crouched;
      const h = wantCrouch ? CROUCH_H : STAND_H;
      if (Math.abs(this.char.height - h) > 0.01) this.char.setHeight(h);
      const d = _v.subVectors(p.pos, this.handle.pos).setY(0).length();
      const dy = Math.abs(p.pos.y - this.handle.pos.y);
      if (d > FOLLOW_DIST + 0.25 || dy > 1.2) {
        const now = this.game.time;
        if (now - this.pathT > 0.6 || !this.path.length) {
          this.path = this.nav.findPath(this.handle.pos, p.pos);
          this.pathT = now;
        }
        while (this.path.length > 1 && _v2.subVectors(this.path[0], this.handle.pos).setY(0).length() < 0.4) this.path.shift();
        const wp = this.path[0] ?? p.pos;
        _v2.subVectors(wp, this.handle.pos).setY(0);
        const l = _v2.length();
        if (l > 1e-3) {
          this.wish.copy(_v2).divideScalar(l);
          this.moveSpeed = (d > 5 ? 4.2 : 2.6) * (wantCrouch ? 0.55 : 1);
          this.turnTo(Math.atan2(-this.wish.x, -this.wish.z), dt, 6);
          if ((this.doorT -= dt) <= 0) {
            this.doorT = 0.25;
            this.openDoorsAhead();
          }
        }
      } else {
        this.turnTo(Math.atan2(-(p.pos.x - this.handle.pos.x), -(p.pos.z - this.handle.pos.z)), dt, 3);
      }
    }
    this.vy = this.char.grounded ? -1 : Math.max(-30, this.vy - 9.81 * dt);
    _v.set(this.wish.x * this.moveSpeed * dt, this.vy * dt, this.wish.z * this.moveSpeed * dt);
    if (this.moveSpeed === 0) _v.x = _v.z = 0;
    this.char.move(_v);
    if (this.char.position.y < -30) this.char.teleport(this.game.world.level?.hostagePos ?? new Vector3());
    _q.setFromAxisAngle(UP, this.yaw);
    this.char.body.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
    this.handle.pos.copy(this.char.position);
  }

  /** The freed hostage opens unlocked doors in its way (like the enemies do). */
  private openDoorsAhead() {
    for (const door of this.game.world.level?.doors ?? []) {
      if (door.isOpen || door.locked) continue;
      _v2.subVectors(door.pos, this.handle.pos).setY(0);
      const d = _v2.length();
      if (d > 1.4 || Math.abs(door.pos.y - (this.handle.pos.y + 1)) > 1.2) continue;
      if (d > 0.2 && _v2.divideScalar(d).dot(this.wish) < 0.2) continue;
      door.open('open');
    }
  }

  private turnTo(target: number, dt: number, rate: number) {
    const d = angleWrap(target - this.yaw);
    const m = rate * dt;
    this.yaw = angleWrap(this.yaw + Math.max(-m, Math.min(m, d)));
  }

  private syncVisual(dt: number) {
    const m = this.model;
    const p = m.pose;
    m.root.position.copy(this.handle.pos);
    m.root.rotation.y = this.yaw;
    if (dt > 0) {
      const inst = _v.subVectors(m.root.position, this.lastPos).setY(0).length() / dt;
      this.speed = damp(this.speed, Math.min(inst, 6), 10, dt);
    }
    this.lastPos.copy(m.root.position);

    if (this.state === 'dead') {
      this.deathT += dt;
      if (this.stand < 0.5) {
        // slump in the chair
        p.spinePitch = damp(p.spinePitch, -0.55, 5, dt);
        p.spineRoll = damp(p.spineRoll, 0.25, 4, dt);
        p.headPitch = damp(p.headPitch, 0.95, 5, dt);
        p.headRoll = damp(p.headRoll, 0.4, 4, dt);
      } else {
        const ft = this.deathT;
        const ang = Math.min(Math.PI / 2, 0.5 * 9 * ft * ft);
        m.fall.quaternion.setFromAxisAngle(this.fallAxis, ang);
        m.fall.position.y = 0.1 * (ang / (Math.PI / 2));
        p.headRoll = damp(p.headRoll, 0.5, 4, dt);
        p.handL.lerp(_v.set(-0.4, 0.2, -0.05), 1 - Math.exp(-6 * dt));
        p.handR.lerp(_v.set(0.4, 0.25, 0.05), 1 - Math.exp(-6 * dt));
      }
      m.apply();
      return;
    }

    const seated = this.state === 'captive';
    this.stand = damp(this.stand, seated ? 0 : 1, 3.5, dt || 1);
    if (seated && dt === 0) this.stand = 0;
    const pc = this.state === 'following' && this.game.world.player?.crouched ? 1 : 0;
    this.crouch = damp(this.crouch, pc, 6, dt || 1);
    const st = this.stand;
    const walk = Math.min(1, this.speed / 1.2);
    const run = Math.min(1, Math.max(0, (this.speed - 2.2) / 1.5));
    this.phase += dt * this.speed * (Math.PI * 2) / (1.3 + run * 0.5);
    const A = (0.36 + run * 0.2) * walk;
    const s = Math.sin(this.phase), c = Math.cos(this.phase);
    const cr = this.crouch;
    const sitH = Math.PI / 2, sitK = Math.PI / 2;
    p.hipL = (A * s + cr * 0.9) * st + sitH * (1 - st);
    p.hipR = (-A * s + cr * 0.9) * st + sitH * (1 - st);
    p.kneeL = (0.06 + walk * (0.15 + 0.9 * Math.max(0, c)) + cr * 1.7) * st + sitK * (1 - st);
    p.kneeR = (0.06 + walk * (0.15 + 0.9 * Math.max(0, -c)) + cr * 1.7) * st + (sitK + 0.1) * (1 - st);
    p.hipsY = null;
    // Struggle in the chair now and then.
    this.struggleT += dt;
    const wig = seated ? Math.max(0, Math.sin(this.struggleT * 0.9)) ** 8 * Math.sin(this.struggleT * 14) * 0.06 : 0;
    p.spinePitch = (-0.12 - 0.12 * cr - 0.1 * run) * st + (0.02 + wig * 0.5) * (1 - st);
    p.spineRoll = wig;
    p.spineYaw = seated ? wig * 0.6 : -A * s * 0.12;
    p.headPitch = seated ? 0.32 + Math.sin(this.struggleT * 0.5) * 0.05 : 0.08 + cr * 0.2;
    p.headYaw = seated ? Math.sin(this.struggleT * 0.31) * 0.25 : 0;
    p.headRoll = 0;
    if (seated) {
      // Hands tied behind the chair back.
      p.handL.set(-0.07, 0.08, 0.24);
      p.handR.set(0.07, 0.08, 0.24);
      p.poleL.set(-1, -0.3, 0.4);
      p.poleR.set(1, -0.3, 0.4);
    } else {
      // Scared: hands close to the chest, arms swinging slightly when running.
      const k = 1 - Math.exp(-10 * (dt || 1));
      p.handL.lerp(_v.set(-0.12, 0.3 - run * 0.1 + s * 0.04 * walk, -0.17), k);
      p.handR.lerp(_v.set(0.12, 0.3 - run * 0.1 - s * 0.04 * walk, -0.17), k);
      p.poleL.set(-1, -1, 0.3);
      p.poleR.set(1, -1, 0.3);
    }
    m.apply();
  }

  dispose(): void {
    this.offs.forEach((o) => o());
    this.offs = [];
    if (this.char) {
      this.game.physics.removeCollider(this.char.collider);
      this.char.dispose();
      this.char = null;
    }
    this.model?.root.removeFromParent();
    this.chair.removeFromParent();
    if (this.game.world.hostage === this.handle) this.game.world.hostage = null;
  }
}
