/**
 * Static geometry builder (owner: Level agent).
 *
 * - Every primitive is transformed to world space and gets world-metre UVs
 *   (box-projected by dominant normal), so tiled textures line up across
 *   wall segments.
 * - Geometry is merged per (material, los, nav) bucket → a handful of draw calls.
 * - Physics colliders are created immediately (cheap cuboids / ramps).
 * - `finish()` returns the merged meshes split into LOS blockers and nav meshes.
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Euler,
  Group,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Quaternion,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Game } from '../core/Game';
import type { ColliderTag } from '../types';

export interface PartOpts {
  /** add a physics collider (default true for boxes) */
  collide?: boolean;
  /** blocks line of sight (default = collide) */
  los?: boolean;
  /** walkable (navMeshSource) */
  nav?: boolean;
  /** rotation about Y (radians) around the box centre */
  rotY?: number;
  /** full rotation (overrides rotY) */
  rot?: Euler;
  castShadow?: boolean;
  tag?: ColliderTag;
  /** UV offset in metres (for façade variety) */
  uvOff?: [number, number];
}

interface Bucket {
  mat: Material;
  geos: BufferGeometry[];
  los: boolean;
  nav: boolean;
  castShadow: boolean;
}

const _m = new Matrix4();
const _q = new Quaternion();
const _p = new Vector3();
const _s = new Vector3(1, 1, 1);

export class Builder {
  readonly root: Group;
  private buckets = new Map<string, Bucket>();
  readonly navMeshes: Mesh[] = [];
  readonly losMeshes: Mesh[] = [];
  colliderCount = 0;

  constructor(private game: Game, root: Group) {
    this.root = root;
  }

  /** Box by centre + size. */
  box(mat: Material, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, o: PartOpts = {}): void {
    if (sx <= 1e-4 || sy <= 1e-4 || sz <= 1e-4) return;
    const geo = new BoxGeometry(sx, sy, sz);
    if (o.rot) _q.setFromEuler(o.rot);
    else _q.setFromAxisAngle(UP, o.rotY ?? 0);
    _p.set(cx, cy, cz);
    _m.compose(_p, _q, _s);
    geo.applyMatrix4(_m);
    worldUV(geo, o.uvOff);
    const collide = o.collide ?? true;
    this.push(mat, geo, o.los ?? collide, o.nav ?? false, o.castShadow ?? true);
    if (collide) {
      this.game.physics.addBoxAt(new Vector3(cx, cy, cz), new Vector3(sx / 2, sy / 2, sz / 2), _q.clone(), o.tag);
      this.colliderCount++;
    }
  }

  /** Axis-aligned box by min/max corners. */
  boxMM(mat: Material, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, o: PartOpts = {}): void {
    const ax = Math.min(x0, x1), bx = Math.max(x0, x1);
    const ay = Math.min(y0, y1), by = Math.max(y0, y1);
    const az = Math.min(z0, z1), bz = Math.max(z0, z1);
    this.box(mat, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, bx - ax, by - ay, bz - az, o);
  }

  /** Arbitrary geometry already in world space (no collider unless `collide`). */
  geo(mat: Material, geo: BufferGeometry, o: PartOpts = {}): void {
    worldUV(geo, o.uvOff);
    this.push(mat, geo, o.los ?? false, o.nav ?? false, o.castShadow ?? true);
    if (o.collide) {
      geo.computeBoundingBox();
      const b = geo.boundingBox!;
      const c = b.getCenter(new Vector3());
      const h = b.getSize(new Vector3()).multiplyScalar(0.5);
      this.game.physics.addBoxAt(c, h, undefined, o.tag);
      this.colliderCount++;
    }
  }

  /** Vertical quad facing +normal axis (used for big façades). */
  quad(mat: Material, center: Vector3, w: number, h: number, facing: 'px' | 'nx' | 'pz' | 'nz' | 'py', o: PartOpts = {}): void {
    const g = new PlaneGeometry(w, h);
    const r = new Euler();
    if (facing === 'px') r.set(0, Math.PI / 2, 0);
    else if (facing === 'nx') r.set(0, -Math.PI / 2, 0);
    else if (facing === 'nz') r.set(0, Math.PI, 0);
    else if (facing === 'py') r.set(-Math.PI / 2, 0, 0);
    _q.setFromEuler(r);
    _m.compose(center, _q, _s);
    g.applyMatrix4(_m);
    this.geo(mat, g, { ...o, collide: false });
  }

