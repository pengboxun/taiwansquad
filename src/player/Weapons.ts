/**
 * Weapons: definitions, first-person viewmodels, hitscan/pellet firing, recoil,
 * spread, reload, switching, ADS, and customizable primary/secondary slots.
 * Owned by PlayerSystem.
 */
import { Euler, Group, MathUtils, MeshStandardMaterial, PointLight, Quaternion, Vector3, type Texture } from 'three';
import type { Game } from '../core/Game';
import type { HitTarget, NoiseKind } from '../types';
import {
  MAT,
  buildCarbine,
  buildDmr,
  buildHeavyPistol,
  buildMachinePistol,
  buildMinigun,
  buildPistol,
  buildShotgun,
  buildSmg,
  prepViewmodel,
  type WeaponModel,
} from './WeaponModels';
import type { Effects } from './Effects';
import type { PlayerSystem } from './PlayerSystem';

export type SecondaryWeaponId = 'pistol' | 'pistol_heavy' | 'machine_pistol';
export type PrimaryWeaponId = 'carbine' | 'smg' | 'shotgun' | 'dmr' | 'minigun';
export type WeaponId = SecondaryWeaponId | PrimaryWeaponId;
export type WeaponSlot = 'secondary' | 'primary';

export interface WeaponDef {
  id: WeaponId;
  slot: WeaponSlot;
  label: string;
  enName: string;
  tag: string;
  magSize: number;
  spareMags: number;
  auto: boolean;
  /** Seconds between shots. */
  interval: number;
  suppressed: boolean;
  noise: number;
  noiseKind: NoiseKind;
  /** Damage per pellet/round. */
  bodyDamage: number;
  headDamage: number;
  limbDamage: number;
  /** Number of pellets per shot (1 for normal firearms, 8 for shotgun). */
  pellets: number;
  /** Spread half-angles (radians). */
  hipSpread: number;
  adsSpread: number;
  moveSpread: number;
  bloomPerShot: number;
  recoilPitch: number;
  recoilYaw: number;
  reloadTime: number;
  adsFov: number;
  adsTime: number;
  hipPos: Vector3;
  hipRot: Euler;
  /** Distance of the weapon origin in front of the eye when aimed. */
  adsZ: number;
  /** Optional movement speed multiplier while holding this weapon (e.g. 0.8 for minigun). */
  moveMult?: number;
  /** If true, RMB braces at hip and pre-spins barrels instead of raising to eye level. */
  hipBrace?: boolean;
  /** UI stat bars (1..10). */
  stats: { dmg: number; rof: number; acc: number; stealth: number };
  build: () => WeaponModel;
}

