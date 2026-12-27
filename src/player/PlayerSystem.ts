/**
 * Player & Weapons (owner: Player & Weapons agent). Everything under src/player/.
 *
 *  - Weighty tactical FPS controller: walk / sprint / crouch, lean Q/E with
 *    wall check, gravity + ground snap, head bob, landing dip, footstep noise.
 *  - Weapons (Weapons.ts): suppressed pistol + compact carbine viewmodels,
 *    hitscan, recoil, spread, ADS, reload, switching, muzzle flash, decals.
 *  - Gear (Gear.ts): flashbangs, breach charge, lockpick, door interaction.
 *  - Damage / death / spawn / restart.
 *
 * Public read-only API for the UI: `getHudState()` (see PlayerHudState).
 */
import { MathUtils, PointLight, SpotLight, Vector3 } from 'three';
import type { Game } from '../core/Game';
import type { Collider, PhysicsCharacter } from '../core/Physics';
import type { EntryId, GearType, PlayerHandle, System } from '../types';
import { Effects } from './Effects';
import { Gear, GROUP_PLAYER } from './Gear';
import { loadSavedLoadout, sanitizeLoadout, SOLDIERS, type LoadoutConfig, type SoldierDef } from './Loadout';
import { PlayerOverlay } from './Overlay';
import { PlayerBody } from './PlayerBody';
import { applySoldierHandsTheme } from './WeaponModels';
import { Weapons, type WeaponId } from './Weapons';

const STAND_H = 1.8;
const CROUCH_H = 1.2;
const STAND_EYE = 1.62;
const CROUCH_EYE = 1.08;
const WALK = 3.2;
const SPRINT = 5.5;
const CROUCH = 1.6;
const ADS_MULT = 0.7;
const LEAN_DIST = 0.35;
const LEAN_ROLL = 0.22; // rad
const MAX_HP = 100;

export type Stance = 'standing' | 'crouching' | 'sprinting';

/** Snapshot returned by `PlayerSystem.getHudState()` (fresh object each call). */
export interface PlayerHudState {
  hp: number; // 0..maxHp
  maxHp: number;
  weapon: WeaponId;
  ammo: number; // rounds in the magazine
  reserve: number; // spare rounds (not mags)
  gear: Record<GearType, number>; // counts (lockpick = 1, reusable tool)
  selectedGear: GearType; // 'flashbang' | 'breachCharge' | 'lockpick' | 'medkit'
  stance: Stance;
  lean: number; // -1 (left) .. 1 (right)
  // --- extras (optional for the UI) ---
  weaponLabel: string; // e.g. 'USP 滅音手槍'
  soldierLabel: string; // e.g. '先鋒 VANGUARD'
  magSize: number;
  ads: boolean;
  reloading: boolean;
  flashed: number; // 0..1 self-flash level
  lockpick: number | null; // 0..1 lockpick progress, null if not picking
}

export class PlayerSystem implements System {
  game!: Game;
  body!: PhysicsCharacter;
  handle!: PlayerHandle;
  weapons!: Weapons;
  gear!: Gear;
  private fx!: Effects;
  private overlay!: PlayerOverlay;
  private fpBody!: PlayerBody;

  // --- look ---
  yaw = 0;
  pitch = 0;
  private recoilP = 0;
  private recoilY = 0;
  private shakeAmt = 0;
  private dmgKickP = 0;
  private dmgKickR = 0;

  // --- movement state (read by Weapons/Gear) ---
  pos = new Vector3(); // alias of body.position after init
  readonly velocity = new Vector3();
  private vy = 0;
  horizSpeed = 0;
  sprinting = false;
  sprintBlend = 0;
  crouched = false;
  wishing = false;
  stridePhase = 0;
  landDip = 0;
  lean = 0; // smoothed -1..1
  private leanVel = 0;
  private eyeH = STAND_EYE;
  private strideAcc = 0;
  private wasGrounded = true;
  private airVy = 0;
  readonly eye = new Vector3();
  private prevFeet = new Vector3();
  private currFeet = new Vector3();
  private renderFeet = new Vector3();

