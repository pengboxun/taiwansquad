/**
 * Tactical gear + door interaction: flashbangs (Rapier dynamic ball, fuse),
 * breach charge (plant/detonate), lockpick (hold), plain door opening, and
 * the `interactPrompt` text. Owned by PlayerSystem.
 */
import { Group, MathUtils, Vector3 } from 'three';
import type { Collider, RigidBody } from '../core/Physics';
import type { Game } from '../core/Game';
import type { Door, GearType } from '../types';
import { buildBreachCharge, buildFlashbang } from './WeaponModels';
import type { Effects } from './Effects';
import type { PlayerSystem } from './PlayerSystem';

export const GEAR_CYCLE: GearType[] = ['flashbang', 'breachCharge', 'lockpick', 'medkit'];
export const GEAR_START: Record<GearType, number> = {
  flashbang: 2,
  breachCharge: 1,
  lockpick: 1, // tool, not consumed
  optiwand: 0,
  zipties: 0,
  medkit: 1,
};
const GEAR_LABEL: Record<GearType, string> = {
  flashbang: '閃光彈 Flashbang',
  breachCharge: '破門炸藥 Breach charge',
  lockpick: '開鎖工具 Lockpick',
  optiwand: '光纖鏡 Optiwand',
  zipties: '束帶 Zip ties',
  medkit: '急救包 Medkit',
};

const FUSE = 1.5;
const DEFAULT_LOCKPICK_TIME = 4;
const BREACH_AUTO = 3;
const DOOR_RANGE = 1.6;
// Collision groups: player capsule in bit 2, thrown gear in bit 1 and never collides with the player.
export const GROUP_PLAYER = (0x0004 << 16) | 0xffff;
const GROUP_GEAR = (0x0002 << 16) | (0xffff & ~0x0004);

interface Grenade {
  body: RigidBody;
  collider: Collider;
  mesh: Group;
  fuse: number;
}

interface Planted {
  door: Door;
  mesh: Group;
  t: number;
  /** Horizontal unit vector pointing from the door to the side the charge is on. */
  side: Vector3;
}

export class Gear {
  private startCounts: Record<GearType, number> = { ...GEAR_START };
  lockpickTime = DEFAULT_LOCKPICK_TIME;
  counts: Record<GearType, number> = { ...GEAR_START };
  selected: GearType = 'flashbang';
  private grenades: Grenade[] = [];
  private planted: Planted | null = null;
  /** Lockpicking in progress. */
  private pick: { door: Door; t: number; key: string; start: Vector3 } | null = null;
  /** Key held for an E-interaction: suppress lean-right until released. */
  eConsumed = false;
  private prompt: string | null = null;
  /** Self-flash: current level (0..1) and hold time remaining. */
  flash = 0;
  private flashHold = 0;
  private tmp = new Vector3();

  constructor(private game: Game, private player: PlayerSystem, private fx: Effects) {}

  setLoadout(counts: Partial<Record<GearType, number>>, lockpickTime = DEFAULT_LOCKPICK_TIME): void {
    this.startCounts = {
      ...GEAR_START,
      flashbang: counts.flashbang ?? GEAR_START.flashbang,
      breachCharge: counts.breachCharge ?? GEAR_START.breachCharge,
      medkit: counts.medkit ?? GEAR_START.medkit,
      lockpick: 1,
    };
    this.lockpickTime = lockpickTime;
  }

  get busy(): boolean {
    return this.pick !== null;
  }

  isOwnProjectile(c: Collider): boolean {
    for (const g of this.grenades) if (g.collider.handle === c.handle) return true;
    return false;
  }

  reset(): void {
    this.counts = { ...this.startCounts };
    this.selected = this.counts.flashbang > 0 ? 'flashbang' : this.counts.breachCharge > 0 ? 'breachCharge' : 'lockpick';
    for (const g of this.grenades) this.removeGrenade(g);
    this.grenades = [];
    if (this.planted) this.planted.mesh.removeFromParent();
    this.planted = null;
    this.pick = null;
    this.eConsumed = false;
    this.flash = this.flashHold = 0;
    this.setPrompt(null);
  }

  private setPrompt(text: string | null): void {
    if (text === this.prompt) return;
    this.prompt = text;
    this.game.events.emit('interactPrompt', { text });
  }

