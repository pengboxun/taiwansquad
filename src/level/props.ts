/**
 * Instanced props (owner: Level agent): scooters, AC units, stools, chairs,
 * lanterns, fluorescent panels… Each prop is a list of parts; every part
 * becomes one InstancedMesh shared by all instances of that prop.
 */
import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  Euler,
  InstancedMesh,
  Matrix4,
  Quaternion,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Group,
  type Material,
} from 'three';

interface Part {
  geo: BufferGeometry;
  mat: Material;
  local: Matrix4;
  /** take the per-instance colour */
  tinted?: boolean;
  castShadow?: boolean;
}

interface Inst {
  m: Matrix4;
  color?: Color;
}

export class PropKind {
  readonly parts: Part[] = [];
  readonly instances: Inst[] = [];
  constructor(readonly name: string) {}

  part(geo: BufferGeometry, mat: Material, pos: [number, number, number], rot: [number, number, number] = [0, 0, 0], o: { tinted?: boolean; castShadow?: boolean } = {}): this {
    const m = new Matrix4().compose(new Vector3(...pos), new Quaternion().setFromEuler(new Euler(...rot)), new Vector3(1, 1, 1));
    this.parts.push({ geo, mat, local: m, tinted: o.tinted, castShadow: o.castShadow ?? true });
    return this;
  }