export const SECONDARY_WEAPONS: SecondaryWeaponId[] = ['pistol', 'pistol_heavy', 'machine_pistol'];
export const PRIMARY_WEAPONS: PrimaryWeaponId[] = ['carbine', 'smg', 'shotgun', 'dmr', 'minigun'];

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  pistol: {
    id: 'pistol',
    slot: 'secondary',
    label: 'USP 滅音手槍',
    enName: 'USP-45 Suppressed',
    tag: 'SILENT · PRECISION',
    magSize: 12,
    spareMags: 3,
    auto: false,
    interval: 0.14,
    suppressed: true,
    noise: 8,
    noiseKind: 'suppressed',
    bodyDamage: 42,
    headDamage: 100,
    limbDamage: 26,
    pellets: 1,
    hipSpread: 0.02,
    adsSpread: 0.0022,
    moveSpread: 0.026,
    bloomPerShot: 0.011,
    recoilPitch: 0.032,
    recoilYaw: 0.009,
    reloadTime: 1.85,
    adsFov: 58,
    adsTime: 0.15,
    hipPos: new Vector3(0.115, -0.15, -0.43),
    hipRot: new Euler(0.03, 0.03, -0.04),
    adsZ: -0.53,
    stats: { dmg: 5, rof: 6, acc: 8, stealth: 10 },
    build: buildPistol,
  },
  pistol_heavy: {
    id: 'pistol_heavy',
    slot: 'secondary',
    label: 'Deagle .50 重型手槍',
    enName: 'Desert Eagle .50',
    tag: 'HIGH POWER · LOUD',
    magSize: 7,
    spareMags: 4,
    auto: false,
    interval: 0.28,
    suppressed: false,
    noise: 36,
    noiseKind: 'gunshot',
    bodyDamage: 68,
    headDamage: 130,
    limbDamage: 42,
    pellets: 1,
    hipSpread: 0.028,
    adsSpread: 0.0018,
    moveSpread: 0.034,
    bloomPerShot: 0.022,
    recoilPitch: 0.068,
    recoilYaw: 0.016,
    reloadTime: 2.1,
    adsFov: 56,
    adsTime: 0.18,
    hipPos: new Vector3(0.12, -0.155, -0.41),
    hipRot: new Euler(0.03, 0.03, -0.04),
    adsZ: -0.5,
    stats: { dmg: 9, rof: 4, acc: 8, stealth: 2 },
    build: buildHeavyPistol,
  },
  machine_pistol: {
    id: 'machine_pistol',
    slot: 'secondary',
    label: 'G18C 衝鋒手槍',
    enName: 'G18C Auto Pistol',
    tag: 'FULL-AUTO · CQB',
    magSize: 20,
    spareMags: 3,
    auto: true,
    interval: 60 / 980,
    suppressed: false,
    noise: 30,
    noiseKind: 'gunshot',
    bodyDamage: 28,
    headDamage: 100,
    limbDamage: 18,
    pellets: 1,
    hipSpread: 0.032,
    adsSpread: 0.008,
    moveSpread: 0.028,
    bloomPerShot: 0.01,
    recoilPitch: 0.02,
    recoilYaw: 0.014,
    reloadTime: 1.95,
    adsFov: 58,
    adsTime: 0.14,
    hipPos: new Vector3(0.115, -0.152, -0.42),
    hipRot: new Euler(0.03, 0.03, -0.04),
    adsZ: -0.49,
    stats: { dmg: 4, rof: 10, acc: 5, stealth: 3 },
    build: buildMachinePistol,
  },
  carbine: {
    id: 'carbine',
    slot: 'primary',
    label: 'MCX 卡賓槍',
    enName: 'SIG MCX 5.56',
    tag: 'BALANCED · FULL-AUTO',
    magSize: 30,
    spareMags: 3,
    auto: true,
    interval: 60 / 760,
    suppressed: false,
    noise: 40,
    noiseKind: 'gunshot',
    bodyDamage: 42,
    headDamage: 100,
    limbDamage: 26,
    pellets: 1,
    hipSpread: 0.028,
    adsSpread: 0.0015,
    moveSpread: 0.032,
    bloomPerShot: 0.006,
    recoilPitch: 0.016,
    recoilYaw: 0.007,
    reloadTime: 2.35,
    adsFov: 50,
    adsTime: 0.2,
    hipPos: new Vector3(0.15, -0.185, -0.36),
    hipRot: new Euler(0.0, 0.04, 0.0),
    adsZ: -0.2,
    stats: { dmg: 6, rof: 8, acc: 8, stealth: 2 },
    build: buildCarbine,
  },
  smg: {
    id: 'smg',
    slot: 'primary',
    label: 'MP5SD 滅音衝鋒槍',
    enName: 'MP5SD Suppressed',
    tag: 'STEALTH · RAPID',
    magSize: 30,
    spareMags: 3,
    auto: true,
    interval: 60 / 820,
    suppressed: true,
    noise: 10,
    noiseKind: 'suppressed',
    bodyDamage: 32,
    headDamage: 100,
    limbDamage: 20,
    pellets: 1,
    hipSpread: 0.022,
    adsSpread: 0.003,
    moveSpread: 0.022,
    bloomPerShot: 0.005,
    recoilPitch: 0.012,
    recoilYaw: 0.006,
    reloadTime: 2.1,
    adsFov: 53,
    adsTime: 0.16,
    hipPos: new Vector3(0.145, -0.18, -0.35),
    hipRot: new Euler(0.0, 0.04, 0.0),
    adsZ: -0.22,
    stats: { dmg: 5, rof: 9, acc: 7, stealth: 9 },
    build: buildSmg,
  },
  shotgun: {
    id: 'shotgun',
    slot: 'primary',
    label: 'M870 戰術霰彈槍',
    enName: 'M870 Breacher 12G',
    tag: 'DEVASTATING · BREACH',
    magSize: 6,
    spareMags: 4,
    auto: false,
    interval: 0.72,
    suppressed: false,
    noise: 46,
    noiseKind: 'gunshot',
    bodyDamage: 24, // ×8 pellets = 192 close range
    headDamage: 45,
    limbDamage: 16,
    pellets: 8,
    hipSpread: 0.058,
    adsSpread: 0.036,
    moveSpread: 0.015,
    bloomPerShot: 0.02,
    recoilPitch: 0.085,
    recoilYaw: 0.015,
    reloadTime: 2.6,
    adsFov: 55,
    adsTime: 0.21,
    hipPos: new Vector3(0.155, -0.185, -0.36),
    hipRot: new Euler(0.0, 0.04, 0.0),
    adsZ: -0.24,
    stats: { dmg: 10, rof: 3, acc: 4, stealth: 1 },
    build: buildShotgun,
  },
  dmr: {
    id: 'dmr',
    slot: 'primary',
    label: 'T91S 精準步槍',
    enName: 'T91S Marksman DMR',
    tag: 'LONG RANGE · LPVO',
    magSize: 15,
    spareMags: 3,
    auto: false,
    interval: 0.24,
    suppressed: false,
    noise: 44,
    noiseKind: 'gunshot',
    bodyDamage: 74,
    headDamage: 150,
    limbDamage: 44,
    pellets: 1,
    hipSpread: 0.036,
    adsSpread: 0.0005,
    moveSpread: 0.042,
    bloomPerShot: 0.014,
    recoilPitch: 0.042,
    recoilYaw: 0.008,
    reloadTime: 2.45,
    adsFov: 36,
    adsTime: 0.25,
    hipPos: new Vector3(0.155, -0.19, -0.36),
    hipRot: new Euler(0.0, 0.04, 0.0),
    adsZ: -0.19,
    stats: { dmg: 9, rof: 5, acc: 10, stealth: 2 },
    build: buildDmr,
  },
  minigun: {
    id: 'minigun',
    slot: 'primary',
    label: 'M134 火神機槍',
    enName: 'M134 Vulcan Minigun',
    tag: 'ROTARY · 1800 RPM',
    magSize: 200,
    spareMags: 1,
    auto: true,
    interval: 60 / 1800,
    suppressed: false,
    noise: 60,
    noiseKind: 'gunshot',
    bodyDamage: 26,
    headDamage: 72,
    limbDamage: 16,
    pellets: 1,
    hipSpread: 0.044,
    adsSpread: 0.018,
    moveSpread: 0.025,
    bloomPerShot: 0.0025,
    recoilPitch: 0.0085,
    recoilYaw: 0.0075,
    reloadTime: 3.6,
    adsFov: 60,
    adsTime: 0.28,
    hipPos: new Vector3(0.19, -0.25, -0.36),
    hipRot: new Euler(0.02, 0.05, 0.0),
    adsZ: -0.32,
    moveMult: 0.82,
    hipBrace: true,
    stats: { dmg: 9, rof: 10, acc: 5, stealth: 1 },
    build: buildMinigun,
  },
};