  // --- life & soldier ---
  loadout: LoadoutConfig = loadSavedLoadout();
  soldier: SoldierDef = SOLDIERS[this.loadout.soldier];
  maxHp = this.soldier.maxHp;
  hp = this.maxHp;
  alive = true;
  deathT = 0;
  private dmgFlash = 0;
  private baseVignette: { eff: unknown; darkness: number; offset: number } | null = null;
  private baseBloom: { eff: unknown; intensity: number } | null = null;

  // --- spawn ---
  private entry: EntryId | null = null;
  private spawnName: string | null = null;
  private visTimer = 0;
  private offs: (() => void)[] = [];
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();

  init(game: Game): void {
    this.game = game;
    const spawn = this.pickSpawn();
    this.yaw = spawn.yaw;
    this.body = game.physics.createCharacter(spawn.pos, { tag: { kind: 'player' }, height: STAND_H, radius: 0.32, stepHeight: 0.35, snapToGround: 0.35 });
    this.body.collider.setCollisionGroups(GROUP_PLAYER);
    this.pos = this.body.position;
    this.prevFeet.copy(spawn.pos);
    this.currFeet.copy(spawn.pos);

    this.handle = {
      pos: this.body.position,
      hp: this.maxHp,
      maxHp: this.maxHp,
      crouched: false,
      alive: true,
      getEyePos: (out = new Vector3()) => out.copy(this.eye),
      getLookDir: (out = new Vector3()) => game.camera.getWorldDirection(out),
      noiseLevel: 0,
      visibility: 1,
    };
    game.world.player = this.handle;

    this.fx = new Effects(game.scene, game.camera);
    this.overlay = new PlayerOverlay();
    this.fpBody = new PlayerBody(game);
    this.weapons = new Weapons(game, this, this.fx);
    this.gear = new Gear(game, this, this.fx);
    this.applyLoadout(this.loadout);

    const ev = game.events;
    this.offs.push(
      ev.on('entrySelected', ({ entry }) => {
        this.entry = entry;
        this.spawnName = null;
        if (game.state !== 'playing') this.resetAll();
      }),
      ev.on('loadoutChanged', (cfg) => {
        this.applyLoadout(sanitizeLoadout(cfg as Partial<LoadoutConfig>));
        if (game.state !== 'playing') this.resetAll();
      }),
      ev.on('restartRequested', ({ entry, spawn }) => {
        if (entry) this.entry = entry;
        this.spawnName = spawn ?? null;
        this.resetAll();
      }),
      ev.on('hit', ({ target, damage, point, shooter }) => {
        if (target.kind !== 'player') return;
        let from: Vector3 | undefined = point.clone();
        const e = shooter ? game.world.enemies.get(shooter) : undefined;
        if (e) from = e.getHeadPos(new Vector3());
        this.takeDamage(damage, from);
      }),
    );
    this.updateEye(0);
    this.syncCamera();
  }

  /** Apply chosen soldier + weapons + tactical gear counts. */
  applyLoadout(cfg: LoadoutConfig): void {
    this.loadout = sanitizeLoadout(cfg);
    this.soldier = SOLDIERS[this.loadout.soldier] ?? SOLDIERS.vanguard;
    this.maxHp = this.soldier.maxHp;
    this.handle.maxHp = this.maxHp;
    applySoldierHandsTheme(this.soldier.handsTheme);
    void this.fpBody?.setSoldier(this.soldier);
    this.weapons.recoilMult = this.soldier.recoilMult;
    this.weapons.reloadMult = this.soldier.reloadMult;
    this.weapons.adsMult = this.soldier.adsMult;
    this.weapons.setLoadout(this.loadout.secondary, this.loadout.primary);
    this.gear.setLoadout(
      {
        flashbang: this.loadout.flashbang,
        breachCharge: this.loadout.breachCharge,
        medkit: this.loadout.medkit,
      },
      this.soldier.lockpickTime,
    );
  }

