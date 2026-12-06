/**
 * Doors (owner: Level agent). Implements the `Door` contract from types.ts.
 *
 *  open('open')     → only if unlocked; swings ~100°, noise 4 m
 *  open('lockpick') → lockpickable doors (B) or any unlocked door; quiet (2 m)
 *  open('key')      → lockpickable/locked doors; 2 m
 *  open('kick')     → unlocked or breachable doors; fast swing, 15 m
 *  open('breach')   → breachable doors only (C, FE4, interior doors); panel is
 *                     blown off its hinges, 30 m
 * On success the collider is removed and `doorOpened` + `noise` are emitted.
 * The panel mesh stays in losBlockers (it rotates out of the opening); a
 * breached panel is removed from LOS.
 */
import { BoxGeometry, Group, Mesh, Quaternion, Vector3, type Material } from 'three';
import type { Game } from '../core/Game';
import type { Collider } from '../core/Physics';
import type { Door, DoorMethod, NoiseKind } from '../types';

export interface DoorSpec {
  id: string;
  /** wall plane: 'x' = wall at x = `wall`, door spans z; 'z' = wall at z = `wall`, spans x */
  axis: 'x' | 'z';
  wall: number;
  /** centre along the wall */
  c: number;
  /** floor height */
  y: number;
  w?: number;
  h?: number;
  /** which end is the hinge: -1 = low coordinate end, +1 = high end */
  hinge: -1 | 1;
  /** swing towards -normal (-1) or +normal (+1) */
  swing: -1 | 1;
  locked?: boolean;
  breachable?: boolean;
  lockpickable?: boolean;
  /** wall thickness for the frame */
  thick?: number;
  style?: 'wood' | 'iron' | 'steel';
  label?: string;
}

const NOISE: Record<DoorMethod, { r: number; kind: NoiseKind }> = {
  open: { r: 4, kind: 'door' },
  lockpick: { r: 2, kind: 'door' },
  key: { r: 2, kind: 'door' },
  kick: { r: 15, kind: 'impact' },
  breach: { r: 30, kind: 'breach' },
};

export class LevelDoor implements Door {
  readonly id: string;
  readonly mesh: Group;
  readonly panel: Mesh;
  locked: boolean;
  breachable: boolean;
  lockpickable: boolean;
  readonly pos: Vector3;
  readonly spec: DoorSpec;
  private _open = false;
  private angle = 0;
  private target = 0;
  private speed = 2.5;
  private collider: Collider | null = null;
  private colCenter = new Vector3();
  private colHalf = new Vector3();
  private blown = false;
  private blowVel = new Vector3();
  private blowSpin = new Vector3();
  private blowRest = false;
  private openAngle: number;
  private readonly initLocked: boolean;

  constructor(private game: Game, spec: DoorSpec, mats: { wood: Material; iron: Material; steel: Material; handle: Material }) {
    this.spec = spec;
    this.id = spec.id;
    this.locked = this.initLocked = !!spec.locked;
    this.breachable = !!spec.breachable;
    this.lockpickable = !!spec.lockpickable;
    const w = spec.w ?? 0.9, h = spec.h ?? 2.1;
    const th = spec.style === 'wood' ? 0.045 : 0.05;
    this.mesh = new Group();
    this.mesh.name = `door:${spec.id}`;
    // pivot at hinge
    const hingeAlong = spec.c + spec.hinge * (w / 2 - 0.01);
    if (spec.axis === 'x') this.mesh.position.set(spec.wall, spec.y, hingeAlong);
    else this.mesh.position.set(hingeAlong, spec.y, spec.wall);
    // panel extends from hinge toward -hinge along the wall
    const dir = -spec.hinge;
    const pw = w - 0.02, ph = h - 0.01;
    const geo = spec.axis === 'x' ? new BoxGeometry(th, ph, pw) : new BoxGeometry(pw, ph, th);
    const mat = spec.style === 'iron' ? mats.iron : spec.style === 'steel' ? mats.steel : mats.wood;
    this.panel = new Mesh(geo, mat);
    this.panel.name = `doorPanel:${spec.id}`;
    this.panel.castShadow = this.panel.receiveShadow = true;
    if (spec.axis === 'x') this.panel.position.set(0, ph / 2, (dir * pw) / 2);
    else this.panel.position.set((dir * pw) / 2, ph / 2, 0);
    this.mesh.add(this.panel);
    // handle (both sides)
    const hg = spec.axis === 'x' ? new BoxGeometry(0.16, 0.03, 0.12) : new BoxGeometry(0.12, 0.03, 0.16);
    const handle = new Mesh(hg, mats.handle);
    if (spec.axis === 'x') handle.position.set(0, 1.0 - ph / 2, (dir * pw) / 2 - 0.08 * dir);
    else handle.position.set((dir * pw) / 2 - 0.08 * dir, 1.0 - ph / 2, 0);
    this.panel.add(handle);
    if (spec.style === 'iron') {
      // decorative grille panel window on the iron gate
      const gg = spec.axis === 'x' ? new BoxGeometry(th + 0.03, 0.5, pw * 0.6) : new BoxGeometry(pw * 0.6, 0.5, th + 0.03);
      const g = new Mesh(gg, mats.handle);
      g.position.set(0, 0.45, 0);
      this.panel.add(g);
    }
    // open angle sign (see derivation in docs: rotates the free end towards `swing`)
    const s = spec.axis === 'x' ? -spec.swing * spec.hinge : spec.swing * spec.hinge;
    this.openAngle = s * (100 * Math.PI) / 180;
    // handle anchor
    const free = spec.c - spec.hinge * (w / 2 - 0.1);
    this.pos = spec.axis === 'x' ? new Vector3(spec.wall, spec.y + 1.0, free) : new Vector3(free, spec.y + 1.0, spec.wall);
    // collider
    if (spec.axis === 'x') {
      this.colCenter.set(spec.wall, spec.y + h / 2, spec.c);
      this.colHalf.set(Math.max(th, 0.06), h / 2, w / 2);
    } else {
      this.colCenter.set(spec.c, spec.y + h / 2, spec.wall);
      this.colHalf.set(w / 2, h / 2, Math.max(th, 0.06));
    }
    this.addCollider();
  }