interface WeaponState {
  def: WeaponDef;
  model: WeaponModel;
  ammo: number;
  reserve: number;
}

const SWITCH_TIME = 0.45;
const _v = new Vector3();
const _v2 = new Vector3();
const _q = new Quaternion();

export class Weapons {
  readonly vmRoot = new Group(); // child of camera: sway / bob / recoil / reload
  readonly fill = new PointLight(0xdfe4f0, 2.2, 1.4, 2);
  readonly states: Record<WeaponSlot, WeaponState>;
  private holder: Record<WeaponSlot, Group>;
  equipped: Record<WeaponSlot, WeaponId> = { secondary: 'pistol', primary: 'carbine' };
  currentSlot: WeaponSlot = 'secondary';
  ads = 0; // 0..1 blend
  reloading = false;
  private reloadT = 0;
  private switching = false;
  private switchT = 0;
  private switchTo: WeaponSlot = 'secondary';
  private cooldown = 0;
  private bloom = 0;
  private kick = 0; // viewmodel kick 0..1+
  private slideT = 0;
  private swayX = 0;
  private swayY = 0;
  private tuck = 0;
  /** Minigun barrel spin speed 0..1. */
  spin = 0;
  /** Soldier modifiers applied from selected operator. */
  reloadMult = 1;
  recoilMult = 1;
  adsMult = 1;
  /** Seconds since last shot (for visibility). */
  sinceShot = 99;
  throwT = 1; // gear throw animation 0..1 (1 = idle)
  hidden = false;
  private baseFov: number;
  private modelCache = new Map<WeaponId, WeaponModel>();

