/**
 * Procedural greybox humanoid (owner: Gameplay agent). Real-world 1.75 m proportions.
 * Root origin = feet, facing -Z (yaw 0). Legs are FK (hip pitch / knee bend), arms are
 * 2-bone IK towards hand targets expressed in spine space, so hands stay on the rifle
 * whatever the rifle pose is.
 *
 *  root ─ fall (death pivot at feet) ─ hips ─ legL/legR ─ knee ─ shin/boot
 *                                          └ spine ─ torso, vest, neck, head, arms (IK), rifle
 */
import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Vector2,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';

// ---------------------------------------------------------------------------
// Dimensions (metres)
// ---------------------------------------------------------------------------
export const THIGH = 0.44;
export const SHIN = 0.43;
export const ANKLE_H = 0.075;
export const HIP_H = THIGH + SHIN + ANKLE_H; // 0.945
export const SPINE_Y = 0.08; // spine pivot above hips (waist)
export const SHOULDER_Y = 0.44; // in spine space
export const SHOULDER_X = 0.19;
export const NECK_Y = 0.555; // head pivot in spine space
export const HEAD_CENTER_Y = 0.085; // head center above head pivot → top of head ≈ 1.75 m
export const UPPER_ARM = 0.3;
export const FOREARM = 0.27;

// ---------------------------------------------------------------------------
// Shared geometry cache (one set for every figure)
// ---------------------------------------------------------------------------
const geoCache = new Map<string, BufferGeometry>();
function geo<T extends BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key);
  if (!g) geoCache.set(key, (g = make()));
  return g as T;
}
const matCache = new Map<string, MeshStandardMaterial>();
export function mat(color: string, roughness = 0.9, metalness = 0): MeshStandardMaterial {
  const key = `${color}|${roughness}|${metalness}`;
  let m = matCache.get(key);
  if (!m) matCache.set(key, (m = new MeshStandardMaterial({ color: new Color(color), roughness, metalness })));
  return m;
}

function mesh(g: BufferGeometry, m: Material, name?: string): Mesh {
  const x = new Mesh(g, m);
  x.castShadow = true;
  x.receiveShadow = true;
  if (name) x.name = name;
  return x;
}

/** Rounded-ish box: a capsule squashed in z gives a softer silhouette than a box. */
function torsoGeo(key: string, w: number, h: number, d: number) {
  return geo(key, () => {
    const g = new CapsuleGeometry(w / 2, Math.max(0.01, h - w), 6, 14);
    g.scale(1, 1, d / w);
    return g;
  });
}

/** Lathe from a (radius, y) profile, squashed in depth. */
function latheGeo(key: string, pts: [number, number][], sx: number, sz: number) {
  return geo(key, () => {
    const g = new LatheGeometry(pts.map(([r, y]) => new Vector2(r, y)), 20);
    g.scale(sx, 1, sz);
    g.computeVertexNormals();
    return g;
  });
}

/** Tapered capsule hanging DOWN from its origin (joint): top radius rT at y=0, bottom radius rB at y=-len. */
function limbGeo(key: string, rT: number, rB: number, len: number) {
  return geo(key, () => {
    const pts: Vector2[] = [];
    const n = 6;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * (Math.PI / 2);
      pts.push(new Vector2(rT * Math.sin(a), rT * Math.cos(a)));
    }
    for (let i = 0; i <= n; i++) {
      const a = Math.PI / 2 + (i / n) * (Math.PI / 2);
      pts.push(new Vector2(rB * Math.sin(a), -len + rB * Math.cos(a)));
    }
    pts[0].x = 0.0001;
    pts[pts.length - 1].x = 0.0001;
    const g = new LatheGeometry(pts, 14);
    g.computeVertexNormals();
    return g;
  });
}