  add(pos: Vector3, yaw = 0, color?: Color, scale = 1): Matrix4 {
    const m = new Matrix4().compose(pos, new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw), new Vector3(scale, scale, scale));
    this.instances.push({ m, color });
    return m;
  }

  build(root: Group): InstancedMesh[] {
    const out: InstancedMesh[] = [];
    if (!this.instances.length) return out;
    const tmp = new Matrix4();
    this.parts.forEach((p, pi) => {
      const im = new InstancedMesh(p.geo, p.mat, this.instances.length);
      im.name = `props:${this.name}:${pi}`;
      im.castShadow = !!p.castShadow;
      im.receiveShadow = true;
      this.instances.forEach((inst, i) => {
        tmp.multiplyMatrices(inst.m, p.local);
        im.setMatrixAt(i, tmp);
        if (p.tinted) im.setColorAt(i, inst.color ?? new Color(1, 1, 1));
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      root.add(im);
      out.push(im);
    });
    return out;
  }
}

const box = (x: number, y: number, z: number) => new BoxGeometry(x, y, z);

export interface PropMats {
  body: Material; // white, tinted per instance
  dark: Material;
  rubber: Material;
  metal: Material;
  steel: Material;
  plastic: Material; // tinted
  lantern: Material;
  lanternCap: Material;
  panel: Material;
  tube: Material;
  ac: Material;
  wood: Material;
}

/** Scooter ~1.8 m long along local +Z (rear) / -Z (front). Origin at ground centre. */
export function scooterKind(m: PropMats): PropKind {
  const k = new PropKind('scooter');
  const wheel = new CylinderGeometry(0.22, 0.22, 0.11, 16).rotateZ(Math.PI / 2);
  k.part(box(0.4, 0.42, 0.78), m.body, [0, 0.58, 0.36], [0, 0, 0], { tinted: true })
    .part(box(0.34, 0.11, 0.66), m.dark, [0, 0.84, 0.32])
    .part(box(0.32, 0.08, 0.52), m.dark, [0, 0.3, -0.22])
    .part(box(0.44, 0.78, 0.12), m.body, [0, 0.66, -0.56], [-0.18, 0, 0], { tinted: true })
    .part(box(0.22, 0.28, 0.24), m.body, [0, 1.06, -0.62], [0, 0, 0], { tinted: true })
    .part(box(0.7, 0.035, 0.05), m.metal, [0, 1.14, -0.6])
    .part(box(0.14, 0.08, 0.04), m.lanternCap, [0, 1.0, -0.76])
    .part(wheel, m.rubber, [0, 0.22, 0.66])
    .part(wheel, m.rubber, [0, 0.22, -0.66])
    .part(box(0.1, 0.07, 0.04), m.lantern, [0, 0.72, 0.76]);
  return k;
}

/** Wall-hung AC unit, back against the wall, facing local -Z... origin at back-centre. */
export function acKind(m: PropMats): PropKind {
  const k = new PropKind('ac');
  k.part(box(0.82, 0.56, 0.3), m.ac, [0, 0, -0.15])
    .part(new CylinderGeometry(0.2, 0.2, 0.02, 20).rotateX(Math.PI / 2), m.dark, [0.12, 0, -0.305])
    .part(box(0.86, 0.04, 0.4), m.metal, [0, -0.3, -0.2]);
  return k;
}

export function stoolKind(m: PropMats): PropKind {
  const k = new PropKind('stool');
  k.part(new CylinderGeometry(0.15, 0.18, 0.45, 12, 1, true), m.plastic, [0, 0.225, 0], [0, 0, 0], { tinted: true })
    .part(new CylinderGeometry(0.15, 0.15, 0.025, 12), m.plastic, [0, 0.45, 0], [0, 0, 0], { tinted: true });
  return k;
}

export function chairKind(m: PropMats): PropKind {
  const k = new PropKind('chair');
  k.part(box(0.42, 0.04, 0.4), m.wood, [0, 0.45, 0])
    .part(box(0.42, 0.38, 0.03), m.wood, [0, 0.68, 0.2])
    .part(box(0.4, 0.45, 0.36), m.metal, [0, 0.225, 0], [0, 0, 0], { castShadow: false });
  return k;
}

export function lanternKind(m: PropMats): PropKind {
  const k = new PropKind('lantern');
  const s = new SphereGeometry(0.2, 16, 12);
  s.scale(1, 1.15, 1);
  k.part(s, m.lantern, [0, 0, 0], [0, 0, 0], { castShadow: false })
    .part(new CylinderGeometry(0.1, 0.1, 0.06, 12), m.lanternCap, [0, 0.24, 0])
    .part(new CylinderGeometry(0.1, 0.1, 0.06, 12), m.lanternCap, [0, -0.24, 0])
    .part(new CylinderGeometry(0.008, 0.008, 0.5, 4), m.dark, [0, 0.5, 0]);
  return k;
}

/** Ceiling fluorescent fixture: housing + emissive diffuser, origin at ceiling. */
export function tubeKind(m: PropMats, len = 1.2): PropKind {
  const k = new PropKind('tube');
  k.part(box(len + 0.06, 0.05, 0.16), m.metal, [0, -0.025, 0]).part(box(len, 0.035, 0.1), m.tube, [0, -0.065, 0], [0, 0, 0], { castShadow: false });
  return k;
}

export function panelKind(m: PropMats): PropKind {
  const k = new PropKind('panel');
  k.part(box(0.62, 0.03, 0.62), m.panel, [0, -0.015, 0], [0, 0, 0], { castShadow: false });
  return k;
}

export function waterTankKind(m: PropMats): PropKind {
  const k = new PropKind('tank');
  k.part(new CylinderGeometry(0.6, 0.6, 1.3, 20), m.steel, [0, 1.35, 0])
    .part(new SphereGeometry(0.6, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.3, 1), m.steel, [0, 2.0, 0])
    .part(box(1.3, 0.08, 1.3), m.metal, [0, 0.66, 0])
    .part(box(0.06, 0.66, 0.06), m.metal, [0.55, 0.33, 0.55])
    .part(box(0.06, 0.66, 0.06), m.metal, [-0.55, 0.33, 0.55])
    .part(box(0.06, 0.66, 0.06), m.metal, [0.55, 0.33, -0.55])
    .part(box(0.06, 0.66, 0.06), m.metal, [-0.55, 0.33, -0.55]);
  return k;
}