  constructor(private game: Game, private player: PlayerSystem, private fx: Effects) {
    this.baseFov = game.camera.fov;
    this.vmRoot.name = 'viewmodel';
    game.camera.add(this.vmRoot);
    // Short-range fill so the viewmodel reads in the dark lane (≈ light bouncing
    // off the operator's kit). Range 1.4 m: barely touches the world.
    this.fill.position.set(-0.25, 0.3, 0.1);
    this.fill.castShadow = false;
    game.camera.add(this.fill);
    // Let viewmodel materials use the scene environment with their own (higher) intensity.
    const env = game.scene.environment as Texture | null;
    if (env) for (const m of Object.values(MAT)) if ((m as MeshStandardMaterial).isMeshStandardMaterial && !m.envMap) m.envMap = env;

    this.holder = { secondary: new Group(), primary: new Group() };
    this.vmRoot.add(this.holder.secondary, this.holder.primary);
    this.states = {
      secondary: this.makeState('pistol'),
      primary: this.makeState('carbine'),
    };
    this.holder.secondary.add(this.states.secondary.model.root);
    this.holder.primary.add(this.states.primary.model.root);
    this.applyVisibility();
  }

  private getOrBuildModel(id: WeaponId): WeaponModel {
    let m = this.modelCache.get(id);
    if (!m) {
      m = WEAPONS[id].build();
      prepViewmodel(m.root);
      this.modelCache.set(id, m);
    }
    return m;
  }

  private makeState(id: WeaponId): WeaponState {
    const def = WEAPONS[id];
    const model = this.getOrBuildModel(id);
    return { def, model, ammo: def.magSize, reserve: def.magSize * def.spareMags };
  }

  /** Equip customized secondary & primary weapons before deploying. */
  setLoadout(secondary: SecondaryWeaponId, primary: PrimaryWeaponId): void {
    this.equipped.secondary = WEAPONS[secondary] ? secondary : 'pistol';
    this.equipped.primary = WEAPONS[primary] ? primary : 'carbine';
    for (const slot of ['secondary', 'primary'] as WeaponSlot[]) {
      const id = this.equipped[slot];
      this.holder[slot].clear();
      this.states[slot] = this.makeState(id);
      this.holder[slot].add(this.states[slot].model.root);
    }
    this.applyVisibility();
  }

  get current(): WeaponId {
    return this.states[this.currentSlot].def.id;
  }
  get state(): WeaponState {
    return this.states[this.currentSlot];
  }
  get def(): WeaponDef {
    return this.state.def;
  }
  get busy(): boolean {
    return this.reloading || this.switching;
  }

