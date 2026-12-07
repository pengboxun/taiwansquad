/**
 * "Operator" character: the glTF figure used for every enemy (owner: Gameplay agent).
 *
 * public/assets/characters/operator.glb  (see CREDITS.md)
 *   - skinned meshes `op_body`, `op_head`, `op_goggles` (3 draw calls) + rigid `Rifle` (1 draw call)
 *   - 65-bone Mixamo-named skeleton, faces -Z, feet at y = 0, 1.80 m tall
 *   - clips: Idle (rifle low-ready) Walk Run CrouchIdle CrouchWalk IdleUnarmed CrouchUnarmed
 *            Death Sleep Hit HitHead (+ SitIdle SitExit, unused)
 *
 * Loaded once (template), cloned per enemy with SkeletonUtils.clone (geometry + materials shared).
 * Locomotion clips are blended by weight with a shared gait phase (no foot sliding between walk/run),
 * arms are solved with a two-bone IK to the rifle grips each frame so the carbine can be carried low,
 * shouldered or dropped while the legs keep playing the retargeted clips.
 */
import {
  AdditiveAnimationBlendMode,
  AnimationAction,
  AnimationClip,
  AnimationMixer,
  AnimationUtils,
  Box3,
  Euler,
  Group,
  LoopOnce,
  LoopRepeat,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SkinnedMesh,
  Sphere,
  SphereGeometry,
  Vector3,
  type Bone,
} from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Game } from '../core/Game';
import type { EnemyState } from '../types';

export const OPERATOR_URL = 'assets/characters/operator.glb';

export type RiflePose = 'low' | 'aim' | 'floor' | 'hang';
export type HandMode = 'rifle' | 'face' | 'up' | 'slack';

/** Natural ground speed of each locomotion clip and its stride length (m per full gait cycle). */
const STRIDE = { Walk: 1.44, Run: 3.7, CrouchWalk: 1.39 } as const;
const BLEND_RATE = 9;

const _v = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _q = new Quaternion();
const _q2 = new Quaternion();
const _m = new Matrix4();
const _e = new Euler();
const AXIS_Y = new Vector3(0, 1, 0);
const AXIS_X = new Vector3(1, 0, 0);

function damp(cur: number, target: number, rate: number, dt: number) {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}
function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Template (loaded once)
// ---------------------------------------------------------------------------
export interface OperatorTemplate {
  scene: Object3D;
  clips: Map<string, AnimationClip>;
  bodyMats: MeshStandardMaterial[];
  /** Rifle low-ready placement in Spine2 space. */
  lowRifle: Matrix4;
  /** Wrist offset in rifle space (position) + hand orientation in rifle space, per side. */
  gripPos: { L: Vector3; R: Vector3 };
  gripRot: { L: Quaternion; R: Quaternion };
  /** Elbow pole direction in Spine2 space, per side. */
  pole: { L: Vector3; R: Vector3 };
  muzzle: Vector3;
  flashMat: MeshBasicMaterial;
  flashGeo: SphereGeometry;
  triangles: number;
}

const bn = (s: string) => s.replace(/:/g, ''); // PropertyBinding strips ':' from node names

export async function loadOperatorTemplate(game: Game): Promise<OperatorTemplate | null> {
  let gltf;
  try {
    gltf = await game.assets.gltf(OPERATOR_URL);
  } catch (err) {
    console.warn('[ai] operator.glb not available, using primitive figures:', (err as Error)?.message ?? err);
    return null;
  }
  try {
    return buildTemplate(gltf.scene, gltf.animations);
  } catch (err) {
    console.warn('[ai] operator.glb unusable, using primitive figures:', err);
    return null;
  }
}