  select(t: GearType): void {
    this.selected = t;
    this.game.events.emit('toast', { text: `${GEAR_LABEL[t]} ×${t === 'lockpick' ? '∞' : this.counts[t]}`, seconds: 1.2 });
  }

  /** Closest closed door within range that the player faces. */
  findDoor(): Door | null {
    const level = this.game.world.level;
    if (!level) return null;
    const p = this.player;
    const eye = p.eye;
    const look = p.handle.getLookDir!(this.tmp);
    const lx = look.x, lz = look.z;
    const ll = Math.hypot(lx, lz) || 1;
    let best: Door | null = null;
    let bestD = Infinity;
    for (const d of level.doors) {
      if (d.isOpen) continue;
      const dx = d.pos.x - p.pos.x, dz = d.pos.z - p.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > DOOR_RANGE || Math.abs(d.pos.y - (eye.y - 0.6)) > 1.6) continue;
      const facing = dist < 0.5 ? 1 : (dx * lx + dz * lz) / (dist * ll);
      if (facing < 0.45) continue;
      if (dist < bestD) {
        bestD = dist;
        best = d;
      }
    }
    return best;
  }

  /** Per frame (all states). `active` = playing & alive. */
  update(dt: number, active: boolean): void {
    const input = this.game.input;
    const playing = this.game.state === 'playing';

    // --- thrown grenades & planted charge advance only while playing -------
    if (playing) {
      for (const g of [...this.grenades]) {
        g.fuse -= dt;
        if (g.fuse <= 0) this.detonateFlash(g);
      }
      if (this.planted) {
        this.planted.t += dt;
        if (this.planted.t >= BREACH_AUTO) this.detonateBreach();
      }
    }
    for (const g of this.grenades) {
      const t = g.body.translation();
      const r = g.body.rotation();
      g.mesh.position.set(t.x, t.y, t.z);
      g.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }

    // --- self-flash decay -------------------------------------------------
    if (this.flashHold > 0) this.flashHold -= dt;
    else this.flash = Math.max(0, this.flash - dt / 2.2);

    if (!active) {
      this.pick = null;
      if (!playing) return;
      this.setPrompt(null);
      return;
    }

    // --- gear selection ------------------------------------------------------
    if (input.pressed('KeyG')) {
      const i = GEAR_CYCLE.indexOf(this.selected);
      this.select(GEAR_CYCLE[(i + 1) % GEAR_CYCLE.length]);
    }
    if (input.pressed('Digit3')) this.select('flashbang');
    if (input.pressed('Digit4')) this.select('breachCharge');
    if (input.pressed('Digit5')) this.select('lockpick');
    if (input.pressed('Digit6')) this.select('medkit');
    if (input.pressed('KeyH')) this.useMedkit();

    if (input.released('KeyE')) this.eConsumed = false;

    // --- lockpicking in progress -------------------------------------------
    if (this.pick) {
      const pk = this.pick;
      const moved = this.player.pos.distanceTo(pk.start) > 0.12 || this.player.wishing;
      if (!input.isDown(pk.key) || moved || pk.door.isOpen) {
        this.pick = null;
        if (!pk.door.isOpen) this.game.events.emit('toast', { text: '撬鎖中斷 Lockpick interrupted', seconds: 1 });
      } else {
        pk.t += dt;
        if (pk.t >= this.lockpickTime) {
          this.pick = null;
          pk.door.open('lockpick');
        } else {
          const pct = Math.floor((pk.t / this.lockpickTime) * 20) * 5;
          this.setPrompt(`[Hold ${pk.key === 'KeyF' ? 'F' : 'E'}] 撬鎖中 Lockpicking… ${pct}%`);
          return;
        }
      }
    }

    // --- hostage: highest-priority interaction. E or F frees; the press is consumed
    // here so it never also throws gear, opens a door or starts a lean.
    const hostage = this.game.world.hostage;
    if (hostage?.canFree?.(this.player.pos)) {
      const e = input.pressed('KeyE');
      if (e || input.justPressed('interact')) {
        if (e) this.eConsumed = true;
        hostage.free?.();
        this.setPrompt(null);
        return;
      }
      this.setPrompt('[E] 解救人質 Free hostage');
      return;
    }

    const door = this.findDoor();
    const canBreach = !!door && door.breachable && this.counts.breachCharge > 0 && !this.planted;
    const eAction: 'open' | 'lockpick' | null = !door ? null : !door.locked ? 'open' : !door.breachable ? 'lockpick' : null;

    // --- E: open / lockpick (takes priority over lean-right when available) -
    if (input.pressed('KeyE') && eAction) {
      this.eConsumed = true;
      if (eAction === 'open') door!.open('open');
      else return this.startPick(door!, 'KeyE');
    }

    // --- F: context action -------------------------------------------------
    if (input.justPressed('interact')) {
      if (this.planted) this.detonateBreach();
      else if (canBreach) this.plant(door!);
      else if (eAction === 'open') door!.open('open');
      else if (eAction === 'lockpick') return this.startPick(door!, 'KeyF');
      else this.useSelected();
    }

    // --- prompt -------------------------------------------------------------
    let text: string | null = null;
    if (this.planted) text = '[F] 引爆 Detonate (退後 Stand clear!)';
    else if (door) {
      const parts: string[] = [];
      if (eAction === 'open') parts.push('[E] 開門 Open door');
      if (eAction === 'lockpick') parts.push(`[Hold E] 撬鎖 Lockpick (${this.lockpickTime.toFixed(1)}s)`);
      if (canBreach) parts.push('[F] 安裝炸藥 Plant breach');
      if (!parts.length) parts.push(door.locked ? '上鎖 Locked' : '');
      text = parts.join('  ·  ') || null;
    }
    this.setPrompt(text);
  }

  private startPick(door: Door, key: string): void {
    this.pick = { door, t: 0, key, start: this.player.pos.clone() };
    this.game.events.emit('gearUsed', { type: 'lockpick', pos: door.pos.clone() });
    this.setPrompt(`[Hold ${key === 'KeyF' ? 'F' : 'E'}] 撬鎖中 Lockpicking… 0%`);
  }

  private useSelected(): void {
    switch (this.selected) {
      case 'flashbang':
        this.throwFlashbang();
        break;
      case 'breachCharge':
        this.game.events.emit('toast', { text: this.counts.breachCharge > 0 ? '需要可爆破的門 Need a breachable door' : '沒有炸藥 No charges left', seconds: 1.2 });
        break;
      case 'lockpick':
        this.game.events.emit('toast', { text: '需要上鎖的門 Need a locked door', seconds: 1.2 });
        break;
      case 'medkit':
        this.useMedkit();
        break;
      default:
        break;
    }
  }

  useMedkit(): boolean {
    if (this.counts.medkit <= 0) {
      this.game.events.emit('toast', { text: '沒有急救包 No medkits left', seconds: 1.2 });
      return false;
    }
    if (this.player.hp >= this.player.maxHp) {
      this.game.events.emit('toast', { text: '生命值已滿 Already at full health', seconds: 1.1 });
      return false;
    }
    this.counts.medkit--;
    this.player.heal(55);
    this.player.weapons.throwT = 0;
    this.game.events.emit('gearUsed', { type: 'medkit', pos: this.player.pos.clone() });
    this.game.events.emit('toast', { text: `急救完成 Healed (+55 HP)`, seconds: 1.5 });
    return true;
  }

  // ---------------------------------------------------------------- flashbang
  throwFlashbang(): boolean {
    if (this.counts.flashbang <= 0) {
      this.game.events.emit('toast', { text: '沒有閃光彈 No flashbangs left', seconds: 1.2 });
      return false;
    }
    const w = this.player.weapons;
    if (w.throwT < 1 || this.player.sprinting) return false;
    this.counts.flashbang--;
    w.throwT = 0;
    const R = this.game.physics.R;
    const cam = this.game.camera;
    const look = cam.getWorldDirection(new Vector3());
    const right = new Vector3().crossVectors(look, new Vector3(0, 1, 0)).normalize();
    const start = cam.getWorldPosition(new Vector3()).addScaledVector(look, 0.35).addScaledVector(right, 0.12).add(new Vector3(0, -0.12, 0));
    // keep the spawn point out of walls
    const eye = cam.getWorldPosition(new Vector3());
    const block = this.game.physics.raycast(eye, start.clone().sub(eye), start.distanceTo(eye) + 0.05, { exclude: this.player.body.collider });
    if (block) start.copy(eye).addScaledVector(start.clone().sub(eye).normalize(), Math.max(0, block.distance - 0.08));
    const vel = look.clone().multiplyScalar(12).add(new Vector3(0, 2.2, 0)).addScaledVector(this.player.velocity, 0.8);
    const body = this.game.physics.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(start.x, start.y, start.z)
        .setLinvel(vel.x, vel.y, vel.z)
        .setAngvel({ x: Math.random() * 10 - 5, y: Math.random() * 10 - 5, z: Math.random() * 10 - 5 })
        .setLinearDamping(0.05)
        .setAngularDamping(1.5)
        .setCcdEnabled(true),
    );
    const collider = this.game.physics.world.createCollider(
      R.ColliderDesc.ball(0.035).setRestitution(0.35).setFriction(0.9).setDensity(3.5).setCollisionGroups(GROUP_GEAR),
      body,
    );
    const mesh = buildFlashbang();
    mesh.traverse((o) => (o.castShadow = true));
    mesh.position.copy(start);
    this.game.scene.add(mesh);
    this.grenades.push({ body, collider, mesh, fuse: FUSE });
    this.game.events.emit('noise', { pos: start.clone(), radius: 2, source: 'player', kind: 'other' });
    return true;
  }

  private removeGrenade(g: Grenade): void {
    g.mesh.removeFromParent();
    this.game.physics.world.removeRigidBody(g.body);
  }

  private detonateFlash(g: Grenade): void {
    const t = g.body.translation();
    const pos = new Vector3(t.x, t.y, t.z);
    this.removeGrenade(g);
    this.grenades.splice(this.grenades.indexOf(g), 1);
    this.fx.explosionLight(pos.clone().add(new Vector3(0, 0.15, 0)), 900, 0.35);
    this.fx.sparksAt(pos, new Vector3(0, 1, 0), 24);
    this.game.events.emit('gearUsed', { type: 'flashbang', pos: pos.clone() });
    this.game.events.emit('noise', { pos: pos.clone(), radius: 25, source: 'player', kind: 'flashbang' });

    // self-flash
    const p = this.player;
    if (!p.alive) return;
    const eye = this.game.camera.getWorldPosition(new Vector3());
    const probe = pos.clone().add(new Vector3(0, 0.1, 0));
    const dist = eye.distanceTo(probe);
    const los = this.game.world.raycastLOS(eye, probe);
    let amount = 0;
    if (los) {
      const look = this.game.camera.getWorldDirection(new Vector3());
      const facing = look.dot(probe.clone().sub(eye).normalize());
      const f = MathUtils.smoothstep(facing, -0.1, 0.75);
      const fall = MathUtils.clamp(1 - (dist - 3) / 17, 0, 1);
      amount = Math.max(f * fall, dist < 5 ? 0.3 : 0);
    } else if (dist < 4) amount = 0.2;
    if (amount > 0.05) {
      this.flash = Math.max(this.flash, Math.min(1, amount * 1.1));
      this.flashHold = Math.max(this.flashHold, amount * 2.5);
      p.shake(0.6 * amount);
    }
    if (dist < 8) p.shake(0.3 * (1 - dist / 8));
  }

  // ------------------------------------------------------------- breach charge
  private plant(door: Door): void {
    const side = new Vector3(this.player.pos.x - door.pos.x, 0, this.player.pos.z - door.pos.z);
    if (side.lengthSq() < 1e-4) side.set(0, 0, 1);
    side.normalize();
    const mesh = buildBreachCharge();
    mesh.position.copy(door.pos).addScaledVector(side, 0.06);
    mesh.position.y = Math.max(door.pos.y, this.player.pos.y + 1.0);
    mesh.rotation.y = Math.atan2(side.x, side.z);
    this.game.scene.add(mesh);
    this.counts.breachCharge--;
    this.planted = { door, mesh, t: 0, side };
    this.player.weapons.throwT = 0;
    this.game.events.emit('toast', { text: '炸藥已安裝 — F 引爆 Charge set — F to detonate', seconds: 2 });
  }

  private detonateBreach(): void {
    const pl = this.planted;
    if (!pl) return;
    this.planted = null;
    pl.mesh.removeFromParent();
    const pos = pl.mesh.position.clone();
    pl.door.open('breach');
    this.fx.explosionLight(pos, 900, 0.55, 0xffb866);
    this.fx.sparksAt(pos, pl.side.clone().negate(), 56);
    this.fx.sparksAt(pos, pl.side, 28);
    this.game.events.emit('gearUsed', { type: 'breachCharge', pos: pos.clone() });

    // Directional lethal blast: devastating cone on the far side of the door,
    // plus close-range overpressure on the near side. Blocked by solid walls.
    const dp = pl.door.pos;
    const farOrigin = dp.clone().addScaledVector(pl.side, -0.25).setY(dp.y + 0.15);
    const nearOrigin = dp.clone().addScaledVector(pl.side, 0.25).setY(dp.y + 0.15);
    const farSide = (v: Vector3) => (v.x - dp.x) * pl.side.x + (v.z - dp.z) * pl.side.z < 0.15;
    let breachKills = 0;

    for (const e of this.game.world.enemies.values()) {
      if (!e.alive || Math.abs(e.pos.y - (dp.y - 1.0)) > 2.6) continue;
      const d = Math.hypot(e.pos.x - dp.x, e.pos.z - dp.z);
      const isFar = farSide(e.pos);
      const maxR = isFar ? 5.2 : 2.2;
      if (d > maxR) continue;
      const chest = e.pos.clone().setY(e.pos.y + 1.15);
      const origin = isFar ? farOrigin : nearOrigin;
      if (!this.game.world.raycastLOS(origin, chest)) continue;
      // Guaranteed kill within ~3.5m on far side (185 -> 55), lethal close on near side (130 -> 40)
      const damage = isFar
        ? Math.round(MathUtils.lerp(185, 55, d / maxR))
        : Math.round(MathUtils.lerp(130, 40, d / maxR));
      const wasAlive = e.alive;
      this.game.events.emit('hit', {
        target: { kind: 'enemy', id: e.id, part: 'body' },
        damage,
        point: chest,
        shooter: 'player',
      });
      if (wasAlive && !e.alive) breachKills++;
    }
    if (breachKills > 0) {
      this.game.events.emit('toast', {
        text: `爆破擊殺 ×${breachKills} Breach kill${breachKills > 1 ? 's' : ''}`,
        seconds: 2.2,
      });
    }

    // Hostage can also be injured if right behind a breached door
    const h = this.game.world.hostage;
    if (h && h.state !== 'dead' && Math.abs(h.pos.y - (dp.y - 1.0)) <= 2.6) {
      const hd = Math.hypot(h.pos.x - dp.x, h.pos.z - dp.z);
      if (hd < 3.5 && farSide(h.pos)) {
        const hc = h.pos.clone().setY(h.pos.y + 1.0);
        if (this.game.world.raycastLOS(farOrigin, hc)) {
          this.game.events.emit('hit', { target: { kind: 'hostage' }, damage: Math.round(MathUtils.lerp(140, 40, hd / 3.5)), point: hc, shooter: 'player' });
        }
      }
    }

    // Player blast damage (stay clear of the blast!)
    const p = this.player;
    if (p.alive && Math.abs(p.pos.y - (dp.y - 1.0)) <= 2.6) {
      const d = Math.hypot(p.pos.x - dp.x, p.pos.z - dp.z);
      const isFar = farSide(p.pos);
      if (isFar && d < 4.5 && this.game.world.raycastLOS(farOrigin, p.eye)) {
        this.game.events.emit('hit', { target: { kind: 'player' }, damage: Math.round(MathUtils.lerp(130, 35, d / 4.5)), point: p.pos.clone(), shooter: 'player' });
      } else if (!isFar && d < 1.5 && this.game.world.raycastLOS(nearOrigin, p.eye)) {
        this.game.events.emit('hit', { target: { kind: 'player' }, damage: Math.round(MathUtils.lerp(55, 18, d / 1.5)), point: p.pos.clone(), shooter: 'player' });
      }
    }
    const pd = p.pos.distanceTo(dp);
    if (pd < 10) p.shake(1.1 * (1 - pd / 10));
  }

  /** HUD helper: 0..1 lockpick progress or null. */
  get pickProgress(): number | null {
    return this.pick ? this.pick.t / this.lockpickTime : null;
  }

  dispose(): void {
    this.reset();
  }
}