export interface HumanoidLook {
  skin: string;
  top: string; // jacket / shirt
  bottom: string; // trousers
  shoes: string;
  /** Balaclava colour. Undefined = bare head with hair. */
  balaclava?: string;
  hair?: string;
  /** Plate carrier / chest rig colour. */
  vest?: string;
  gloves?: string;
  hood?: boolean;
  /** Sleeves rolled shirt etc: forearm material = skin. */
  bareForearms?: boolean;
  build?: number; // 0.95..1.08 width multiplier
}

export interface Pose {
  /** Hip pitch per leg (rad, + = leg forward), knee bend (rad, + = bend). */
  hipL: number;
  hipR: number;
  kneeL: number;
  kneeR: number;
  /** Override hips height (null = keep feet planted via FK). */
  hipsY: number | null;
  hipsZ: number;
  spinePitch: number; // + = lean back
  spineYaw: number;
  spineRoll: number;
  headPitch: number; // + = look down
  headYaw: number;
  headRoll: number;
  /** Hand targets in spine space (IK). */
  handL: Vector3;
  handR: Vector3;
  /** Elbow pole hints in spine space. */
  poleL: Vector3;
  poleR: Vector3;
}

export function makePose(): Pose {
  return {
    hipL: 0,
    hipR: 0,
    kneeL: 0,
    kneeR: 0,
    hipsY: null,
    hipsZ: 0,
    spinePitch: 0,
    spineYaw: 0,
    spineRoll: 0,
    headPitch: 0,
    headYaw: 0,
    headRoll: 0,
    handL: new Vector3(-0.22, 0.05, -0.02),
    handR: new Vector3(0.22, 0.05, -0.02),
    poleL: new Vector3(-0.4, -1, 0.5),
    poleR: new Vector3(0.4, -1, 0.5),
  };
}

const Y = new Vector3(0, 1, 0);
const _d = new Vector3();
const _e = new Vector3();
const _p = new Vector3();
const _t = new Vector3();
const _q = new Quaternion();

const NEG_Y = new Vector3(0, -1, 0);
/** Place a limb mesh hanging from its joint (origin at a, -Y toward b). */
function placeSegment(m: Object3D, a: Vector3, b: Vector3) {
  m.position.copy(a);
  _d.subVectors(b, a);
  const len = _d.length();
  if (len < 1e-5) return;
  m.quaternion.setFromUnitVectors(NEG_Y, _d.divideScalar(len));
}

export class Humanoid {
  readonly root = new Group();
  /** Death/fall pivot at the feet. */
  readonly fall = new Group();
  readonly hips = new Group();
  readonly spine = new Group();
  readonly head = new Group();
  readonly legL = new Group();
  readonly legR = new Group();
  readonly kneeL = new Group();
  readonly kneeR = new Group();
  /** Arm segment meshes (in spine space). */
  private upperL: Mesh;
  private upperR: Mesh;
  private foreL: Mesh;
  private foreR: Mesh;
  private handMeshL: Mesh;
  private handMeshR: Mesh;
  private shoulderL: Mesh;
  private shoulderR: Mesh;
  readonly shoulderPosL = new Vector3(-SHOULDER_X, SHOULDER_Y, 0.0);
  readonly shoulderPosR = new Vector3(SHOULDER_X, SHOULDER_Y, 0.0);
  /** Anything attached to the chest (rifle). */
  readonly chestMount = new Group();
  readonly pose = makePose();
  private elbowL = new Vector3();
  private elbowR = new Vector3();
  readonly allMeshes: Mesh[] = [];