function buildTemplate(scene: Object3D, anims: AnimationClip[]): OperatorTemplate {
  const clips = new Map<string, AnimationClip>();
  for (const c of anims) clips.set(c.name, c);
  for (const need of ['Idle', 'Walk', 'Run', 'CrouchIdle', 'CrouchWalk', 'Death', 'Sleep']) {
    if (!clips.has(need)) throw new Error(`missing clip ${need}`);
  }
  // additive hit reactions (relative to their first frame)
  for (const n of ['Hit', 'HitHead']) {
    const c = clips.get(n);
    if (c) {
      const add = c.clone();
      AnimationUtils.makeClipAdditive(add, 0, c, 24);
      add.name = n;
      clips.set(n, add);
    }
  }

  const bodyMats: MeshStandardMaterial[] = [];
  let triangles = 0;
  scene.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.castShadow = m.name === 'op_body' || m.name === 'op_head';
    m.receiveShadow = true;
    const mat = m.material as MeshStandardMaterial;
    mat.emissive.setRGB(0, 0, 0);
    mat.emissiveIntensity = 0;
    mat.envMapIntensity = 1;
    if (m.name === 'op_body') {
      const tints = ['#ffffff', '#cfdcf0', '#f2e2cc'];
      tints.forEach((t, i) => {
        const v = i === 0 ? mat : (mat.clone() as MeshStandardMaterial);
        v.color.set(t);
        bodyMats.push(v);
      });
    }
    triangles += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
    if ((m as SkinnedMesh).isSkinnedMesh) {
      // skinned bounds: fixed generous box (avoids per-instance CPU bounds computation + popping)
      m.geometry.boundingSphere = new Sphere(new Vector3(0, 0.95, 0), 1.5);
      m.geometry.boundingBox = new Box3(new Vector3(-1.2, -0.1, -1.2), new Vector3(1.2, 1.9, 1.2));
    }
  });

  // Calibrate from the Idle frame-0 pose (rifle low-ready, hands on the grips).
  const probe = cloneSkinned(scene) as Object3D;
  const mixer = new AnimationMixer(probe);
  mixer.clipAction(clips.get('Idle')!).play();
  mixer.update(0);
  probe.updateMatrixWorld(true);
  const rifle = probe.getObjectByName('Rifle')!;
  const spine2 = probe.getObjectByName(bn('mixamorig:Spine2'))!;
  const lowRifle = new Matrix4().copy(spine2.matrixWorld).invert().multiply(rifle.matrixWorld);
  const rifleInv = new Matrix4().copy(rifle.matrixWorld).invert();
  const rifleQ = new Quaternion().setFromRotationMatrix(rifle.matrixWorld);
  const gripPos = { L: new Vector3(), R: new Vector3() };
  const gripRot = { L: new Quaternion(), R: new Quaternion() };
  const pole = { L: new Vector3(), R: new Vector3() };
  const s2q = new Quaternion().setFromRotationMatrix(spine2.matrixWorld);
  for (const side of ['L', 'R'] as const) {
    const S = side === 'L' ? 'Left' : 'Right';
    const arm = probe.getObjectByName(bn(`mixamorig:${S}Arm`))!;
    const fore = probe.getObjectByName(bn(`mixamorig:${S}ForeArm`))!;
    const hand = probe.getObjectByName(bn(`mixamorig:${S}Hand`))!;
    const a = arm.getWorldPosition(new Vector3());
    const e = fore.getWorldPosition(new Vector3());
    const h = hand.getWorldPosition(new Vector3());
    gripPos[side].copy(h).applyMatrix4(rifleInv);
    gripRot[side].copy(rifleQ).invert().multiply(hand.getWorldQuaternion(new Quaternion()));
    const line = h.clone().sub(a).normalize();
    const p = e.clone().sub(a);
    p.addScaledVector(line, -p.dot(line)).normalize();
    pole[side].copy(p).applyQuaternion(s2q.clone().invert());
  }
  const muz = probe.getObjectByName('muzzle')!;
  const muzzle = muz.getWorldPosition(new Vector3()).applyMatrix4(rifleInv);
  mixer.uncacheRoot(probe);

  const flashMat = new MeshBasicMaterial({ color: '#ffb24a', transparent: true, opacity: 0.9, depthWrite: false });
  flashMat.color.multiplyScalar(6); // HDR: picked up by the bloom pass
  const flashGeo = new SphereGeometry(0.06, 8, 6).scale(0.7, 0.7, 2.2);
  return { scene, clips, bodyMats, lowRifle, gripPos, gripRot, pole, muzzle, flashMat, flashGeo, triangles };
}