  // ------------------------------------------------------------------ public API
  getHudState(): PlayerHudState {
    const w = this.weapons.state;
    return {
      hp: this.hp,
      maxHp: this.maxHp,
      weapon: this.weapons.current,
      ammo: w.ammo,
      reserve: w.reserve,
      gear: { ...this.gear.counts },
      selectedGear: this.gear.selected,
      stance: this.sprinting ? 'sprinting' : this.crouched ? 'crouching' : 'standing',
      lean: this.lean,
      weaponLabel: w.def.label,
      soldierLabel: `${this.soldier.callsignZh} ${this.soldier.callsignEn}`,
      magSize: w.def.magSize,
      ads: this.weapons.ads > 0.5,
      reloading: this.weapons.reloading,
      flashed: this.gear.flash,
      lockpick: this.gear.pickProgress,
    };
  }

  /** Debug/test helper: rotate the view (radians). */
  look(dYaw: number, dPitch: number): void {
    this.yaw += dYaw;
    this.pitch = MathUtils.clamp(this.pitch + dPitch, -1.45, 1.45);
  }

  isOwnProjectile(c: Collider): boolean {
    return this.gear.isOwnProjectile(c);
  }
  gearBusy(): boolean {
    return this.gear.busy;
  }
  addRecoil(pitch: number, yaw: number): void {
    this.recoilP += pitch;
    this.recoilY += yaw;
  }
  shake(a: number): void {
    this.shakeAmt = Math.min(1.5, this.shakeAmt + a);
  }

  // ------------------------------------------------------------------ damage & heal
  heal(amount: number): void {
    if (!this.alive || amount <= 0) return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    this.handle.hp = this.hp;
  }

  takeDamage(amount: number, from?: Vector3): void {
    if (!this.alive || amount <= 0) return;
    this.hp = Math.max(0, this.hp - amount);
    this.handle.hp = this.hp;
    this.dmgFlash = Math.min(1, this.dmgFlash + 0.35 + amount / 80);
    this.dmgKickP += 0.03 + Math.random() * 0.03;
    this.dmgKickR += (Math.random() - 0.5) * 0.12;
    this.shake(0.25);
    this.game.events.emit('playerDamaged', { hp: this.hp, amount, from: from?.clone() });
    if (this.hp <= 0) {
      this.alive = false;
      this.handle.alive = false;
      this.weapons.reloading = false;
      this.game.events.emit('playerKilled', {});
    }
  }

  // ------------------------------------------------------------------ spawn
  private pickSpawn(): { pos: Vector3; yaw: number; name: string } {
    const level = this.game.world.level;
    const fallback = { pos: new Vector3(), yaw: 0, name: 'origin' };
    if (!level || !level.playerSpawns.length) return fallback;
    let name = this.spawnName;
    if (!name && this.entry) name = level.entries.find((e) => e.id === this.entry)?.spawn ?? null;
    const sp = (name && level.playerSpawns.find((s) => s.name === name)) || level.playerSpawns[0];
    return { pos: sp.pos.clone(), yaw: sp.yaw, name: sp.name };
  }

  resetAll(): void {
    const spawn = this.pickSpawn();
    this.applyLoadout(this.loadout);
    this.hp = this.maxHp;
    this.alive = true;
    this.deathT = 0;
    this.handle.hp = this.maxHp;
    this.handle.maxHp = this.maxHp;
    this.handle.alive = true;
    this.crouched = false;
    this.handle.crouched = false;
    this.body.setHeight(STAND_H);
    this.body.teleport(spawn.pos);
    this.prevFeet.copy(spawn.pos);
    this.currFeet.copy(spawn.pos);
    this.eyeH = STAND_EYE;
    this.yaw = spawn.yaw;
    this.pitch = 0;
    this.velocity.set(0, 0, 0);
    this.vy = 0;
    this.lean = this.leanVel = 0;
    this.recoilP = this.recoilY = this.shakeAmt = this.dmgKickP = this.dmgKickR = 0;
    this.dmgFlash = 0;
    this.landDip = 0;
    this.sprinting = false;
    this.weapons.reset();
    this.gear.reset();
    this.fx.reset();
    this.overlay.setFlash(0);
    this.overlay.setDamage(0);
    this.restorePost();
    this.updateEye(0);
    this.syncCamera();
  }