  constructor(look: HumanoidLook) {
    const b = look.build ?? 1;
    const mTop = mat(look.top, 0.92);
    const mBottom = mat(look.bottom, 0.88);
    const mShoes = mat(look.shoes, 0.6);
    const mSkin = mat(look.skin, 0.62);
    const mHead = look.balaclava ? mat(look.balaclava, 0.97) : mSkin;
    const mGlove = look.gloves ? mat(look.gloves, 0.7) : mSkin;
    const mFore = look.bareForearms ? mSkin : mTop;

    this.root.name = 'humanoid';
    this.root.add(this.fall);
    this.fall.add(this.hips);
    this.hips.position.y = HIP_H;

    // Pelvis + belt
    const pelvis = mesh(
      latheGeo(
        `pelvis${b}`,
        [
          [0.0001, -0.085],
          [0.08, -0.08],
          [0.135, -0.04],
          [0.155, 0.02],
          [0.16, 0.07],
          [0.15, 0.12],
          [0.0001, 0.12],
        ],
        b,
        0.7,
      ),
      mBottom,
      'pelvis',
    );
    this.hips.add(pelvis);
    const belt = mesh(geo('belt', () => new CylinderGeometry(0.162, 0.164, 0.045, 20).scale(1, 1, 0.72)), mat('#15140f', 0.55), 'belt');
    belt.position.y = 0.09;
    belt.scale.x = b;
    this.hips.add(belt);

    // Legs (FK)
    for (const [side, leg, knee] of [
      [-1, this.legL, this.kneeL],
      [1, this.legR, this.kneeR],
    ] as const) {
      leg.position.set(side * 0.095 * b, 0, 0);
      this.hips.add(leg);
      const thigh = mesh(limbGeo('thigh', 0.088, 0.062, THIGH), mBottom, 'thigh');
      leg.add(thigh);
      knee.position.y = -THIGH;
      leg.add(knee);
      const shin = mesh(limbGeo('shin', 0.058, 0.05, SHIN - 0.08), mBottom, 'shin');
      knee.add(shin);
      // Boot shaft (tactical / work boots)
      const shaft = mesh(geo('shaft', () => new CylinderGeometry(0.055, 0.058, 0.13, 12)), mShoes, 'shaft');
      shaft.position.y = -SHIN + 0.03;
      knee.add(shaft);
      const boot = mesh(geo('boot', () => new BoxGeometry(0.105, 0.09, 0.27)), mShoes, 'boot');
      boot.position.set(0, -SHIN - 0.03, -0.045);
      knee.add(boot);
      const toe = mesh(geo('toe', () => new CylinderGeometry(0.052, 0.052, 0.105, 10).rotateZ(Math.PI / 2)), mShoes, 'toe');
      toe.position.set(0, -SHIN - 0.045, -0.175);
      toe.scale.set(1, 0.85, 0.9);
      knee.add(toe);
    }

    // Spine
    this.spine.position.y = SPINE_Y;
    this.hips.add(this.spine);
    const torso = mesh(
      latheGeo(
        `torso${b}`,
        [
          [0.0001, -0.03],
          [0.145, -0.02],
          [0.15, 0.08],
          [0.163, 0.2],
          [0.178, 0.3],
          [0.18, 0.37],
          [0.165, 0.43],
          [0.12, 0.48],
          [0.07, 0.505],
          [0.0001, 0.51],
        ],
        1.04 * b,
        0.66,
      ),
      mTop,
      'torso',
    );
    this.spine.add(torso);
    if (look.hood) {
      // Hood bunched behind the neck
      const hood = mesh(geo('hood', () => new SphereGeometry(0.11, 14, 10).scale(1.2, 0.55, 0.75)), mTop, 'hood');
      hood.position.set(0, 0.5, 0.07);
      this.spine.add(hood);
    }
    // Jacket hem
    const hem = mesh(geo(`hem${b}`, () => new CylinderGeometry(0.152, 0.158, 0.05, 20).scale(1.04 * b, 1, 0.7)), mTop, 'hem');
    hem.position.y = 0.0;
    this.spine.add(hem);
    if (look.vest) {
      const mVest = mat(look.vest, 0.82);
      const vest = mesh(geo(`vest${b}`, () => new BoxGeometry(0.34 * b, 0.32, 0.25)), mVest, 'vest');
      vest.position.set(0, 0.29, 0.0);
      this.spine.add(vest);
      // Magazine pouches on the front
      for (let i = -1; i <= 1; i++) {
        const pouch = mesh(geo('pouch', () => new BoxGeometry(0.075, 0.11, 0.05)), mVest, 'pouch');
        pouch.position.set(i * 0.085, 0.2, -0.145);
        this.spine.add(pouch);
      }
      const strapG = geo('strap', () => new BoxGeometry(0.06, 0.02, 0.26));
      for (const s of [-1, 1]) {
        const strap = mesh(strapG, mVest, 'strap');
        strap.position.set(s * 0.11, 0.455, 0);
        this.spine.add(strap);
      }
    }

    // Neck + head
    const neck = mesh(geo('neck', () => new CylinderGeometry(0.052, 0.06, 0.11, 10)), look.balaclava ? mHead : mSkin, 'neck');
    neck.position.y = 0.515;
    this.spine.add(neck);
    this.head.position.y = NECK_Y;
    this.spine.add(this.head);
    const skull = mesh(geo('skull', () => new SphereGeometry(0.1, 20, 16).scale(0.92, 1.12, 1.03)), mHead, 'skull');
    skull.position.set(0, HEAD_CENTER_Y, 0);
    this.head.add(skull);
    const jaw = mesh(geo('jaw', () => new SphereGeometry(0.07, 14, 10).scale(1.0, 0.8, 1.0)), mHead, 'jaw');
    jaw.position.set(0, HEAD_CENTER_Y - 0.06, -0.025);
    this.head.add(jaw);
    const nose = mesh(geo('nose', () => new BoxGeometry(0.022, 0.04, 0.03)), mHead, 'nose');
    nose.position.set(0, HEAD_CENTER_Y - 0.005, -0.104);
    this.head.add(nose);
    if (look.balaclava) {
      // Eye opening: skin band + dark eyes
      const band = mesh(geo('eyeband', () => new CapsuleGeometry(0.02, 0.1, 4, 8).rotateZ(Math.PI / 2)), mSkin, 'eyeband');
      band.position.set(0, HEAD_CENTER_Y + 0.025, -0.088);
      band.scale.set(1, 0.9, 0.6);
      this.head.add(band);
    } else {
      const hair = mesh(geo('hair', () => new SphereGeometry(0.106, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.95, 1.1, 1.08)), mat(look.hair ?? '#151210', 0.75), 'hair');
      hair.position.set(0, HEAD_CENTER_Y + 0.012, 0.008);
      this.head.add(hair);
      const earG = geo('ear', () => new SphereGeometry(0.022, 8, 6).scale(0.5, 1.2, 0.9));
      for (const s of [-1, 1]) {
        const ear = mesh(earG, mSkin, 'ear');
        ear.position.set(s * 0.093, HEAD_CENTER_Y, 0.005);
        this.head.add(ear);
      }
    }
    const eyeG = geo('eye', () => new SphereGeometry(0.011, 8, 6));
    for (const s of [-1, 1]) {
      const eye = mesh(eyeG, mat('#0d0b0a', 0.3), 'eye');
      eye.position.set(s * 0.034, HEAD_CENTER_Y + 0.025, -0.094);
      eye.castShadow = false;
      this.head.add(eye);
    }

    // Arms (IK-driven segments in spine space)
    const shoulderG = geo(`shoulder${b}`, () => new SphereGeometry(0.068 * b, 12, 10));
    this.shoulderL = mesh(shoulderG, mTop, 'shoulder');
    this.shoulderR = mesh(shoulderG, mTop, 'shoulder');
    this.upperL = mesh(limbGeo('upperArm', 0.06, 0.047, UPPER_ARM), mTop, 'upperArm');
    this.upperR = mesh(limbGeo('upperArm', 0.06, 0.047, UPPER_ARM), mTop, 'upperArm');
    this.foreL = mesh(limbGeo('forearm', 0.048, 0.036, FOREARM), mFore, 'forearm');
    this.foreR = mesh(limbGeo('forearm', 0.048, 0.036, FOREARM), mFore, 'forearm');
    const handG = geo('hand', () => new BoxGeometry(0.075, 0.095, 0.035));
    this.handMeshL = mesh(handG, mGlove, 'hand');
    this.handMeshR = mesh(handG, mGlove, 'hand');
    this.shoulderPosL.x *= b;
    this.shoulderPosR.x *= b;
    this.spine.add(this.shoulderL, this.shoulderR, this.upperL, this.upperR, this.foreL, this.foreR, this.handMeshL, this.handMeshR);
    this.spine.add(this.chestMount);

    this.root.traverse((o) => {
      if ((o as Mesh).isMesh) this.allMeshes.push(o as Mesh);
    });
    this.apply();
  }