// ---------------------------------------------------------------------------
// Figure (one per enemy)
// ---------------------------------------------------------------------------
const CLIP_NAMES = ['Idle', 'Walk', 'Run', 'CrouchIdle', 'CrouchWalk', 'IdleUnarmed', 'CrouchUnarmed', 'Sleep', 'Death'] as const;
type ClipName = (typeof CLIP_NAMES)[number];

export interface FigureInput {
  dt: number;
  speed: number;
  crouch: number;
  state: EnemyState;
  riflePose: RiflePose;
  hands: HandMode;
  aimTarget: Vector3 | null;
  recoil: number;
  hasRifle: boolean;
}

export class OperatorFigure {
  readonly root = new Group();
  readonly rig: Object3D;
  readonly rifle: Object3D;
  readonly flash: Mesh;
  readonly muzzle: Vector3;
  readonly goggles: Object3D | null;
  private mixer: AnimationMixer;
  private act = new Map<ClipName, AnimationAction>();
  private hitAct: { Hit?: AnimationAction; HitHead?: AnimationAction } = {};
  private hitT = -1;
  private hitName: 'Hit' | 'HitHead' = 'Hit';
  private w = new Map<ClipName, number>();
  private t = new Map<ClipName, number>();
  private phase = Math.random();
  private bones: Record<string, Bone> = {};
  private poleL = new Vector3();
  private poleR = new Vector3();
  private aimBlend = 0;
  private torso = 0;
  private dead = false;
  private deathT = 0;
  private frozen = false;
  private headLocal = new Vector3(0, 1.66, 0);
  private chestLocal = new Vector3(0, 1.25, 0);
  private wasAnimated = false;
  private first = true;
  private lift = 0;
  readonly rifleLow = new Vector3();