  reset(): void {
    for (const slot of ['secondary', 'primary'] as WeaponSlot[]) {
      const s = this.states[slot];
      s.ammo = s.def.magSize;
      s.reserve = s.def.magSize * s.def.spareMags;
      s.model.mag.position.set(0, 0, 0);
    }
    // Start with primary if suppressed (e.g. MP5SD) or secondary if pistol is suppressed
    this.currentSlot = this.states.secondary.def.suppressed ? 'secondary' : 'primary';
    this.switchTo = this.currentSlot;
    this.ads = 0;
    this.reloading = this.switching = false;
    this.cooldown = this.bloom = this.kick = this.slideT = this.swayX = this.swayY = this.tuck = 0;
    this.throwT = 1;
    this.sinceShot = 99;
    this.hidden = false;
    this.applyVisibility();
    this.game.camera.fov = this.baseFov;
    this.game.camera.updateProjectionMatrix();
  }

  private applyVisibility() {
    this.holder.secondary.visible = !this.hidden && this.currentSlot === 'secondary';
    this.holder.primary.visible = !this.hidden && this.currentSlot === 'primary';
  }

  selectSlot(slot: WeaponSlot): void {
    if (this.switching ? this.switchTo === slot : this.currentSlot === slot) return;
    this.reloading = false;
    this.states[this.currentSlot].model.mag.position.set(0, 0, 0);
    this.switching = true;
    this.switchTo = slot;
    this.switchT = 0;
  }

  select(id: WeaponId): void {
    if (this.states.secondary.def.id === id) this.selectSlot('secondary');
    else if (this.states.primary.def.id === id) this.selectSlot('primary');
  }

  startReload(): boolean {
    const s = this.state;
    if (this.reloading || this.switching || s.ammo >= s.def.magSize || s.reserve <= 0) return false;
    this.reloading = true;
    this.reloadT = 0;
    this.game.events.emit('toast', { text: '換彈匣 Reloading', seconds: 0.8 });
    return true;
  }

  /** Current spread half-angle in radians. */
  spread(): number {
    const d = this.def;
    const p = this.player;
    let s = MathUtils.lerp(d.hipSpread, d.adsSpread, this.ads);
    s += d.moveSpread * Math.min(1, p.horizSpeed / 3.2) * (1 - 0.6 * this.ads);
    if (!p.body.grounded) s += 0.05;
    if (p.crouched) s *= 0.75;
    return s + this.bloom;
  }

  canFire(): boolean {
    const p = this.player;
    return !this.busy && !p.sprinting && this.cooldown <= 0 && p.alive && !p.gearBusy() && this.throwT >= 1 && this.tuck < 0.78;
  }