  // ------------------------------------------------------------------ movement (60 Hz)
  fixedUpdate(dt: number): void {
    const input = this.game.input;
    const active = this.alive;
    this.prevFeet.copy(this.currFeet);

    let ax = 0, az = 0;
    if (active) ({ x: ax, z: az } = input.moveAxes());
    this.wishing = ax !== 0 || az !== 0;
    const sprintHeld = active && input.down('sprint') && az > 0 && !this.crouched && this.weapons.ads < 0.3;
    this.sprinting = sprintHeld && this.horizSpeed > 1.0 && !this.gear.busy;
    if (sprintHeld && this.crouched) this.sprinting = false;

    let speed = (this.crouched ? CROUCH : sprintHeld ? SPRINT : WALK) * this.soldier.speedMult * (this.weapons.def.moveMult ?? 1);
    if (!sprintHeld && this.weapons.ads > 0.5) speed *= ADS_MULT;
    if (az < 0) speed *= 0.85; // backpedal slower
    if (this.gear.busy) speed = 0;

    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const len = Math.hypot(ax, az) || 1;
    const wx = (ax * cos - az * sin) / len;
    const wz = (-ax * sin - az * cos) / len;
    // weighty acceleration: slower to start than to stop
    const accel = this.wishing ? 9 : 11;
    const k = 1 - Math.exp(-accel * dt);
    this.velocity.x += (wx * (this.wishing ? speed : 0) - this.velocity.x) * k;
    this.velocity.z += (wz * (this.wishing ? speed : 0) - this.velocity.z) * k;
    if (!this.body.grounded) {
      // limited air control
      this.velocity.x *= 0.995;
      this.velocity.z *= 0.995;
    }

    if (this.body.grounded) this.vy = -2; // keeps the controller glued to slopes/steps
    else this.vy = Math.max(-30, this.vy - 9.81 * dt);
    const before = this.tmp.copy(this.body.position);
    this.body.move(this.tmp2.set(this.velocity.x * dt, this.vy * dt, this.velocity.z * dt));
    const moved = this.tmp.subVectors(this.body.position, before);
    this.horizSpeed = Math.hypot(moved.x, moved.z) / dt;
    if (this.horizSpeed < 0.05) this.horizSpeed = 0;
    if (!this.body.grounded && moved.y >= -1e-4 && this.vy < 0) this.vy = Math.max(this.vy, -2); // ceiling/ledge settle

    // landing
    if (!this.body.grounded) this.airVy = Math.min(this.airVy, this.vy);
    if (this.body.grounded && !this.wasGrounded) {
      const impact = -this.airVy;
      if (impact > 2.5) {
        this.landDip = -Math.min(0.14, impact * 0.018);
        this.game.events.emit('noise', { pos: this.body.position.clone(), radius: Math.min(12, impact * 1.5), source: 'player', kind: 'footstep' });
      }
      this.airVy = 0;
    }
    this.wasGrounded = this.body.grounded;

    // stride / footsteps
    if (this.body.grounded && this.horizSpeed > 0.3) {
      const d = this.horizSpeed * dt;
      const stride = this.sprinting ? 1.05 : this.crouched ? 0.55 : 0.78;
      this.stridePhase += (d / stride) * Math.PI;
      this.strideAcc += d;
      if (this.strideAcc >= stride) {
        this.strideAcc -= stride;
        const radius = (this.sprinting ? 12 : this.crouched ? 2 : 6) * this.soldier.stealthMult;
        this.game.events.emit('noise', { pos: this.body.position.clone(), radius, source: 'player', kind: 'footstep' });
      }
    } else {
      // settle the bob back to neutral
      const target = Math.round(this.stridePhase / Math.PI) * Math.PI;
      this.stridePhase += (target - this.stridePhase) * (1 - Math.exp(-6 * dt));
    }
    this.currFeet.copy(this.body.position);
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number): void {
    const game = this.game;
    const input = game.input;
    const playing = game.state === 'playing';
    const active = playing && this.alive;

    if (active) {
      const sens = input.sensitivity * (1 - 0.35 * this.weapons.ads);
      this.yaw -= input.mouseDX * sens;
      this.pitch = MathUtils.clamp(this.pitch - input.mouseDY * sens, -1.45, 1.45);

      // crouch toggle (C / Ctrl)
      if (input.justPressed('crouch')) this.setCrouch(!this.crouched);
      if (this.crouched && input.down('sprint') && input.moveAxes().z > 0) this.setCrouch(false);
    }
    if (playing && !this.alive) this.deathT = Math.min(1, this.deathT + dt / 0.9);

    // Gear first: it consumes E/F for hostage/doors (sets eConsumed) before lean reads E.
    this.gear.update(dt, active);

    // lean: Q / E (E is used by Gear for doors / hostage first)
    let leanTarget = 0;
    if (active && !this.sprinting) {
      if (input.down('leanLeft')) leanTarget -= 1;
      if (input.down('leanRight') && !this.gear.eConsumed) leanTarget += 1;
    }
    if (leanTarget !== 0) leanTarget *= this.leanClearance(Math.sign(leanTarget));
    // critically-damped spring
    const kS = 140, cS = 2 * Math.sqrt(kS);
    if (playing) {
      // sub-stepped so low frame rates stay stable
      const n = Math.max(1, Math.ceil(dt / (1 / 120)));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        this.leanVel += ((leanTarget - this.lean) * kS - this.leanVel * cS) * h;
        this.lean += this.leanVel * h;
      }
      // hard clamp against walls even mid-spring
      if (Math.abs(this.lean) > 1e-3) {
        const lim = this.leanClearance(Math.sign(this.lean));
        if (Math.abs(this.lean) > lim) this.lean = Math.sign(this.lean) * lim;
      }
    }