  constructor(private tpl: OperatorTemplate, index: number) {
    this.rig = cloneSkinned(tpl.scene) as Object3D;
    this.root.name = 'operator';
    this.root.add(this.rig);
    // shared materials: body tint variants
    const variant = index % tpl.bodyMats.length;
    this.rig.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh && m.name === 'op_body') m.material = tpl.bodyMats[variant];
      if ((m as SkinnedMesh).isSkinnedMesh) m.frustumCulled = true;
    });
    const wScale = [1, 1.05, 0.97, 1.02, 0.99, 1.04][index % 6];
    this.rig.scale.set(wScale, 1, wScale);
    this.goggles = this.rig.getObjectByName('op_goggles') ?? null;
    if (this.goggles) this.goggles.visible = index % 3 !== 1;

    this.rifle = this.rig.getObjectByName('Rifle')!;
    this.root.add(this.rifle); // out of the (scaled) rig: placed explicitly each frame
    this.rifle.matrixAutoUpdate = true;
    this.muzzle = tpl.muzzle.clone();
    this.flash = new Mesh(tpl.flashGeo, tpl.flashMat);
    this.flash.position.copy(tpl.muzzle).add(new Vector3(0, 0, -0.06));
    this.flash.visible = false;
    this.flash.castShadow = false;
    this.rifle.add(this.flash);

    for (const n of [
      'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'HeadTop_End',
      'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand',
    ]) {
      const b = this.rig.getObjectByName(bn(`mixamorig:${n}`)) as Bone | undefined;
      if (!b) throw new Error('missing bone ' + n);
      this.bones[n] = b;
    }

    this.mixer = new AnimationMixer(this.rig);
    for (const n of CLIP_NAMES) {
      const clip = tpl.clips.get(n) ?? tpl.clips.get('Idle')!;
      const a = this.mixer.clipAction(clip);
      a.setLoop(n === 'Death' ? LoopOnce : LoopRepeat, Infinity);
      a.clampWhenFinished = true;
      a.timeScale = 0;
      a.weight = 0;
      a.play();
      this.act.set(n, a);
      this.w.set(n, 0);
      this.t.set(n, n.endsWith('Walk') || n === 'Run' ? 0 : Math.random() * clip.duration);
    }
    for (const n of ['Hit', 'HitHead'] as const) {
      const c = tpl.clips.get(n);
      if (!c) continue;
      const a = this.mixer.clipAction(c);
      a.blendMode = AdditiveAnimationBlendMode;
      a.setLoop(LoopOnce, 1);
      a.timeScale = 0;
      a.weight = 0;
      a.play();
      this.hitAct[n] = a;
    }
    this.w.set('Idle', 1);
    this.poleL.copy(tpl.pole.L);
    this.poleR.copy(tpl.pole.R);
  }

  // ---- queries --------------------------------------------------------
  /** Head centre in world space (valid from the last animated frame, follows the root). */
  getHeadWorld(out: Vector3): Vector3 {
    this.root.updateWorldMatrix(true, false);
    return out.copy(this.headLocal).applyMatrix4(this.root.matrixWorld);
  }
  getChestWorld(out: Vector3): Vector3 {
    this.root.updateWorldMatrix(true, false);
    return out.copy(this.chestLocal).applyMatrix4(this.root.matrixWorld);
  }
  /** Root-local positions for hit volumes. */
  headLocalPos(out: Vector3) {
    return out.copy(this.headLocal);
  }
  /** Chest capsule centre + axis (root space). */
  chestBox(centre: Vector3, axis: Vector3) {
    const b = this.bones;
    const a = this.toRoot(b.Spine, _v);
    const c = this.toRoot(b.Neck, _v2);
    centre.copy(a).add(c).multiplyScalar(0.5);
    centre.y -= 0.02;
    axis.copy(c).sub(a).normalize();
  }
  /** Limb segment endpoints in root space. */
  limb(kind: 'upperL' | 'upperR' | 'foreL' | 'foreR', a: Vector3, b: Vector3) {
    const S = kind.endsWith('L') ? 'Left' : 'Right';
    const up = kind.startsWith('upper');
    this.toRoot(this.bones[`${S}${up ? 'Arm' : 'ForeArm'}`], a);
    this.toRoot(this.bones[`${S}${up ? 'ForeArm' : 'Hand'}`], b);
  }
  private toRoot(o: Object3D, out: Vector3) {
    o.getWorldPosition(out);
    return this.root.worldToLocal(out);
  }

  /** Trigger a hit-reaction flinch. */
  hit(head: boolean) {
    if (this.dead) return;
    this.hitName = head && this.hitAct.HitHead ? 'HitHead' : 'Hit';
    this.hitT = 0;
  }

  /** Start the death clip; the body falls backwards (clip) so face the shooter first. */
  die(yawFacingShooter: number) {
    if (this.dead) return;
    this.dead = true;
    this.deathT = 0;
    this.hitT = -1;
    this.root.rotation.y = yawFacingShooter;
    this.frozen = false;
  }
  get finished() {
    return this.dead && this.frozen;
  }

  /** Body + head cast shadows (goggles and rifle never do: tiny). */
  setShadows(cast: boolean) {
    this.rig.traverse((o) => {
      if ((o as Mesh).isMesh && (o.name === 'op_body' || o.name === 'op_head')) o.castShadow = cast;
    });
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.rig);
    this.root.removeFromParent();
  }

  // ---- per-frame ------------------------------------------------------
  /**
   * @param animate false = off-screen & far: keep the last pose, skip mixer + IK (cheap).
   */
  update(inp: FigureInput, animate: boolean): void {
    if (this.frozen) return;
    if (!animate && this.wasAnimated) {
      return;
    }
    this.wasAnimated = true;
    const dt = inp.dt;
    this.advanceClips(inp);
    // sleepers lie on a floor mattress (0.2 m)
    const liftT = inp.state === 'sleeping' ? 0.2 : 0;
    this.lift = this.first ? liftT : damp(this.lift, liftT, 4, dt);
    this.rig.position.y = this.lift;
    this.first = false;
    this.mixer.update(0);
    this.root.updateMatrixWorld(true);
    if (!this.dead) {
      this.torsoTwist(inp, dt);
      this.placeRifle(inp, dt);
      this.solveHands(inp);
    }
    this.rig.updateMatrixWorld(true);
    this.rifle.updateMatrixWorld(true);
    // cache head / chest in root space for queries
    const b = this.bones;
    const h = this.toRoot(b.Head, _v);
    const top = this.toRoot(b.HeadTop_End, _v2);
    this.headLocal.copy(h).lerp(top, 0.42);
    this.toRoot(b.Spine2, this.chestLocal);
    this.chestLocal.y -= 0.08;
    this.wasAnimated = animate || this.wasAnimated;
  }

  private advanceClips(inp: FigureInput) {
    const { dt, state } = inp;
    const speed = inp.speed;
    // --- target weights
    const target = new Map<ClipName, number>();
    for (const n of CLIP_NAMES) target.set(n, 0);
    if (this.dead) {
      target.set('Death', 1);
    } else if (state === 'sleeping') {
      target.set('Sleep', 1);
    } else if (state === 'surrendered' || state === 'restrained') {
      target.set('IdleUnarmed', 1);
    } else if (state === 'stunned') {
      target.set('CrouchUnarmed', 1);
    } else {
      const c = smooth(0.12, 0.62, inp.crouch);
      const moving = smooth(0.12, 0.55, speed);
      const run = smooth(2.1, 2.9, speed);
      const st = 1 - c;
      target.set('Idle', st * (1 - moving));
      target.set('Walk', st * moving * (1 - run));
      target.set('Run', st * moving * run);
      target.set('CrouchIdle', c * (1 - moving));
      target.set('CrouchWalk', c * moving);
    }
    // --- damp + normalise (Σ = 1 so the mixer never blends towards the bind pose)
    let sum = 0;
    const rate = this.dead ? 14 : state === 'sleeping' ? 5 : BLEND_RATE;
    for (const n of CLIP_NAMES) {
      const cur = this.w.get(n)!;
      const v = this.first ? target.get(n)! : damp(cur, target.get(n)!, rate, dt);
      this.w.set(n, v < 0.002 ? 0 : v);
      sum += this.w.get(n)!;
    }
    if (sum < 1e-4) {
      this.w.set('Idle', 1);
      sum = 1;
    }
    // --- gait phase shared by the locomotion clips
    const wWalk = this.w.get('Walk')!, wRun = this.w.get('Run')!, wCW = this.w.get('CrouchWalk')!;
    const wl = wWalk + wRun + wCW;
    if (wl > 0.01) {
      const rateCyc = (wWalk * (speed / STRIDE.Walk) + wRun * (speed / STRIDE.Run) + wCW * (speed / STRIDE.CrouchWalk)) / wl;
      this.phase = (this.phase + rateCyc * dt) % 1;
    }
    for (const n of CLIP_NAMES) {
      const a = this.act.get(n)!;
      const w = this.w.get(n)! / sum;
      a.weight = w;
      a.enabled = w > 0;
      if (w <= 0) continue;
      const dur = a.getClip().duration;
      if (n === 'Walk' || n === 'Run' || n === 'CrouchWalk') {
        a.time = this.phase * dur;
      } else if (n === 'Death') {
        this.deathT += dt;
        a.time = Math.min(dur - 1e-3, this.deathT * 1.25);
        if (this.deathT * 1.25 >= dur) this.frozen = true;
      } else {
        let t = (this.t.get(n)! + dt) % dur;
        this.t.set(n, t);
        a.time = t;
      }
    }
    // --- hit reaction overlay
    for (const k of ['Hit', 'HitHead'] as const) {
      const a = this.hitAct[k];
      if (!a) continue;
      if (this.hitT >= 0 && this.hitName === k) {
        this.hitT += dt * 1.0;
        const dur = a.getClip().duration;
        a.enabled = true;
        a.time = Math.min(this.hitT, dur - 1e-3);
        a.weight = this.hitT >= dur ? 0 : 1 - smooth(dur * 0.6, dur, this.hitT) * 0.0;
        if (this.hitT >= dur) this.hitT = -1;
      } else {
        a.weight = 0;
        a.enabled = false;
      }
    }
  }

  /** Slight bladed stance while the carbine is shouldered. */
  private torsoTwist(inp: FigureInput, dt: number) {
    const want = inp.riflePose === 'aim' && inp.hasRifle ? -0.22 : 0;
    this.torso = damp(this.torso, want, 6, dt);
    if (Math.abs(this.torso) < 1e-3) return;
    const b = this.bones.Spine1;
    b.updateWorldMatrix(true, false);
    const wq = b.getWorldQuaternion(_q);
    // rotate about the root's up axis
    _q2.setFromAxisAngle(AXIS_Y, this.torso).premultiply(this.root.getWorldQuaternion(new Quaternion()));
    const rq = this.root.getWorldQuaternion(new Quaternion());
    const twist = new Quaternion().setFromAxisAngle(AXIS_Y, this.torso).premultiply(rq).multiply(rq.clone().invert());
    wq.premultiply(twist);
    const pq = (b.parent as Object3D).getWorldQuaternion(new Quaternion());
    b.quaternion.copy(pq.invert().multiply(wq));
    b.updateMatrixWorld(true);
  }

  private placeRifle(inp: FigureInput, dt: number) {
    if (!inp.hasRifle) return;
    const tpl = this.tpl;
    const b = this.bones;
    this.aimBlend = damp(this.aimBlend, inp.riflePose === 'aim' ? 1 : 0, 10, dt);
    const rootInv = _m.copy(this.root.matrixWorld).invert();
    // low-ready: follows the chest
    const low = new Matrix4().multiplyMatrices(rootInv, b.Spine2.matrixWorld).multiply(tpl.lowRifle);
    const lp = new Vector3(), lq = new Quaternion(), ls = new Vector3();
    low.decompose(lp, lq, ls);
    let p = lp, q = lq;
    if (inp.riflePose === 'hang') {
      q = lq.clone().multiply(_q2.setFromAxisAngle(AXIS_X, -0.9));
      p = lp.clone().add(_v.set(0, -0.12, 0.02));
    } else if (inp.riflePose === 'floor') {
      p = new Vector3(0.62, 0.07 + this.lift, -0.1);
      q = new Quaternion().setFromEuler(_e.set(0, 0.12, Math.PI / 2));
      this.aimBlend = 0;
    }
    if (this.aimBlend > 0.001) {
      const s2 = this.toRoot(b.Spine2, new Vector3());
      const org = s2.add(_v3.set(0.11, 0.15, -0.2));
      let yaw = 0, pitch = 0;
      if (inp.aimTarget) {
        const t = this.root.worldToLocal(_v.copy(inp.aimTarget));
        t.sub(org);
        yaw = Math.max(-0.7, Math.min(0.7, Math.atan2(-t.x, -t.z)));
        pitch = Math.max(-0.8, Math.min(0.8, Math.atan2(t.y, Math.hypot(t.x, t.z))));
      }
      const aq = new Quaternion().setFromEuler(_e.set(pitch, yaw, 0, 'YXZ'));
      const ap = org.clone().add(_v2.set(0, 0, 1).applyQuaternion(aq).multiplyScalar(inp.recoil * 0.035));
      p = p.clone().lerp(ap, this.aimBlend);
      q = q.clone().slerp(aq, this.aimBlend);
    }
    this.rifle.position.copy(p);
    this.rifle.quaternion.copy(q);
    this.rifle.scale.set(1, 1, 1);
    this.rifle.updateMatrixWorld(true);
  }

  // ---- arms -------------------------------------------------------------
  private solveHands(inp: FigureInput) {
    const mode = inp.hands;
    if (mode === 'slack') return;
    const b = this.bones;
    const rootQ = this.root.getWorldQuaternion(new Quaternion());
    const s2q = b.Spine2.getWorldQuaternion(new Quaternion());
    for (const side of ['L', 'R'] as const) {
      const S = side === 'L' ? 'Left' : 'Right';
      const sgn = side === 'L' ? -1 : 1;
      const T = new Vector3();
      let handQ: Quaternion | null = null;
      const pole = new Vector3();
      if (mode === 'rifle' && inp.hasRifle) {
        T.copy(this.tpl.gripPos[side]).applyMatrix4(this.rifle.matrixWorld);
        handQ = this.rifle.getWorldQuaternion(new Quaternion()).multiply(this.tpl.gripRot[side]);
        pole.copy(side === 'L' ? this.poleL : this.poleR).applyQuaternion(s2q);
        if (inp.riflePose === 'aim') pole.lerp(_v.set(sgn * 0.6, -1, 0.1).applyQuaternion(rootQ), this.aimBlend * 0.7);
      } else if (mode === 'face') {
        this.headWorldPos(T).add(_v.set(sgn * 0.07, -0.06, -0.2).applyQuaternion(rootQ));
        pole.set(sgn * 1, -0.5, 0.2).applyQuaternion(rootQ);
      } else if (mode === 'up') {
        b.Spine2.getWorldPosition(T).add(_v.set(sgn * 0.3, 0.5, -0.04).applyQuaternion(rootQ));
        pole.set(sgn * 1, -0.2, 0.3).applyQuaternion(rootQ);
      } else {
        continue;
      }
      this.twoBone(b[`${S}Arm`], b[`${S}ForeArm`], b[`${S}Hand`], T, pole, handQ);
    }
  }
  private headWorldPos(out: Vector3) {
    return out.copy(this.headLocal).applyMatrix4(this.root.matrixWorld);
  }

  private twoBone(upper: Bone, fore: Bone, hand: Bone, target: Vector3, pole: Vector3, handQ: Quaternion | null) {
    upper.updateWorldMatrix(true, true);
    const S = upper.getWorldPosition(new Vector3());
    const E0 = fore.getWorldPosition(new Vector3());
    const H0 = hand.getWorldPosition(new Vector3());
    const a = S.distanceTo(E0);
    const b = E0.distanceTo(H0);
    const d = new Vector3().subVectors(target, S);
    let dist = d.length();
    if (dist < 1e-4) return;
    d.divideScalar(dist);
    dist = Math.min(Math.max(dist, Math.abs(a - b) + 0.02), a + b - 0.003);
    const cosA = (a * a + dist * dist - b * b) / (2 * a * dist);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    const n = pole.clone().addScaledVector(d, -pole.dot(d));
    if (n.lengthSq() < 1e-6) n.set(0, -1, 0);
    n.normalize();
    const E = S.clone().addScaledVector(d, a * cosA).addScaledVector(n, a * sinA);
    const Hreach = S.clone().addScaledVector(d, dist);
    this.pointBone(upper, fore, E);
    this.pointBone(fore, hand, Hreach);
    if (handQ) {
      const pq = (hand.parent as Object3D).getWorldQuaternion(new Quaternion());
      hand.quaternion.copy(pq.invert().multiply(handQ));
    }
    hand.updateMatrixWorld(true);
  }

  /** Rotate `bone` (minimal rotation) so that `child` lies at `target`. */
  private pointBone(bone: Bone, child: Object3D, target: Vector3) {
    bone.updateWorldMatrix(true, true);
    const bp = bone.getWorldPosition(_v);
    const cur = child.getWorldPosition(_v2).sub(bp).normalize();
    const want = _v3.copy(target).sub(bp).normalize();
    const q = new Quaternion().setFromUnitVectors(cur, want);
    const wq = bone.getWorldQuaternion(new Quaternion()).premultiply(q);
    const pq = (bone.parent as Object3D).getWorldQuaternion(new Quaternion());
    bone.quaternion.copy(pq.invert().multiply(wq));
    bone.updateMatrixWorld(true);
  }
}