  /** Apply `pose` to the skeleton. */
  apply(): void {
    const p = this.pose;
    this.legL.rotation.x = p.hipL;
    this.legR.rotation.x = p.hipR;
    this.kneeL.rotation.x = -p.kneeL;
    this.kneeR.rotation.x = -p.kneeR;
    // Keep the lower foot on the ground.
    const hY = (h: number, k: number) => THIGH * Math.cos(h) + SHIN * Math.cos(h - k) + ANKLE_H;
    this.hips.position.y = p.hipsY ?? Math.max(hY(p.hipL, p.kneeL), hY(p.hipR, p.kneeR));
    this.hips.position.z = p.hipsZ;
    this.spine.rotation.set(p.spinePitch, p.spineYaw, p.spineRoll, 'YXZ');
    this.head.rotation.set(-p.headPitch, p.headYaw, p.headRoll, 'YXZ');

    this.solveArm(this.shoulderPosL, p.handL, p.poleL, this.elbowL, this.shoulderL, this.upperL, this.foreL, this.handMeshL);
    this.solveArm(this.shoulderPosR, p.handR, p.poleR, this.elbowR, this.shoulderR, this.upperR, this.foreR, this.handMeshR);
  }

  private solveArm(S: Vector3, T: Vector3, pole: Vector3, elbow: Vector3, sh: Mesh, up: Mesh, fo: Mesh, hand: Mesh) {
    const a = UPPER_ARM, b = FOREARM;
    _t.subVectors(T, S);
    let d = _t.length();
    if (d < 1e-4) _t.set(0, -1, 0), (d = 0.05);
    _t.divideScalar(d);
    d = Math.min(Math.max(d, Math.abs(a - b) + 0.02), a + b - 0.002);
    const cosA = (a * a + d * d - b * b) / (2 * a * d);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    _p.copy(pole).addScaledVector(_t, -pole.dot(_t));
    if (_p.lengthSq() < 1e-6) _p.set(0, -1, 0);
    _p.normalize();
    elbow.copy(S).addScaledVector(_t, a * cosA).addScaledVector(_p, a * sinA);
    _e.copy(S).addScaledVector(_t, d); // reachable hand position
    sh.position.copy(S);
    placeSegment(up, S, elbow);
    placeSegment(fo, elbow, _e);
    hand.position.copy(_e).addScaledVector(_d.subVectors(_e, elbow).normalize(), 0.04);
    hand.quaternion.copy(fo.quaternion);
  }