    // recoil recovery & shakes
    const rk = 1 - Math.exp(-dt * 7);
    this.recoilP -= this.recoilP * rk;
    this.recoilY -= this.recoilY * rk;
    this.dmgKickP -= this.dmgKickP * (1 - Math.exp(-dt * 9));
    this.dmgKickR -= this.dmgKickR * (1 - Math.exp(-dt * 9));
    this.shakeAmt = Math.max(0, this.shakeAmt - dt * 1.6);
    this.landDip = MathUtils.damp(this.landDip, 0, 7, dt);

    this.updateEye(dt);
    this.syncCamera();

    this.weapons.update(dt, active);
    this.fpBody.update(dt, this.renderFeet, this.yaw, this.horizSpeed, this.crouched, this.sprinting, playing && this.alive);
    this.fx.update(dt);

    // overlays / post
    this.dmgFlash = Math.max(0, this.dmgFlash - dt * 0.9);
    // Only while playing: in menu/briefing the player is not spawned (alive=false) and
    // the death/flash values would turn the frame behind the menus black or white.
    if (playing) {
      const lowHp = this.alive ? MathUtils.clamp((40 - this.hp) / 40, 0, 1) * 0.5 : 1;
      this.overlay.setDamage(Math.max(this.dmgFlash, lowHp));
      this.overlay.setFlash(this.gear.flash);
      this.applyPost();
    } else if (game.state !== 'paused') {
      this.overlay.setDamage(0);
      this.overlay.setFlash(0);
      this.restorePost();
    }