  /** Fire one round (or full shotgun shell). Returns false if not possible. */
  fire(): boolean {
    if (!this.canFire()) return false;
    const s = this.state;
    const d = s.def;
    if (s.ammo <= 0) {
      this.cooldown = 0.25;
      if (!this.startReload()) this.game.events.emit('toast', { text: '沒子彈 Out of ammo', seconds: 1 });
      return false;
    }
    s.ammo--;
    this.cooldown = d.interval;
    this.sinceShot = 0;
    const game = this.game;
    const cam = game.camera;
    const eye = cam.getWorldPosition(new Vector3());
    const fwd = cam.getWorldDirection(new Vector3());
    const right = _v.set(1, 0, 0).applyQuaternion(cam.getWorldQuaternion(_q));
    const up = _v2.set(0, 1, 0).applyQuaternion(_q);

    // Clamp shot origin against walls between capsule center and leaned eye
    const bodyEye = new Vector3(this.player.pos.x, eye.y, this.player.pos.z);
    const bodyWall = game.world.raycastBlockers(bodyEye, eye);
    const shotOrigin = bodyWall ? bodyEye.clone().lerp(bodyWall.point, 0.85) : eye;

    game.events.emit('shot', { from: shotOrigin.clone(), dir: fwd.clone(), shooter: 'player', weapon: d.id, suppressed: d.suppressed });
    game.events.emit('noise', { pos: shotOrigin.clone(), radius: d.noise, source: 'player', kind: d.noiseKind });

    const sp = this.spread();
    const pellets = d.pellets;
    let breachedDoorId: string | null = null;

    for (let pi = 0; pi < pellets; pi++) {
      const r = sp * Math.sqrt(Math.random());
      const a = Math.random() * Math.PI * 2;
      const dir = fwd
        .clone()
        .addScaledVector(right, Math.cos(a) * Math.tan(r))
        .addScaledVector(up, Math.sin(a) * Math.tan(r))
        .normalize();

      const hit = game.physics.raycast(shotOrigin, dir, 250, {
        exclude: this.player.body.collider,
        filter: (_t, c) => !this.player.isOwnProjectile(c),
      });
      const endPt = hit ? hit.point : shotOrigin.clone().addScaledVector(dir, 250);
      const wallHit = game.world.raycastBlockers(shotOrigin, endPt);

      if (wallHit && (!hit || wallHit.distance < hit.distance - 0.02)) {
        const nrm = dir.clone().negate();
        if (pi < 3) {
          this.fx.decal(wallHit.point, nrm);
          this.fx.sparksAt(wallHit.point, nrm, d.suppressed ? 4 : 6);
        }
        if (pi === 0) game.events.emit('noise', { pos: wallHit.point.clone(), radius: 3, source: 'player', kind: 'impact' });
        game.events.emit('hit', { target: { kind: 'world', object: wallHit.object }, damage: 0, point: wallHit.point.clone(), normal: nrm, shooter: 'player' });
      } else if (hit) {
        let target: HitTarget;
        let damage = 0;
        const tag = hit.tag;
        if (tag?.kind === 'enemy') {
          const part = tag.part ?? 'body';
          target = { kind: 'enemy', id: tag.id, part };
          damage = part === 'head' ? d.headDamage : part === 'limb' ? d.limbDamage : d.bodyDamage;
        } else if (tag?.kind === 'hostage') {
          target = { kind: 'hostage' };
          damage = d.bodyDamage;
        } else if (tag?.kind === 'player') {
          target = { kind: 'player' };
          damage = 0;
        } else {
          const door = tag?.kind === 'door' ? game.world.level?.doors.find((x) => x.id === tag.id) : undefined;
          // Shotgun point-blank door breach!
          if (d.id === 'shotgun' && door && !door.isOpen && door.breachable && hit.distance < 2.4 && breachedDoorId !== door.id) {
            breachedDoorId = door.id;
            door.open('breach');
            game.events.emit('toast', { text: '霰彈破門 Shotgun breach!', seconds: 1.5 });
          }
          target = door ? { kind: 'world', object: door.mesh } : { kind: 'world' };
          if (pi < 3) {
            this.fx.decal(hit.point, hit.normal);
            this.fx.sparksAt(hit.point, hit.normal, d.suppressed ? 4 : 7);
          }
          if (pi === 0) game.events.emit('noise', { pos: hit.point.clone(), radius: 3, source: 'player', kind: 'impact' });
        }
        game.events.emit('hit', { target, damage, point: hit.point.clone(), normal: hit.normal.clone(), shooter: 'player' });
      }
    }

    // recoil + effects
    const adsK = 1 - 0.35 * this.ads;
    const crouchK = this.player.crouched ? 0.8 : 1;
    const recK = adsK * crouchK * this.recoilMult;
    this.player.addRecoil(d.recoilPitch * recK * (0.85 + Math.random() * 0.3), (Math.random() - 0.35) * 2 * d.recoilYaw * recK);
    this.bloom = Math.min(0.06, this.bloom + d.bloomPerShot * (1 - 0.5 * this.ads));
    this.kick = Math.min(1.8, this.kick + (d.id === 'shotgun' ? 1.6 : 1));
    this.slideT = 1;
    const muzzle = s.model.muzzle;
    this.vmRoot.updateWorldMatrix(true, true);
    const wm = muzzle.getWorldPosition(new Vector3());
    const lm = cam.worldToLocal(wm.clone());
    this.fx.muzzleFlash(lm, wm, d.suppressed);
    return true;
  }