  /**
   * Stair ramp collider: a thin cuboid whose top surface goes from
   * (a, ya) to (b, yb) along `axis`, spanning `[l0,l1]` laterally.
   * Also adds an invisible nav mesh for the slope.
   */
  ramp(axis: 'x' | 'z', a: number, ya: number, b: number, yb: number, l0: number, l1: number, surface = 'concrete'): void {
    const len = Math.hypot(b - a, yb - ya);
    const ang = Math.atan2(yb - ya, b - a);
    const th = 0.12;
    const mid = (a + b) / 2, midY = (ya + yb) / 2, lat = (l0 + l1) / 2, w = Math.abs(l1 - l0);
    // normal of the top surface in the (axis, y) plane
    const nA = -Math.sin(ang), nY = Math.cos(ang);
    const cA = mid - (nA * th) / 2, cY = midY - (nY * th) / 2;
    let center: Vector3, half: Vector3, q: Quaternion;
    if (axis === 'x') {
      center = new Vector3(cA, cY, lat);
      half = new Vector3(len / 2, th / 2, w / 2);
      q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), ang);
    } else {
      center = new Vector3(lat, cY, cA);
      half = new Vector3(w / 2, th / 2, len / 2);
      q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -ang);
    }
    this.game.physics.addBoxAt(center, half, q);
    this.colliderCount++;
    // nav slope
    const g = new PlaneGeometry(axis === 'x' ? len : w, axis === 'x' ? w : len);
    g.rotateX(-Math.PI / 2);
    const nav = new Mesh(g);
    nav.quaternion.copy(q);
    nav.position.set(axis === 'x' ? mid : lat, midY, axis === 'x' ? lat : mid);
    nav.visible = false;
    nav.name = 'navRamp';
    nav.userData.surface = surface;
    this.root.add(nav);
    nav.updateMatrixWorld(true);
    this.navMeshes.push(nav);
  }

  private push(mat: Material, geo: BufferGeometry, los: boolean, nav: boolean, castShadow: boolean) {
    // normalise attributes: keep position/normal/uv only
    for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') geo.deleteAttribute(k);
    if (!geo.index) {
      const n = geo.getAttribute('position').count;
      geo.setIndex([...Array(n).keys()]);
    }
    const key = `${mat.uuid}|${los ? 1 : 0}|${nav ? 1 : 0}|${castShadow ? 1 : 0}`;
    let b = this.buckets.get(key);
    if (!b) {
      b = { mat, geos: [], los, nav, castShadow };
      this.buckets.set(key, b);
    }
    b.geos.push(geo);
  }

  finish(): void {
    for (const b of this.buckets.values()) {
      const merged = mergeGeometries(b.geos, false);
      b.geos.forEach((g) => g.dispose());
      if (!merged) continue;
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      const mesh = new Mesh(merged, b.mat);
      mesh.name = `static:${b.mat.name || b.mat.type}${b.los ? ':los' : ''}${b.nav ? ':nav' : ''}`;
      mesh.userData.surface = b.mat.userData.surface ?? 'concrete';
      mesh.castShadow = b.castShadow;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.root.add(mesh);
      mesh.updateMatrixWorld(true);
      if (b.los) this.losMeshes.push(mesh);
      if (b.nav) this.navMeshes.push(mesh);
    }
    this.buckets.clear();
  }
}

const UP = new Vector3(0, 1, 0);

/** Box-projected world UVs (1 uv unit = 1 m) chosen by dominant normal axis. */
export function worldUV(geo: BufferGeometry, off: [number, number] = [0, 0]): void {
  const pos = geo.getAttribute('position');
  let nrm = geo.getAttribute('normal');
  if (!nrm) {
    geo.computeVertexNormals();
    nrm = geo.getAttribute('normal');
  }
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
    let u: number, v: number;
    if (ay >= ax && ay >= az) {
      u = x;
      v = -z;
    } else if (ax >= az) {
      u = nrm.getX(i) > 0 ? -z : z;
      v = y;
    } else {
      u = nrm.getZ(i) > 0 ? x : -x;
      v = y;
    }
    uv[i * 2] = u + off[0];
    uv[i * 2 + 1] = v + off[1];
  }
  geo.setAttribute('uv', new BufferAttribute(uv, 2));
}