    // handle / AI-facing values
    this.handle.crouched = this.crouched;
    this.handle.hp = this.hp;
    this.handle.alive = this.alive;
    this.handle.noiseLevel = !this.alive || this.horizSpeed < 0.2 ? 0 : this.sprinting ? 1 : this.crouched ? 0.15 : this.weapons.ads > 0.5 ? 0.35 : 0.5;
    this.visTimer -= dt;
    if (this.visTimer <= 0) {
      this.visTimer = 0.2;
      this.handle.visibility = this.computeVisibility();
    }
    if (this.weapons.sinceShot < 0.4) this.handle.visibility = Math.max(this.handle.visibility ?? 0, this.weapons.def.suppressed ? 0.7 : 1);
  }

  private setCrouch(c: boolean): void {
    if (c === this.crouched) return;
    if (!c) {
      // headroom check before standing up
      const origin = this.tmp.copy(this.body.position).setY(this.body.position.y + CROUCH_H - 0.05);
      const hit = this.game.physics.raycast(origin, this.tmp2.set(0, 1, 0), STAND_H - CROUCH_H + 0.1, {
        exclude: this.body.collider,
        filter: (_t, col) => !this.isOwnProjectile(col),
      });
      if (hit) return;
    }
    this.crouched = c;
    this.body.setHeight(c ? CROUCH_H : STAND_H);
  }

  /** 0..1 fraction of the lean distance available on `side` (-1 left, +1 right). */
  private leanClearance(side: number): number {
    const origin = this.tmp.copy(this.currFeet).setY(this.currFeet.y + this.eyeH);
    const right = this.tmp2.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).multiplyScalar(side);
    const maxD = LEAN_DIST + 0.24;
    let minHit = maxD;
    const hit = this.game.physics.raycast(origin, right, maxD, { exclude: this.body.collider, filter: (_t, c) => !this.isOwnProjectile(c) });
    if (hit) minHit = Math.min(minHit, hit.distance);
    const end = origin.clone().addScaledVector(right, maxD);
    const blocker = this.game.world.raycastBlockers(origin, end);
    if (blocker) minHit = Math.min(minHit, blocker.distance);
    if (minHit >= maxD) return 1;
    return MathUtils.clamp((minHit - 0.22) / LEAN_DIST, 0, 1);
  }

  private updateEye(dt: number): void {
    const target = this.crouched ? CROUCH_EYE : STAND_EYE;
    this.eyeH = dt > 0 ? MathUtils.damp(this.eyeH, target, 9, dt) : target;
    this.renderFeet.lerpVectors(this.prevFeet, this.currFeet, this.game.alpha);
    const bobAmp = Math.min(1, this.horizSpeed / WALK) * (this.sprinting ? 1.6 : 1) * (1 - 0.7 * this.weapons?.ads);
    const bobY = -Math.abs(Math.sin(this.stridePhase)) * 0.028 * bobAmp + 0.012 * bobAmp;
    const deathDrop = this.deathT * (this.eyeH - 0.35);
    const right = this.tmp.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const centerY = this.renderFeet.y + this.eyeH + bobY + this.landDip - deathDrop - Math.abs(this.lean) * 0.05;
    this.eye.set(this.renderFeet.x, centerY, this.renderFeet.z);
    if (Math.abs(this.lean) > 1e-4) {
      const desired = this.tmp2.copy(this.eye).addScaledVector(right, this.lean * LEAN_DIST);
      const blk = this.game.world.raycastBlockers(this.eye, desired);
      if (blk) {
        const safe = Math.max(0, blk.distance - 0.16);
        this.eye.addScaledVector(right, Math.sign(this.lean) * safe);
      } else {
        this.eye.copy(desired);
      }
    }
  }

  private syncCamera(): void {
    const cam = this.game.camera;
    cam.position.copy(this.eye);
    const t = this.game.time;
    const sh = this.shakeAmt * this.shakeAmt;
    const shP = sh * 0.02 * Math.sin(t * 53.1);
    const shY = sh * 0.02 * Math.sin(t * 47.7 + 1.3);
    const bobRoll = Math.sin(this.stridePhase) * 0.004 * Math.min(1, this.horizSpeed / WALK);
    cam.rotation.set(
      MathUtils.clamp(this.pitch + this.recoilP + this.dmgKickP + shP, -1.5, 1.5),
      this.yaw + this.recoilY + shY,
      -this.lean * LEAN_ROLL + this.dmgKickR + bobRoll + this.deathT * 0.9,
    );
    cam.updateMatrixWorld();
  }

  private computeVisibility(): number {
    const level = this.game.world.level;
    let light = 0;
    const chest = this.tmp.copy(this.body.position).setY(this.body.position.y + (this.crouched ? 0.8 : 1.2));
    if (level) {
      for (const l of level.lights) {
        if (!(l as PointLight).isPointLight && !(l as SpotLight).isSpotLight) continue;
        if (!l.visible || l.intensity <= 0) continue;
        const pl = l as PointLight | SpotLight;
        const lp = pl.getWorldPosition(this.tmp2);
        const d = lp.distanceTo(chest);
        if (pl.distance > 0 && d > pl.distance) continue;
        let e = pl.intensity / Math.max(1, d * d);
        if (pl.distance > 0) {
          const r = d / pl.distance;
          e *= Math.pow(MathUtils.clamp(1 - r * r * r * r, 0, 1), 2);
        }
        if ((pl as SpotLight).isSpotLight) {
          const s = pl as SpotLight;
          const tp = s.target.getWorldPosition(new Vector3());
          const axis = tp.sub(lp).normalize();
          const to = chest.clone().sub(lp).normalize();
          if (axis.dot(to) < Math.cos(s.angle)) continue;
        }
        if (e < 0.02) continue;
        if (!this.game.world.raycastLOS(lp, chest)) continue;
        light += e;
      }
    }
    const lit = MathUtils.clamp(0.22 + light * 0.35, 0.22, 1);
    const stance = this.crouched ? 0.55 : 1;
    const moving = this.horizSpeed > 0.2 ? (this.sprinting ? 1.15 : 1) : 0.8;
    return MathUtils.clamp(lit * stance * moving * this.soldier.stealthMult, 0.05, 1);
  }

  // ------------------------------------------------------------------ post FX (vignette / bloom)
  private applyPost(): void {
    const r = this.game.renderer;
    const vig = r.vignette;
    if (vig) {
      if (!this.baseVignette || this.baseVignette.eff !== vig) this.baseVignette = { eff: vig, darkness: vig.darkness, offset: vig.offset };
      const d = Math.max(this.dmgFlash, this.alive ? MathUtils.clamp((40 - this.hp) / 40, 0, 1) * 0.6 : 1);
      vig.darkness = this.baseVignette.darkness + d * 0.35;
      vig.offset = this.baseVignette.offset - d * 0.15;
    }
    const bloom = r.bloom;
    if (bloom) {
      if (!this.baseBloom || this.baseBloom.eff !== bloom) this.baseBloom = { eff: bloom, intensity: bloom.intensity };
      bloom.intensity = this.baseBloom.intensity + this.gear.flash * 9;
    }
  }

  private restorePost(): void {
    const r = this.game.renderer;
    if (this.baseVignette && r.vignette === this.baseVignette.eff) {
      r.vignette!.darkness = this.baseVignette.darkness;
      r.vignette!.offset = this.baseVignette.offset;
    }
    if (this.baseBloom && r.bloom === this.baseBloom.eff) r.bloom!.intensity = this.baseBloom.intensity;
  }

  dispose(): void {
    this.offs.forEach((o) => o());
    this.restorePost();
    this.gear?.dispose();
    this.weapons?.dispose();
    this.fpBody?.dispose();
    this.fx?.dispose();
    this.overlay?.dispose();
    this.body?.dispose();
    this.game.world.player = null;
  }
}