  /** World position of the head centre. */
  getHeadWorld(out: Vector3): Vector3 {
    this.head.updateWorldMatrix(true, false);
    return out.set(0, HEAD_CENTER_Y, 0).applyMatrix4(this.head.matrixWorld);
  }
  getChestWorld(out: Vector3): Vector3 {
    this.spine.updateWorldMatrix(true, false);
    return out.set(0, 0.3, 0).applyMatrix4(this.spine.matrixWorld);
  }
  /** Head / chest positions in root-local space (for hitboxes). */
  headLocal(out: Vector3): Vector3 {
    this.root.updateMatrixWorld(true);
    _q.copy(this.root.quaternion);
    this.getHeadWorld(out);
    return this.root.worldToLocal(out);
  }
  chestLocal(out: Vector3): Vector3 {
    this.root.updateMatrixWorld(true);
    this.getChestWorld(out);
    return this.root.worldToLocal(out);
  }
  /** Elbow + hand in root-local space (for limb hitboxes). side -1 = left. */
  armLocal(side: -1 | 1, elbowOut: Vector3, handOut: Vector3): void {
    this.spine.updateWorldMatrix(true, false);
    const m = side < 0 ? [this.elbowL, this.handMeshL] : [this.elbowR, this.handMeshR];
    elbowOut.copy(m[0] as Vector3).applyMatrix4(this.spine.matrixWorld);
    handOut.copy((m[1] as Mesh).position).applyMatrix4(this.spine.matrixWorld);
    this.root.worldToLocal(elbowOut);
    this.root.worldToLocal(handOut);
  }