  get isOpen(): boolean {
    return this._open;
  }

  private addCollider() {
    if (this.collider) return;
    this.collider = this.game.physics.addBoxAt(this.colCenter, this.colHalf, undefined, { kind: 'door', id: this.id });
  }

  private removeCollider() {
    if (!this.collider) return;
    this.game.physics.removeCollider(this.collider);
    this.collider = null;
  }

  /** Is `method` allowed right now? (UI/player can use this for prompts) */
  canOpen(method: DoorMethod): boolean {
    if (this._open) return false;
    switch (method) {
      case 'open':
        return !this.locked;
      case 'lockpick':
      case 'key':
        return !this.locked || this.lockpickable;
      case 'kick':
        return !this.locked || this.breachable;
      case 'breach':
        return this.breachable;
    }
  }

  open(method: DoorMethod): boolean {
    if (!this.canOpen(method)) return false;
    this._open = true;
    this.locked = false;
    this.removeCollider();
    if (method === 'breach') {
      this.blown = true;
      this.blowRest = false;
      const n = this.spec.axis === 'x' ? new Vector3(this.spec.swing, 0, 0) : new Vector3(0, 0, this.spec.swing);
      this.blowVel.copy(n).multiplyScalar(6.5).add(new Vector3(0, 2.2, 0));
      this.blowSpin.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).multiplyScalar(4);
      // detach panel to world space so it can fly
      const wp = this.panel.getWorldPosition(new Vector3());
      const wq = this.panel.getWorldQuaternion(new Quaternion());
      this.mesh.parent?.add(this.panel);
      this.panel.position.copy(wp);
      this.panel.quaternion.copy(wq);
      this.game.world.removeLosBlocker(this.panel);
      const lvl = this.game.world.level;
      if (lvl) {
        const i = lvl.losBlockers.indexOf(this.panel);
        if (i >= 0) lvl.losBlockers.splice(i, 1);
      }
    } else {
      this.target = this.openAngle;
      this.speed = method === 'kick' ? 9 : method === 'open' ? 2.2 : 1.6;
    }
    const centre = this.colCenter.clone();
    this.game.events.emit('doorOpened', { id: this.id, method });
    this.game.events.emit('noise', { pos: centre, radius: NOISE[method].r, source: this.id, kind: NOISE[method].kind });
    return true;
  }

  update(dt: number): void {
    if (this.blown) {
      if (this.blowRest) return;
      this.blowVel.y -= 9.81 * dt;
      this.panel.position.addScaledVector(this.blowVel, dt);
      this.panel.rotation.x += this.blowSpin.x * dt;
      this.panel.rotation.y += this.blowSpin.y * dt;
      this.panel.rotation.z += this.blowSpin.z * dt;
      if (this.panel.position.y < this.spec.y + 0.05 && this.blowVel.y < 0) {
        // settle flat on the floor
        this.panel.position.y = this.spec.y + 0.04;
        this.panel.rotation.set(this.spec.axis === 'x' ? 0 : Math.PI / 2, this.panel.rotation.y, this.spec.axis === 'x' ? Math.PI / 2 : 0);
        this.blowRest = true;
      }
      return;
    }
    if (this.angle !== this.target) {
      const d = this.target - this.angle;
      const step = Math.sign(d) * Math.min(Math.abs(d), this.speed * dt * (0.4 + Math.abs(d)));
      this.angle += step;
      if (Math.abs(this.target - this.angle) < 1e-3) this.angle = this.target;
      this.mesh.rotation.y = this.angle;
    }
  }

  /** Restore initial closed/locked state (restartRequested). */
  reset(): void {
    if (this.blown) {
      this.mesh.add(this.panel);
      const w = this.spec.w ?? 0.9;
      const pw = w - 0.02, ph = (this.spec.h ?? 2.1) - 0.01;
      const dir = -this.spec.hinge;
      this.panel.rotation.set(0, 0, 0);
      if (this.spec.axis === 'x') this.panel.position.set(0, ph / 2, (dir * pw) / 2);
      else this.panel.position.set((dir * pw) / 2, ph / 2, 0);
      this.blown = false;
      this.game.world.addLosBlocker(this.panel);
      const lvl = this.game.world.level;
      if (lvl && !lvl.losBlockers.includes(this.panel)) lvl.losBlockers.push(this.panel);
    }
    this._open = false;
    this.angle = this.target = 0;
    this.mesh.rotation.y = 0;
    this.locked = this.initLocked;
    this.addCollider();
  }
}