  /** Per-frame. `active` = playing & alive. */
  update(dt: number, active: boolean): void {
    const input = this.game.input;
    const p = this.player;
    this.cooldown -= dt;
    this.sinceShot += dt;
    this.bloom *= Math.exp(-dt * 5);

    const isMini = this.def.id === 'minigun';
    if (active) {
      // switching: 1 = secondary, 2 = primary, wheel = toggle
      if (input.pressed('Digit1')) this.selectSlot('secondary');
      if (input.pressed('Digit2')) this.selectSlot('primary');
      if (input.wheel !== 0) {
        const cur = this.switching ? this.switchTo : this.currentSlot;
        this.selectSlot(cur === 'secondary' ? 'primary' : 'secondary');
      }
      if (input.justPressed('reload')) this.startReload();
      // Minigun spin-up: holding LMB or RMB spins the 6-barrel cluster up; fires once spun up.
      if (isMini) {
        const wantSpin = (input.down('fire') || input.down('aim')) && !this.busy && !p.sprinting && this.state.ammo > 0;
        this.spin = MathUtils.clamp(this.spin + (wantSpin ? dt / 0.42 : -dt / 0.75), 0, 1);
        if (input.down('fire') && this.spin >= 0.72) this.fire();
      } else {
        this.spin = Math.max(0, this.spin - dt * 2);
        const wantFire = this.def.auto ? input.down('fire') : input.justPressed('fire');
        if (wantFire) this.fire();
      }
    } else {
      this.spin = Math.max(0, this.spin - dt * 1.6);
    }

    // reload progress
    const s = this.state;
    if (this.reloading) {
      this.reloadT += dt / (s.def.reloadTime * this.reloadMult);
      if (this.reloadT >= 1) {
        const need = s.def.magSize - s.ammo;
        const take = Math.min(need, s.reserve);
        s.ammo += take;
        s.reserve -= take;
        this.reloading = false;
      }
    }
    // switch progress
    let switchDip = 0;
    if (this.switching) {
      this.switchT += dt;
      const half = SWITCH_TIME / 2;
      if (this.switchT >= half && this.currentSlot !== this.switchTo) {
        this.currentSlot = this.switchTo;
        this.spin = 0;
        this.applyVisibility();
      }
      switchDip = this.switchT < half ? this.switchT / half : 1 - (this.switchT - half) / half;
      if (this.switchT >= SWITCH_TIME) {
        this.switching = false;
        switchDip = 0;
      }
    }

    // ADS (or hip brace for minigun)
    const wantAds = active && input.down('aim') && !p.sprinting && !this.busy && this.throwT >= 1 && this.tuck < 0.65;
    this.ads = MathUtils.clamp(this.ads + (wantAds ? 1 : -1) * (dt / (this.def.adsTime * this.adsMult)), 0, 1);
    const adsE = this.ads * this.ads * (3 - 2 * this.ads); // smoothstep
    const cam = this.game.camera;
    const fov = MathUtils.lerp(this.baseFov, this.def.adsFov, adsE);
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }

    // Cleaner wall tuck: shorter probe (0.58 m) + lower-right dip so it never covers the crosshair in doorways
    let tuckT = 0;
    const fwd = cam.getWorldDirection(_v);
    const eye = cam.getWorldPosition(_v2);
    const h = this.game.physics.raycast(eye, fwd, 0.58, {
      exclude: p.body.collider,
      filter: (t, c) => !p.isOwnProjectile(c) && (!t || t.kind === 'world' || t.kind === 'door'),
    });
    if (h) tuckT = MathUtils.clamp(1 - (h.distance - 0.25) / 0.33, 0, 1);
    this.tuck = MathUtils.damp(this.tuck, tuckT, 14, dt);

    // sway from mouse, bob from stride
    if (active) {
      this.swayX = MathUtils.clamp(this.swayX - input.mouseDX * 0.00025, -0.03, 0.03);
      this.swayY = MathUtils.clamp(this.swayY + input.mouseDY * 0.00025, -0.03, 0.03);
    }
    this.swayX = MathUtils.damp(this.swayX, 0, 7, dt);
    this.swayY = MathUtils.damp(this.swayY, 0, 7, dt);
    this.kick = MathUtils.damp(this.kick, 0, 16, dt);
    this.slideT = MathUtils.damp(this.slideT, 0, d_slideRate(this.def.id), dt);