  setShadows(cast: boolean): void {
    for (const m of this.allMeshes) m.castShadow = cast;
  }
}

// ---------------------------------------------------------------------------
// Rifle (compact assault rifle, generic). Origin = pistol grip, barrel along -Z.
// ---------------------------------------------------------------------------
export interface RifleModel {
  group: Group;
  /** Hand anchor points in rifle space. */
  gripR: Vector3;
  gripL: Vector3;
  muzzle: Vector3;
  flash: Mesh;
}

export function makeRifle(): RifleModel {
  const g = new Group();
  g.name = 'rifle';
  const metal = mat('#1c1d1f', 0.42, 0.65);
  const poly = mat('#232220', 0.7, 0.05);
  const add = (geom: BufferGeometry, m: Material, x: number, y: number, z: number, rx = 0) => {
    const o = mesh(geom, m);
    o.position.set(x, y, z);
    o.rotation.x = rx;
    g.add(o);
    return o;
  };
  add(geo('rcv', () => new BoxGeometry(0.048, 0.075, 0.3)), metal, 0, 0.045, -0.08);
  add(geo('rail', () => new BoxGeometry(0.03, 0.02, 0.26)), metal, 0, 0.092, -0.1);
  add(geo('sight', () => new BoxGeometry(0.035, 0.045, 0.06)), metal, 0, 0.12, -0.05);
  add(geo('hguard', () => new BoxGeometry(0.056, 0.062, 0.22)), poly, 0, 0.042, -0.33);
  add(geo('barrel', () => new CylinderGeometry(0.011, 0.011, 0.2, 8).rotateX(Math.PI / 2)), metal, 0, 0.05, -0.53);
  add(geo('fhider', () => new CylinderGeometry(0.016, 0.016, 0.05, 8).rotateX(Math.PI / 2)), metal, 0, 0.05, -0.645);
  add(geo('mag', () => new BoxGeometry(0.028, 0.17, 0.07)), poly, 0, -0.065, -0.12, 0.28);
  add(geo('pgrip', () => new BoxGeometry(0.032, 0.105, 0.045)), poly, 0, -0.035, 0.005, -0.32);
  add(geo('stock', () => new BoxGeometry(0.04, 0.085, 0.21)), poly, 0, 0.03, 0.17);
  add(geo('butt', () => new BoxGeometry(0.045, 0.13, 0.025)), poly, 0, 0.0, 0.285);
  const flash = new Mesh(
    geo('flash', () => new SphereGeometry(0.06, 8, 6).scale(0.7, 0.7, 2.2)),
    new MeshStandardMaterial({ color: '#000', emissive: new Color('#ffb24a'), emissiveIntensity: 8, transparent: true, opacity: 0.9, depthWrite: false }),
  );
  flash.position.set(0, 0.05, -0.75);
  flash.visible = false;
  flash.castShadow = false;
  g.add(flash);
  return {
    group: g,
    gripR: new Vector3(0, -0.035, 0.0),
    gripL: new Vector3(0, 0.0, -0.33),
    muzzle: new Vector3(0, 0.05, -0.67),
    flash,
  };
}
