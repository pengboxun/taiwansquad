/**
 * Weapons: definitions, first-person viewmodel, hitscan firing, recoil,
 * spread, reload, switching, ADS. Owned by PlayerSystem.
 */
import { Euler, Group, MathUtils, MeshStandardMaterial, PointLight, Quaternion, Vector3, type Texture } from 'three';
import type { Game } from '../core/Game';
import type { HitTarget, NoiseKind } from '../types';
import { MAT, buildCarbine, buildPistol, prepViewmodel, type WeaponModel } from './WeaponModels';
import type { Effects } from './Effects';
import type { PlayerSystem } from './PlayerSystem';

export type WeaponId = 'pistol' | 'carbine';

export interface WeaponDef {
  id: WeaponId;
  label: string;
  magSize: number;
  spareMags: number;
  auto: boolean;
  /** Seconds between shots. */
  interval: number;
  suppressed: boolean;
  noise: number;
  noiseKind: NoiseKind;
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
  build: () => WeaponModel;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  pistol: {
    id: 'pistol',
    label: 'USP 滅音手槍',
    magSize: 12,
    spareMags: 3,
    auto: false,
    interval: 0.14,
    suppressed: true,
    noise: 8,
    noiseKind: 'suppressed',
    hipSpread: 0.022,
    adsSpread: 0.0025,
    moveSpread: 0.03,
    bloomPerShot: 0.012,
    recoilPitch: 0.035,
    recoilYaw: 0.01,
    reloadTime: 1.9,
    adsFov: 58,
    adsTime: 0.16,
    hipPos: new Vector3(0.115, -0.15, -0.43),
    hipRot: new Euler(0.03, 0.03, -0.04),
    adsZ: -0.53,
    build: buildPistol,
  },
  carbine: {
    id: 'carbine',
    label: 'MCX 卡賓槍',
    magSize: 30,
    spareMags: 2,
    auto: true,
    interval: 60 / 760,
    suppressed: false,
    noise: 40,
    noiseKind: 'gunshot',
    hipSpread: 0.03,
    adsSpread: 0.0015,
    moveSpread: 0.035,
    bloomPerShot: 0.006,
    recoilPitch: 0.016,
    recoilYaw: 0.007,
    reloadTime: 2.5,
    adsFov: 52,
    adsTime: 0.22,
    hipPos: new Vector3(0.15, -0.185, -0.36),
    hipRot: new Euler(0.0, 0.04, 0.0),
    adsZ: -0.2,
    build: buildCarbine,
  },
};

interface WeaponState {
  def: WeaponDef;
  model: WeaponModel;
  ammo: number;
  reserve: number;
}

const SWITCH_TIME = 0.55;
const _v = new Vector3();
const _v2 = new Vector3();
const _q = new Quaternion();