    // compose viewmodel transform
    const d = this.def;
    const m = s.model;
    const hold = this.holder[this.currentSlot];
    const adsPos = d.hipBrace
      ? _v.set(d.hipPos.x - 0.055, d.hipPos.y + 0.035, d.adsZ)
      : _v.set(0, -m.sightHeight, d.adsZ);
    hold.position.lerpVectors(d.hipPos, adsPos, adsE);
    hold.rotation.set(d.hipRot.x * (1 - adsE), d.hipRot.y * (1 - adsE), d.hipRot.z * (1 - adsE));

    const bobAmp = (1 - 0.8 * adsE) * Math.min(1, p.horizSpeed / 3.2) * (p.sprinting ? 1.8 : 1);
    const ph = p.stridePhase;
    const vm = this.vmRoot;
    const vib = isMini && this.spin > 0.2 ? (Math.random() - 0.5) * 0.0035 * this.spin : 0;
    vm.position.set(
      this.swayX * (1 - 0.7 * adsE) + Math.sin(ph) * 0.006 * bobAmp + vib,
      this.swayY * (1 - 0.7 * adsE) - Math.abs(Math.cos(ph)) * 0.006 * bobAmp + p.landDip * 0.25 + vib,
      this.kick * (0.022 + 0.01 * (1 - adsE)),
    );
    vm.rotation.set(this.kick * (0.06 - 0.03 * adsE) + this.swayY * 0.5, this.swayX * 0.8, -this.swayX * 0.6 - p.lean * 0.08);
    // sprint pose
    p.sprintBlend = MathUtils.damp(p.sprintBlend, p.sprinting ? 1 : 0, 8, dt);
    vm.position.x += p.sprintBlend * 0.03;
    vm.position.y -= p.sprintBlend * 0.03;
    vm.rotation.x -= p.sprintBlend * 0.25;
    vm.rotation.y += p.sprintBlend * 0.55;
    // cleaner low-ready wall tuck (drops down-right out of the crosshair)
    vm.position.z += this.tuck * 0.14;
    vm.position.y -= this.tuck * 0.11;
    vm.position.x += this.tuck * 0.05;
    vm.rotation.x -= this.tuck * 0.42;
    vm.rotation.y += this.tuck * 0.38;
    // reload anim
    if (this.reloading) {
      const t = this.reloadT;
      const env = Math.sin(Math.PI * MathUtils.clamp(t * 1.1, 0, 1));
      vm.position.y -= env * 0.05;
      vm.rotation.z += env * 0.45;
      vm.rotation.x += env * 0.18;
      const magDrop = t < 0.2 ? 0 : t < 0.45 ? (t - 0.2) / 0.25 : t < 0.55 ? 1 : t < 0.8 ? 1 - (t - 0.55) / 0.25 : 0;
      m.mag.position.set(0, -magDrop * 0.18, magDrop * 0.02);
    } else m.mag.position.set(0, 0, 0);
    // switch / throw dips
    const dip = Math.max(switchDip, this.throwT < 1 ? Math.sin(Math.PI * this.throwT) : 0, p.deathT);
    vm.position.y -= dip * 0.22;
    vm.rotation.x -= dip * 0.7;
    if (this.throwT < 1) this.throwT = Math.min(1, this.throwT + dt / 0.6);

    // slide / bolt / shotgun pump / minigun barrel rotation
    const slideDist = d.id === 'shotgun' ? 0.07 : d.slot === 'secondary' ? 0.022 : 0.014;
    m.slide.position.z = this.slideT * slideDist;
    if (m.spinner) m.spinner.rotation.z += dt * this.spin * 38;
    this.hidden = p.deathT >= 1;
    this.applyVisibility();
  }

  dispose(): void {
    this.vmRoot.removeFromParent();
    this.fill.removeFromParent();
  }
}

function d_slideRate(id: WeaponId): number {
  return id === 'shotgun' ? 8 : 28;
}