export class Weapons {
  readonly vmRoot = new Group(); // child of camera: sway / bob / recoil / reload
  readonly fill = new PointLight(0xdfe4f0, 2.2, 1.4, 2);
  readonly states: Record<WeaponId, WeaponState>;
  current: WeaponId = 'pistol';
  ads = 0; // 0..1 blend
  reloading = false;
  private reloadT = 0;
  private switching = false;
  private switchT = 0;
  private switchTo: WeaponId = 'pistol';
  private cooldown = 0;
  private bloom = 0;
  private kick = 0; // viewmodel kick 0..1+
  private slideT = 0;
  private swayX = 0;
  private swayY = 0;
  private tuck = 0;
  /** Seconds since last shot (for visibility). */
  sinceShot = 99;
  throwT = 1; // gear throw animation 0..1 (1 = idle)
  hidden = false;
  private baseFov: number;
  private holder: Record<WeaponId, Group>;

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
    const mk = (id: WeaponId): WeaponState => {
      const def = WEAPONS[id];
      const model = def.build();
      prepViewmodel(model.root);
      return { def, model, ammo: def.magSize, reserve: def.magSize * def.spareMags };
    };
    this.states = { pistol: mk('pistol'), carbine: mk('carbine') };
    this.holder = { pistol: new Group(), carbine: new Group() };
    for (const id of ['pistol', 'carbine'] as WeaponId[]) {
      this.holder[id].add(this.states[id].model.root);
      this.vmRoot.add(this.holder[id]);
    }
    this.applyVisibility();
  }

  get state(): WeaponState {
    return this.states[this.current];
  }
  get def(): WeaponDef {
    return this.state.def;
  }
  get busy(): boolean {
    return this.reloading || this.switching;
  }

  reset(): void {
    for (const s of Object.values(this.states)) {
      s.ammo = s.def.magSize;
      s.reserve = s.def.magSize * s.def.spareMags;
      s.model.mag.position.set(0, 0, 0);
    }
    this.current = this.switchTo = 'pistol';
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
    for (const id of ['pistol', 'carbine'] as WeaponId[]) this.holder[id].visible = !this.hidden && id === this.current;
  }

  select(id: WeaponId): void {
    if (this.switching ? this.switchTo === id : this.current === id) return;
    this.reloading = false;
    this.states[this.current].model.mag.position.set(0, 0, 0);
    this.switching = true;
    this.switchTo = id;
    this.switchT = 0;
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
    return !this.busy && !p.sprinting && this.cooldown <= 0 && p.alive && !p.gearBusy() && this.throwT >= 1 && this.tuck < 0.6;
  }

  /** Fire one round (returns false if not possible). */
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
    // direction: camera forward + random cone
    const fwd = cam.getWorldDirection(new Vector3());
    const sp = this.spread();
    const r = sp * Math.sqrt(Math.random());
    const a = Math.random() * Math.PI * 2;
    const right = _v.set(1, 0, 0).applyQuaternion(cam.getWorldQuaternion(_q));
    const up = _v2.set(0, 1, 0).applyQuaternion(_q);
    const dir = fwd.clone().addScaledVector(right, Math.cos(a) * Math.tan(r)).addScaledVector(up, Math.sin(a) * Math.tan(r)).normalize();

    game.events.emit('shot', { from: eye.clone(), dir: dir.clone(), shooter: 'player', weapon: d.id, suppressed: d.suppressed });
    game.events.emit('noise', { pos: eye.clone(), radius: d.noise, source: 'player', kind: d.noiseKind });

    const hit = game.physics.raycast(eye, dir, 250, { exclude: this.player.body.collider, filter: (_t, c) => !this.player.isOwnProjectile(c) });
    if (hit) {
      let target: HitTarget;
      let damage = 0;
      const tag = hit.tag;
      if (tag?.kind === 'enemy') {
        const part = tag.part ?? 'body';
        target = { kind: 'enemy', id: tag.id, part };
        damage = part === 'head' ? 100 : part === 'limb' ? 25 : 40;
      } else if (tag?.kind === 'hostage') {
        target = { kind: 'hostage' };
        damage = 40;
      } else if (tag?.kind === 'player') {
        target = { kind: 'player' };
        damage = 0;
      } else {
        const door = tag?.kind === 'door' ? game.world.level?.doors.find((x) => x.id === tag.id) : undefined;
        target = door ? { kind: 'world', object: door.mesh } : { kind: 'world' };
        this.fx.decal(hit.point, hit.normal);
        this.fx.sparksAt(hit.point, hit.normal, d.suppressed ? 5 : 8);
        game.events.emit('noise', { pos: hit.point.clone(), radius: 3, source: 'player', kind: 'impact' });
      }
      game.events.emit('hit', { target, damage, point: hit.point.clone(), normal: hit.normal.clone(), shooter: 'player' });
    }

    // recoil + effects
    const adsK = 1 - 0.35 * this.ads;
    const crouchK = this.player.crouched ? 0.8 : 1;
    this.player.addRecoil(d.recoilPitch * adsK * crouchK * (0.85 + Math.random() * 0.3), (Math.random() - 0.35) * 2 * d.recoilYaw * adsK);
    this.bloom = Math.min(0.06, this.bloom + d.bloomPerShot * (1 - 0.5 * this.ads));
    this.kick = Math.min(1.6, this.kick + 1);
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

    if (active) {
      // switching
      if (input.pressed('Digit1')) this.select('pistol');
      if (input.pressed('Digit2')) this.select('carbine');
      if (input.wheel !== 0) this.select((this.switching ? this.switchTo : this.current) === 'pistol' ? 'carbine' : 'pistol');
      if (input.justPressed('reload')) this.startReload();
      // firing
      const wantFire = this.def.auto ? input.down('fire') : input.justPressed('fire');
      if (wantFire) this.fire();
    }

    // reload progress
    const s = this.state;
    if (this.reloading) {
      this.reloadT += dt / s.def.reloadTime;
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
      if (this.switchT >= half && this.current !== this.switchTo) {
        this.current = this.switchTo;
        this.applyVisibility();
      }
      switchDip = this.switchT < half ? this.switchT / half : 1 - (this.switchT - half) / half;
      if (this.switchT >= SWITCH_TIME) {
        this.switching = false;
        switchDip = 0;
      }
    }

    // ADS
    const wantAds = active && input.down('aim') && !p.sprinting && !this.busy && this.throwT >= 1 && this.tuck < 0.5;
    this.ads = MathUtils.clamp(this.ads + (wantAds ? 1 : -1) * (dt / this.def.adsTime), 0, 1);
    const adsE = this.ads * this.ads * (3 - 2 * this.ads); // smoothstep
    const cam = this.game.camera;
    const fov = MathUtils.lerp(this.baseFov, this.def.adsFov, adsE);
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }

    // wall tuck: raise the gun when nose-to-wall so it never clips
    let tuckT = 0;
    const fwd = cam.getWorldDirection(_v);
    const eye = cam.getWorldPosition(_v2);
    // Only static geometry/doors tuck the gun — never characters, or you couldn't shoot an
    // enemy (or the hostage's captor) standing right in front of you.
    const h = this.game.physics.raycast(eye, fwd, 0.85, {
      exclude: p.body.collider,
      filter: (t, c) => !p.isOwnProjectile(c) && (!t || t.kind === 'world' || t.kind === 'door'),
    });
    if (h) tuckT = MathUtils.clamp(1 - (h.distance - 0.35) / 0.5, 0, 1);
    this.tuck = MathUtils.damp(this.tuck, tuckT, 12, dt);

    // sway from mouse, bob from stride
    if (active) {
      this.swayX = MathUtils.clamp(this.swayX - input.mouseDX * 0.00025, -0.03, 0.03);
      this.swayY = MathUtils.clamp(this.swayY + input.mouseDY * 0.00025, -0.03, 0.03);
    }
    this.swayX = MathUtils.damp(this.swayX, 0, 7, dt);
    this.swayY = MathUtils.damp(this.swayY, 0, 7, dt);
    this.kick = MathUtils.damp(this.kick, 0, 16, dt);
    this.slideT = MathUtils.damp(this.slideT, 0, 28, dt);

    // compose viewmodel transform
    const d = this.def;
    const m = s.model;
    const hold = this.holder[this.current];
    const adsPos = _v.set(0, -m.sightHeight, d.adsZ);
    hold.position.lerpVectors(d.hipPos, adsPos, adsE);
    hold.rotation.set(d.hipRot.x * (1 - adsE), d.hipRot.y * (1 - adsE), d.hipRot.z * (1 - adsE));

    const bobAmp = (1 - 0.8 * adsE) * Math.min(1, p.horizSpeed / 3.2) * (p.sprinting ? 1.8 : 1);
    const ph = p.stridePhase;
    const vm = this.vmRoot;
    vm.position.set(
      this.swayX * (1 - 0.7 * adsE) + Math.sin(ph) * 0.006 * bobAmp,
      this.swayY * (1 - 0.7 * adsE) - Math.abs(Math.cos(ph)) * 0.006 * bobAmp + p.landDip * 0.25,
      this.kick * (0.022 + 0.01 * (1 - adsE)),
    );
    vm.rotation.set(this.kick * (0.06 - 0.03 * adsE) + this.swayY * 0.5, this.swayX * 0.8, -this.swayX * 0.6 - p.lean * 0.08);
    // sprint pose
    p.sprintBlend = MathUtils.damp(p.sprintBlend, p.sprinting ? 1 : 0, 8, dt);
    vm.position.x += p.sprintBlend * 0.03;
    vm.position.y -= p.sprintBlend * 0.03;
    vm.rotation.x -= p.sprintBlend * 0.25;
    vm.rotation.y += p.sprintBlend * 0.55;
    // tuck
    vm.position.z += this.tuck * 0.12;
    vm.position.y -= this.tuck * 0.03;
    vm.rotation.x += this.tuck * 0.9;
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

    // slide / bolt
    m.slide.position.z = this.slideT * (d.id === 'pistol' ? 0.022 : 0.012);
    this.hidden = p.deathT >= 1;
    this.applyVisibility();
  }

  dispose(): void {
    this.vmRoot.removeFromParent();
    this.fill.removeFromParent();
  }
}
