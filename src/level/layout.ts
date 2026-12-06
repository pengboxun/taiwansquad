/**
 * Lane 101 layout (owner: Level agent).
 *
 * World frame (metres, Y up, yaw 0 = looking -Z):
 *   Lane (吳興街101巷)  x -3..3, z -30..30, opens SOUTH (+Z) onto 吳興街 (z 30..44).
 *   Target 公寓 "T"     x 3..15, z -10..8, 4 floors (1F y0, 2F y3, 3F y6, 4F y9), roof y12.
 *   防火巷 fire alley   x 3..17.4, z -13..-10 (north of T), iron fire escape x 9.5..14.3.
 *   Rear neighbour "R"  x 17.4..27, z -10..8, roof y 12.3 — Entry D plank across the
 *                       rear gap (x 15..17.4) at z = -5.
 *   Taipei 101 is placed straight down the lane (north) — see LevelSystem.
 *
 * T floor plan (every floor): shared stairwell core x 3..8.8, z -1.3..1.3 with
 * switchback flights (floor landings east x 7.2..8.8, mid landings west x 3.2..4.6),
 * hall x 8.8..15 between z ±1.3, north unit z -10..-1.3, south unit z 1.3..8.
 */
import {
  Box3,
  BoxGeometry,
  CatmullRomCurve3,
  Euler,
  Matrix4,
  Quaternion,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  PointLight,
  SpotLight,
  TubeGeometry,
  Vector3,
  type Light,
  type Material,
} from 'three';
import type { Game } from '../core/Game';
import type { EnemySpawn, EntryPoint, LevelData, SpawnPoint } from '../types';
import { Builder, worldUV, type PartOpts } from './builder';
import { LevelDoor, type DoorSpec } from './doors';
import { createMaterials, loadSignFonts, mulberry32, signTexture, type LevelMaterials, type SignOpts } from './materials';
import {
  acKind,
  chairKind,
  lanternKind,
  panelKind,
  PropKind,
  scooterKind,
  stoolKind,
  tubeKind,
  waterTankKind,
  type PropMats,
} from './props';
import { NavBuilder, type NavGraph } from './nav';

type Op = [number, number, number, number]; // along0, along1, y0, y1

export interface LaneResult {
  data: LevelData;
  doors: LevelDoor[];
  nav: NavGraph;
  tick: (t: number, dt: number) => void;
}

// --- key dimensions --------------------------------------------------------
const TX0 = 3, TX1 = 15, TZ0 = -10, TZ1 = 8;
const IX0 = 3.2, IX1 = 14.8, IZ0 = -9.8, IZ1 = 7.8;
const WT = 0.2, IT = 0.12;
const ROOF = 12, PARA = 13.1, HOUSE = 14.6;
const CEIL = 2.8; // floor-to-slab-underside
const FL = (k: number) => k * 3;

const SIGN_TEXTS = [
  '好鄰居便利店', 'GOOD NEIGHBOR MART', '明日補習班', '卡拉OK', '旅社', '當', '中醫診所', '阿嬤滷味', '福德宮',
  '吳興街101巷', '慢', '警察', 'POLICE', '金榜題名', '按摩', '牙科', '24H', '停車', '小吃', '冷氣',
];

export async function buildLane(game: Game): Promise<LaneResult> {
  await loadSignFonts(SIGN_TEXTS);
  const root = new Group();
  root.name = 'level';
  const m = createMaterials();
  const b = new Builder(game, root);
  const rng = mulberry32(2026);
  const lights: Light[] = [];
  const doors: LevelDoor[] = [];
  const ticks: ((t: number, dt: number) => void)[] = [];
  const extraLos: Mesh[] = [];

  const pm: PropMats = {
    body: new MeshStandardMaterial({ color: '#ffffff', roughness: 0.35, metalness: 0.2 }),
    dark: new MeshStandardMaterial({ color: '#161616', roughness: 0.7 }),
    rubber: m.rubber,
    metal: m.metal,
    steel: m.steel,
    plastic: new MeshStandardMaterial({ color: '#ffffff', roughness: 0.45 }),
    lantern: new MeshStandardMaterial({ color: '#300', emissive: new Color('#ff2a12'), emissiveIntensity: 3.2, roughness: 0.6 }),
    lanternCap: new MeshStandardMaterial({ color: '#3a2a10', roughness: 0.4, metalness: 0.6 }),
    panel: m.panelCold,
    tube: m.tubeWarm,
    ac: new MeshStandardMaterial({ color: '#b9b8b1', roughness: 0.6 }),
    wood: m.wood,
  };
  const P = {
    scooter: scooterKind(pm),
    ac: acKind(pm),
    stool: stoolKind(pm),
    chair: chairKind(pm),
    lantern: lanternKind(pm),
    panel: panelKind(pm),
    tubes: tubeKind({ ...pm, tube: m.panelCold }),
    tank: waterTankKind(pm),
    // product boxes on store shelves (tinted instanced cubes)
    stock: new PropKind('stock').part(new BoxGeometry(0.22, 0.26, 0.28), new MeshStandardMaterial({ color: '#fff', roughness: 0.55 }), [0, 0.13, 0], [0, 0, 0], {
      tinted: true,
      castShadow: false,
    }),
  };

  // =========================================================================
  // helpers
  // =========================================================================
  /** Wall in plane `axis` = `at`, spanning [a0,a1] along the other horizontal axis, with openings. */
  function wall(axis: 'x' | 'z', at: number, a0: number, a1: number, y0: number, y1: number, th: number, mat: Material, ops: Op[] = [], outer?: { mat: Material; dir: 1 | -1 }) {
    const pts = new Set<number>([a0, a1]);
    for (const o of ops) {
      if (o[1] <= a0 || o[0] >= a1) continue;
      pts.add(Math.max(a0, o[0]));
      pts.add(Math.min(a1, o[1]));
    }
    const xs = [...pts].sort((p, q) => p - q);
    let runStart = xs[0];
    let runSpans: [number, number][] | null = null;
    const flush = (end: number) => {
      if (!runSpans) return;
      for (const [s0, s1] of runSpans) emit(runStart, end, s0, s1);
    };
    const emit = (p: number, q: number, s0: number, s1: number) => {
      if (q - p < 1e-3 || s1 - s0 < 1e-3) return;
      const mid = (p + q) / 2, len = q - p, ym = (s0 + s1) / 2, h = s1 - s0;
      if (outer) {
        const skin = 0.025;
        const core = th - skin;
        const cOff = -outer.dir * (skin / 2);
        const sOff = outer.dir * (th / 2 - skin / 2);
        if (axis === 'x') {
          b.box(mat, at + cOff, ym, mid, core, h, len);
          b.box(outer.mat, at + sOff, ym, mid, skin, h, len, { collide: false, los: true });
        } else {
          b.box(mat, mid, ym, at + cOff, len, h, core);
          b.box(outer.mat, mid, ym, at + sOff, len, h, skin, { collide: false, los: true });
        }
      } else if (axis === 'x') b.box(mat, at, ym, mid, th, h, len);
      else b.box(mat, mid, ym, at, len, h, th);
    };
    for (let i = 0; i < xs.length - 1; i++) {
      const p = xs[i], q = xs[i + 1];
      const mid = (p + q) / 2;
      const cover = ops.filter((o) => o[0] < mid && o[1] > mid).map((o) => [Math.max(y0, o[2]), Math.min(y1, o[3])] as [number, number]).sort((u, v) => u[0] - v[0]);
      const spans: [number, number][] = [];
      let y = y0;
      for (const [c0, c1] of cover) {
        if (c0 > y) spans.push([y, c0]);
        y = Math.max(y, c1);
      }
      if (y < y1) spans.push([y, y1]);
      const same = runSpans && runSpans.length === spans.length && runSpans.every((s, j) => Math.abs(s[0] - spans[j][0]) < 1e-4 && Math.abs(s[1] - spans[j][1]) < 1e-4);
      if (!same) {
        flush(p);
        runStart = p;
        runSpans = spans;
      }
    }
    flush(xs[xs.length - 1]);
  }

  /** Window: frame + glass (+ optional grille). Returns the wall opening. */
  function win(axis: 'x' | 'z', at: number, a0: number, a1: number, y0: number, y1: number, o: { th?: number; out?: 1 | -1; grille?: 'flat' | 'cage'; glass?: Material; noGlass?: boolean } = {}): Op {
    const th = o.th ?? WT;
    const out = o.out ?? -1;
    const w = a1 - a0, h = y1 - y0, c = (a0 + a1) / 2, yc = (y0 + y1) / 2;
    const fr = 0.05;
    const frameMat = m.steel;
    const B = (al: number, y: number, sa: number, sy: number, sn: number, n = at, mat: Material = frameMat, opts: PartOpts = { collide: false, los: false }) => {
      if (axis === 'x') b.box(mat, n, y, al, sn, sy, sa, opts);
      else b.box(mat, al, y, n, sa, sy, sn, opts);
    };
    // frame
    B(c, y0 + fr / 2, w, fr, 0.08);
    B(c, y1 - fr / 2, w, fr, 0.08);
    B(a0 + fr / 2, yc, fr, h, 0.08);
    B(a1 - fr / 2, yc, fr, h, 0.08);
    B(c, yc, 0.04, h, 0.07);
    // sill (outside)
    B(c, y0 - 0.03, w + 0.12, 0.06, 0.1, at + out * (th / 2 + 0.03), m.concrete);
    // glass (collider, see-through)
    if (!o.noGlass) B(c, yc, w - 0.04, h - 0.04, 0.012, at, o.glass ?? m.glass, { collide: true, los: false, castShadow: false });
    if (o.grille === 'flat') B(c, yc, w + 0.1, h + 0.1, 0.02, at + out * (th / 2 + 0.06), m.grille, { collide: false, los: false });
    if (o.grille === 'cage') {
      const d = 0.5;
      B(c, yc + 0.05, w + 0.25, h + 0.35, d, at + out * (th / 2 + d / 2), m.grille, { collide: false, los: false });
      // cage floor plate (planters / clutter sit here)
      B(c, y0 - 0.12, w + 0.25, 0.04, d, at + out * (th / 2 + d / 2), m.metal, { collide: false, los: false });
    }
    return [a0, a1, y0, y1];
  }

  function door(spec: DoorSpec & { openDeg?: number; frameMat?: Material }): Op {
    const d = new LevelDoor(game, spec, { wood: m.doorPaint, iron: m.ironGate, steel: m.metal, handle: m.steel });
    root.add(d.mesh);
    doors.push(d);
    const w = spec.w ?? 0.9, h = spec.h ?? 2.1, th = (spec.thick ?? IT) + 0.03;
    const fm = spec.frameMat ?? m.darkWood;
    const F = (al: number, y: number, sa: number, sy: number) => {
      if (spec.axis === 'x') b.box(fm, spec.wall, y, al, th, sy, sa, { collide: false, los: false });
      else b.box(fm, al, y, spec.wall, sa, sy, th, { collide: false, los: false });
    };
    F(spec.c - w / 2 - 0.03, spec.y + h / 2, 0.06, h);
    F(spec.c + w / 2 + 0.03, spec.y + h / 2, 0.06, h);
    F(spec.c, spec.y + h + 0.03, w + 0.12, 0.06);
    return [spec.c - w / 2, spec.c + w / 2, spec.y, spec.y + h];
  }

  /** Flat floor finish (visual + nav). */
  function floor(mat: Material, x0: number, z0: number, x1: number, z1: number, y: number, collide = false) {
    b.boxMM(mat, x0, y - 0.02, z0, x1, y, z1, { collide, los: false, nav: true, castShadow: false });
  }

  /** Structural slab: ceiling below + finish on top (top surface at y). */
  function slab(top: Material, x0: number, z0: number, x1: number, z1: number, y: number) {
    b.boxMM(m.ceiling, x0, y - 0.2, z0, x1, y - 0.02, z1, { collide: false, los: true });
    b.boxMM(top, x0, y - 0.02, z0, x1, y, z1, { collide: false, los: false, nav: true, castShadow: true });
    // collider for the full slab thickness
    game.physics.addBoxAt(new Vector3((x0 + x1) / 2, y - 0.1, (z0 + z1) / 2), new Vector3(Math.abs(x1 - x0) / 2, 0.1, Math.abs(z1 - z0) / 2));
  }

  /** Concrete switchback flight along X with visible steps + ramp collider. */
  function flight(xa: number, ya: number, xb: number, yb: number, z0: number, z1: number, mat: Material, open = false) {
    const n = Math.max(2, Math.round(Math.abs(yb - ya) / 0.1667));
    const dir = Math.sign(xb - xa);
    const run = Math.abs(xb - xa), tr = run / n, rise = (yb - ya) / n;
    for (let i = 0; i < n; i++) {
      const xs = xa + dir * i * tr, xe = xs + dir * tr;
      const top = ya + (i + 1) * rise;
      if (open) {
        b.boxMM(mat, xs, top - 0.035, z0 + 0.05, xe, top, z1 - 0.05, { collide: false, los: false });
      } else b.boxMM(mat, xs, top - rise - 0.12, z0, xe, top, z1, { collide: false, los: true });
    }
    if (!open) {
      // soffit (sloped underside)
      const len = Math.hypot(run, yb - ya), ang = Math.atan2(yb - ya, xb - xa);
      const cx = (xa + xb) / 2, cy = (ya + yb) / 2 - 0.2;
      b.box(m.ceiling, cx, cy, (z0 + z1) / 2, len, 0.12, z1 - z0, { collide: false, los: true, rot: new Euler(0, 0, ang) });
    } else {
      // stringers
      for (const z of [z0 + 0.03, z1 - 0.03]) {
        const len = Math.hypot(run, yb - ya);
        const cx = (xa + xb) / 2, cy = (ya + yb) / 2 - 0.08;
        const a = Math.atan2(yb - ya, xb - xa);
        b.geo(m.rail, boxGeoRotZ(len, 0.18, 0.04, cx, cy, z, a), { castShadow: true });
      }
    }
    b.ramp('x', xa - (dir * tr) / 2, ya, xb - (dir * tr) / 2, yb, z0, z1, open ? 'metal' : (mat.userData.surface ?? 'concrete'));
  }

  function rail(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, posts = true) {
    // horizontal/sloped handrail tube + posts
    const a = new Vector3(x0, y0 + 1.0, z0), c = new Vector3(x1, y1 + 1.0, z1);
    const len = a.distanceTo(c);
    const curve = new CatmullRomCurve3([a, c]);
    b.geo(m.rail, new TubeGeometry(curve, 1, 0.025, 6), { castShadow: true });
    const mid = a.clone().lerp(c, 0.5);
    mid.y -= 0.5;
    b.geo(m.rail, new TubeGeometry(new CatmullRomCurve3([a.clone().setY(a.y - 0.5), c.clone().setY(c.y - 0.5)]), 1, 0.015, 5), { castShadow: false });
    if (posts) {
      const n = Math.max(1, Math.ceil(len / 1.2));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, z = z0 + (z1 - z0) * t;
        b.box(m.rail, x, y + 0.5, z, 0.035, 1.0, 0.035, { collide: false, los: false });
      }
    }
  }

  const signs: { mat: MeshStandardMaterial; base: number; flicker?: number }[] = [];
  function signMat(text: string, o: SignOpts, intensity: number, flicker = 0) {
    const { tex, aspect } = signTexture(text, o);
    const mat = new MeshStandardMaterial({ color: '#000', emissive: new Color('#fff'), emissiveMap: tex, emissiveIntensity: intensity, roughness: 0.35, metalness: 0.0 });
    signs.push({ mat, base: intensity, flicker });
    return { mat, aspect };
  }
  /** Sign plane. `facing`: direction the readable side faces. */
  function signPlane(text: string, o: SignOpts, intensity: number, center: Vector3, height: number, facing: 'px' | 'nx' | 'pz' | 'nz', flicker = 0, widthOverride?: number) {
    const { mat, aspect } = signMat(text, o, intensity, flicker);
    const w = widthOverride ?? height * aspect;
    const mesh = new Mesh(new PlaneGeometry(w, height), mat);
    mesh.position.copy(center);
    mesh.rotation.y = facing === 'px' ? Math.PI / 2 : facing === 'nx' ? -Math.PI / 2 : facing === 'nz' ? Math.PI : 0;
    root.add(mesh);
    return { mesh, w };
  }
  /** Projecting double-sided sign box sticking out of a façade along X (lane signs). */
  function bladeSign(text: string, o: SignOpts, intensity: number, x: number, y: number, z: number, height: number, flicker = 0) {
    const { mat, aspect } = signMat(text, { ...o, vertical: true }, intensity, flicker);
    const w = height * aspect;
    b.box(m.metal, x, y, z, w + 0.08, height + 0.08, 0.18, { collide: false, los: false });
    for (const s of [1, -1]) {
      const p = new Mesh(new PlaneGeometry(w, height), mat);
      p.position.set(x, y, z + s * 0.092);
      p.rotation.y = s > 0 ? 0 : Math.PI;
      root.add(p);
    }
    // bracket
    b.box(m.metal, x, y + height / 2 + 0.1, z, w + 0.6, 0.05, 0.05, { collide: false, los: false });
  }

  // =========================================================================
  // ground
  // =========================================================================
  const ground = new Mesh(new PlaneGeometry(420, 420).rotateX(-Math.PI / 2), m.asphalt);
  ground.receiveShadow = true;
  ground.name = 'ground';
  worldUV(ground.geometry);
  root.add(ground);
  game.physics.addBoxAt(new Vector3(0, -0.5, 0), new Vector3(210, 0.5, 210));
  // invisible walkable helpers (navMeshSource) for outdoor areas
  const navOut: Mesh[] = [];
  const navQuad = (x0: number, z0: number, x1: number, z1: number, y = 0) => {
    const q = new Mesh(new PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2));
    q.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    q.visible = false;
    q.name = 'navGround';
    q.userData.surface = 'concrete';
    root.add(q);
    q.updateMatrixWorld(true);
    navOut.push(q);
  };
  navQuad(-3, -30, 3, 30); // lane
  navQuad(-12, 30, 12, 44); // street mouth
  navQuad(3, -13, 17.4, -10); // fire alley
  navQuad(15, -10, 17.4, 8); // rear gap

  const decal = (mat: MeshStandardMaterial) => {
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -2;
    mat.polygonOffsetUnits = -2;
    return mat;
  };
  const alleyConcrete = decal(m.concreteDark.clone());
  b.boxMM(alleyConcrete, 3, 0, -13, 17.4, 0.012, -10, { collide: false, los: false, castShadow: false });
  b.boxMM(alleyConcrete, 15, 0, -10, 17.4, 0.012, 8, { collide: false, los: false, castShadow: false });
  // red no-parking lines + gutters along the lane
  const redPaint = decal(new MeshStandardMaterial({ color: '#7a1b17', roughness: 0.55 }));
  const whitePaint = decal(new MeshStandardMaterial({ color: '#b9b8b2', roughness: 0.5 }));
  for (const x of [-2.55, 2.55]) b.boxMM(redPaint, x - 0.06, 0, -30, x + 0.06, 0.006, 30, { collide: false, los: false, castShadow: false });
  for (const x of [-2.85, 2.85]) b.boxMM(m.metal, x - 0.15, 0, -30, x + 0.15, 0.008, 30, { collide: false, los: false, castShadow: false });
  // Wuxing St: centre line, stop line, zebra at lane mouth
  b.boxMM(whitePaint, -64, 0, 37.0, 64, 0.006, 37.15, { collide: false, los: false, castShadow: false });
  for (let i = 0; i < 7; i++) b.boxMM(whitePaint, -2.8 + i * 0.85, 0, 30.6, -2.3 + i * 0.85, 0.006, 33.6, { collide: false, los: false, castShadow: false });
  // 慢 painted on the road at the lane mouth (reads for traffic entering)
  {
    const { tex } = signTexture('慢', { fg: '#e8e6dc', bg: null });
    const mat = decal(new MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.5, alphaTest: 0.3 }));
    const q = new Mesh(new PlaneGeometry(1.8, 1.8).rotateX(-Math.PI / 2), mat);
    q.position.set(0, 0.008, 22.5);
    q.receiveShadow = true;
    root.add(q);
  }
  // kerbs on Wuxing St
  b.boxMM(m.curb, -64, 0, 29.6, -3.05, 0.15, 30.0, { collide: false, los: false });
  b.boxMM(m.curb, 3.05, 0, 29.6, 64, 0.15, 30.0, { collide: false, los: false });
  b.boxMM(m.curb, -64, 0, 44.0, 64, 0.15, 44.4, { collide: false, los: false });

  // =========================================================================
  // TARGET BUILDING — exterior walls
  // =========================================================================
  const opsW: Op[] = [];
  // 1F: store glazing (filled below), gate B, eatery shutter, stair windows
  opsW.push([2.7, 7.7, 0.0, 2.62]);
  opsW.push(door({ id: 'B', axis: 'x', wall: 3.1, c: 1.9, y: 0, hinge: -1, swing: 1, locked: true, lockpickable: true, breachable: false, style: 'iron', thick: WT, frameMat: m.metal, label: 'iron gate' } as DoorSpec));
  opsW.push([-9.3, -2.1, 0, 2.7]);
  for (let k = 0; k < 4; k++) opsW.push(win('x', 3.1, -0.8, 0.8, FL(k) + 2.1, FL(k) + 3.3, { glass: m.stairGlow }));
  for (let k = 1; k < 4; k++) {
    const y0 = FL(k) + 0.9, y1 = FL(k) + 2.3;
    const g: 'flat' | 'cage' | undefined = k === 2 ? 'cage' : k === 3 ? 'flat' : undefined;
    for (const [a, c] of [[2.2, 4.6], [5.0, 7.4], [-9.2, -6.6], [-5.6, -3.0]] as const) opsW.push(win('x', 3.1, a, c, y0, y1, { grille: g, out: -1 }));
  }
  wall('x', 3.1, TZ0, TZ1, 0, PARA, WT, m.plaster, opsW, { mat: m.facadeBeige, dir: -1 });
  wall('x', 3.1, -1.3, 1.3, PARA, HOUSE, WT, m.plaster, [], { mat: m.facadeBeige, dir: -1 });

  const opsE: Op[] = [];
  opsE.push(win('x', 14.9, 5.0, 6.5, 1.2, 2.2, { out: 1, grille: 'flat' }));
  opsE.push(win('x', 14.9, -7.0, -5.5, 1.2, 2.2, { out: 1, grille: 'flat' }));
  for (let k = 1; k < 4; k++) {
    const y0 = FL(k) + 0.9, y1 = FL(k) + 2.3;
    for (const [a, c] of [[3.5, 5.5], [-8.0, -6.2], [-4.4, -2.6], [-0.6, 0.6]] as const) opsE.push(win('x', 14.9, a, c, y0, y1, { out: 1, grille: 'flat' }));
  }
  opsE.push([-5.4, -4.6, ROOF - 0.01, PARA + 0.1]); // plank landing gap in parapet
  wall('x', 14.9, TZ0, TZ1, 0, PARA, WT, m.plaster, opsE, { mat: m.facadeBeige, dir: 1 });

  const opsN: Op[] = [];
  opsN.push(door({ id: 'C', axis: 'z', wall: -9.9, c: 8.4, y: 0, hinge: 1, swing: 1, locked: true, breachable: true, style: 'steel', thick: WT, frameMat: m.metal } as DoorSpec));
  opsN.push(win('z', -9.9, 12.0, 13.2, 1.2, 2.0, { out: -1, grille: 'flat' }));
  for (let k = 1; k < 4; k++) {
    const y = FL(k);
    opsN.push(door({ id: `FE${k + 1}`, axis: 'z', wall: -9.9, c: 10.1, y, hinge: -1, swing: 1, locked: k === 3, breachable: true, style: 'steel', thick: WT, frameMat: m.metal } as DoorSpec));
    opsN.push(win('z', -9.9, 5.0, 6.5, y + 0.9, y + 2.3, { out: -1, grille: 'flat' }));
    opsN.push(win('z', -9.9, 12.5, 14.0, y + 0.9, y + 2.3, { out: -1, grille: 'flat' }));
  }
  opsN.push([9.5, 10.7, ROOF - 0.01, PARA + 0.1]); // fire-escape roof gap
  wall('z', -9.9, TX0, TX1, 0, PARA, WT, m.plaster, opsN, { mat: m.facadeGrey, dir: -1 });
  wall('z', 7.9, TX0, TX1, 0, PARA, WT, m.plaster, [], { mat: m.facadeGrey, dir: 1 });
  // parapet caps
  b.boxMM(m.concrete, TX0 - 0.03, PARA, TZ0 - 0.03, TX0 + 0.23, PARA + 0.06, TZ1, { collide: false, los: false });
  b.boxMM(m.concrete, TX1 - 0.23, PARA, TZ0 - 0.03, TX1 + 0.03, PARA + 0.06, -5.4, { collide: false, los: false });
  b.boxMM(m.concrete, TX1 - 0.23, PARA, -4.6, TX1 + 0.03, PARA + 0.06, TZ1, { collide: false, los: false });
  // slab-edge bands on the lane façade (horizontal concrete ledges, typical 公寓)
  for (let k = 1; k <= 4; k++) b.boxMM(m.concrete, TX0 - 0.08, FL(k) - 0.22, TZ0, TX0, FL(k) + 0.02, TZ1, { collide: false, los: false });

  // =========================================================================
  // slabs + floor finishes
  // =========================================================================
  for (let k = 1; k <= 4; k++) {
    const y = FL(k);
    const unit = k === 4 ? m.roofTop : k === 1 ? m.storeFloor : m.homeTile;
    const hall = k === 4 ? m.roofTop : m.terrazzo;
    slab(unit, IX0, IZ0, IX1, -1.3, y);
    slab(unit, IX0, 1.3, IX1, IZ1, y);
    slab(hall, 7.2, -1.3, IX1, 1.3, y);
  }
  // 1F finishes
  floor(m.storeFloor, IX0, 2.56, 11, IZ1, 0.02);
  floor(m.concrete, 11, 2.56, IX1, IZ1, 0.02);
  floor(m.terrazzo, IX0, 1.36, IX1, 2.44, 0.02);
  floor(m.terrazzo, IX0, -1.24, IX1, 1.36, 0.02);
  floor(m.homeTile, IX0, IZ0, IX1, -1.36, 0.02);
  // stair housing roof
  b.boxMM(m.concrete, TX0, HOUSE, -1.4, 8.95, HOUSE + 0.18, 1.4);

  // =========================================================================
  // stair core
  // =========================================================================
  wall('z', -1.3, IX0, 8.8, 0, HOUSE, IT, m.plasterGreen);
  wall('z', 1.3, IX0, 8.8, 0, HOUSE, IT, m.plasterGreen);
  b.boxMM(m.plasterGreen, 4.6, 0, -0.06, 7.2, HOUSE, 0.06); // central divider wall
  b.boxMM(m.plasterGreen, 7.14, 0, 0.06, 7.26, CEIL, 1.24); // closes the space under the first flight B
  for (let k = 0; k < 4; k++) {
    const y = FL(k);
    flight(7.2, y, 4.6, y + 1.5, -1.24, -0.06, m.terrazzo);
    b.boxMM(m.terrazzo, IX0, y + 1.3, -1.24, 4.6, y + 1.5, 1.24, { nav: true });
    flight(4.6, y + 1.5, 7.2, y + 3, 0.06, 1.24, m.terrazzo);
  }
  // roof housing: east wall with roof door
  wall('x', 8.8, -1.3, 1.3, ROOF, HOUSE, IT, m.plaster, [door({ id: 'R', axis: 'x', wall: 8.8, c: 0, y: ROOF, hinge: -1, swing: 1, style: 'steel', breachable: true, frameMat: m.metal } as DoorSpec)], { mat: m.facadeGrey, dir: 1 });

  // =========================================================================
  // interior walls per floor
  // =========================================================================
  const H = (k: number) => [FL(k), FL(k) + CEIL] as const;
  // --- 1F
  {
    const [y0, y1] = H(0);
    wall('z', -1.3, 8.8, IX1, y0, y1, IT, m.plaster, [door({ id: 'K1', axis: 'z', wall: -1.3, c: 12.5, y: 0, hinge: 1, swing: 1, breachable: true, style: 'wood' })]);
    wall('z', 2.5, IX0, IX1, y0, y1, IT, m.plaster, [door({ id: 'A2', axis: 'z', wall: 2.5, c: 13.0, y: 0, hinge: -1, swing: -1, breachable: true, style: 'wood' })]);
    wall('x', 11, 2.56, IZ1, y0, y1, IT, m.plaster, [door({ id: 'A1', axis: 'x', wall: 11, c: 4.2, y: 0, hinge: -1, swing: 1, breachable: true, style: 'wood' })]);
    wall('x', 7.5, IZ0, -1.36, y0, y1, IT, m.plaster, [door({ id: 'K2', axis: 'x', wall: 7.5, c: -5.5, y: 0, hinge: -1, swing: -1, breachable: true, style: 'wood' })]);
  }
  // --- 2F cram school
  {
    const [y0, y1] = H(1);
    wall('z', -1.3, 8.8, IX1, y0, y1, IT, m.plaster, [door({ id: '2N', axis: 'z', wall: -1.3, c: 10.0, y: y0, hinge: -1, swing: -1, breachable: true, style: 'wood' })]);
    wall('z', 1.3, 8.8, IX1, y0, y1, IT, m.plaster, [[9.5, 10.9, y0, y0 + 2.2], [13.1, 14.5, y0, y0 + 2.2]]);
    wall('x', 9, IZ0, -1.36, y0, y1, IT, m.plaster, [[-6.6, -5.4, y0, y0 + 2.1]]);
  }
  // --- 3F two flats
  {
    const [y0, y1] = H(2);
    wall('z', -1.3, 8.8, IX1, y0, y1, IT, m.plaster, [door({ id: '3N', axis: 'z', wall: -1.3, c: 10.0, y: y0, hinge: -1, swing: -1, breachable: true, style: 'steel' })]);
    wall('z', 1.3, 8.8, IX1, y0, y1, IT, m.plaster, [door({ id: '3S', axis: 'z', wall: 1.3, c: 10.0, y: y0, hinge: -1, swing: 1, breachable: true, style: 'steel' })]);
    wall('x', 9, IZ0, -1.36, y0, y1, IT, m.plaster, [[-3.9, -2.9, y0, y0 + 2.1]]);
    wall('z', -5.5, 9.06, IX1, y0, y1, IT, m.plaster, [door({ id: '3N-bed', axis: 'z', wall: -5.5, c: 12.0, y: y0, hinge: -1, swing: -1, breachable: true, style: 'wood' })]);
    wall('x', 10.5, 1.36, IZ1, y0, y1, IT, m.plaster, [door({ id: '3S-bed', axis: 'x', wall: 10.5, c: 5.5, y: y0, hinge: -1, swing: 1, breachable: true, style: 'wood' })]);
  }
  // --- 4F hostage flat (north) + abandoned flat (south)
  {
    const [y0, y1] = H(3);
    wall('z', -1.3, 8.8, IX1, y0, y1, IT, m.plaster, [door({ id: '4N', axis: 'z', wall: -1.3, c: 10.0, y: y0, hinge: -1, swing: -1, breachable: true, style: 'steel' })]);
    wall('z', 1.3, 8.8, IX1, y0, y1, IT, m.plaster, [door({ id: '4S', axis: 'z', wall: 1.3, c: 10.0, y: y0, hinge: -1, swing: 1, breachable: true, style: 'steel' })]);
    wall('x', 9.4, IZ0, -1.36, y0, y1, IT, m.plaster, [[-5.2, -3.8, y0, y0 + 2.2]]);
    wall('x', 11, IZ0, -1.36, y0, y1, IT, m.plaster, [
      door({ id: '4-bed', axis: 'x', wall: 11, c: -7.8, y: y0, hinge: 1, swing: 1, breachable: true, style: 'wood' }),
      door({ id: '4-kit', axis: 'x', wall: 11, c: -3.2, y: y0, hinge: -1, swing: 1, breachable: true, style: 'wood' }),
    ]);
    wall('z', -5.8, 11.06, IX1, y0, y1, IT, m.plaster);
  }

  // =========================================================================
  // 1F store front, shutter, signage on T
  // =========================================================================
  // glazing with mullions; entrance gap z 6.0..7.6 (auto doors parked open)
  b.boxMM(m.glassStore, 3.07, 0.05, 2.72, 3.11, 2.58, 6.0, { collide: true, los: false, castShadow: false });
  b.boxMM(m.glassStore, 3.07, 0.05, 7.6, 3.11, 2.58, 7.7, { collide: true, los: false, castShadow: false });
  for (const z of [2.72, 4.35, 6.0, 7.6, 7.68]) b.boxMM(m.steel, 3.03, 0, z - 0.03, 3.15, 2.62, z + 0.03, { collide: false, los: false });
  b.boxMM(m.steel, 3.03, 2.56, 2.7, 3.15, 2.64, 7.7, { collide: false, los: false });
  // open sliding leaves stacked to the side
  b.boxMM(m.glassStore, 3.2, 0.05, 4.4, 3.24, 2.5, 5.95, { collide: false, los: false, castShadow: false });
  // store fascia sign
  {
    b.boxMM(m.metal, 2.72, 2.66, 2.6, 3.0, 3.3, 7.8, { collide: false, los: false });
    signPlane('好鄰居便利店', { fg: '#16325e', bg: '#e9ece8', sub: 'GOOD NEIGHBOR MART', subColor: '#9c2a22', border: '#9c2a22', aspect: 4.9 / 0.6 }, 2.6, new Vector3(2.71, 2.98, 5.2), 0.6, 'nx');
    // accent stripe (cold teal/blue) below sign
    const stripe = new MeshStandardMaterial({ color: '#000', emissive: new Color('#3aa0c8'), emissiveIntensity: 3.0 });
    const s = new Mesh(new PlaneGeometry(5.1, 0.05), stripe);
    s.position.set(2.705, 2.68, 5.2);
    s.rotation.y = -Math.PI / 2;
    root.add(s);
  }
  // eatery roll-down shutter + housing
  b.boxMM(m.shutter, 2.97, 0, -9.3, 3.03, 2.7, -2.1);
  b.boxMM(m.metal, 2.78, 2.7, -9.35, 3.02, 3.0, -2.05, { collide: false, los: false });
  signPlane('小吃', { fg: '#f2d9a0', bg: '#4a1c16' }, 1.4, new Vector3(2.77, 3.2, -5.7), 0.4, 'nx');
  // mailboxes + bell panel beside gate B
  b.boxMM(m.metal, 2.96, 1.1, 0.6, 3.0, 1.6, 1.25, { collide: false, los: false });
  // cram school blade sign on T façade
  bladeSign('明日補習班', { fg: '#173a8a', bg: '#d9dcd6', border: '#b3261e' }, 2.8, 2.35, 6.4, 7.75, 3.0);

  // =========================================================================
  // stair windows, AC units, cages on T
  // =========================================================================
  for (let k = 1; k < 4; k++) {
    for (const z of [3.4, -4.3]) P.ac.add(new Vector3(TX0, FL(k) + 0.42, z), Math.PI / 2);
    P.ac.add(new Vector3(TX1, FL(k) + 0.6, 2.5), Math.PI / 2 + Math.PI);
  }

  // =========================================================================
  // FIRE ESCAPE (iron) in the 防火巷
  // =========================================================================
  {
    const zA0 = -11.0, zA1 = -10.02, zB0 = -12.0, zB1 = -11.0;
    for (let k = 0; k < 4; k++) {
      const y = FL(k);
      flight(10.7, y, 13.1, y + 1.5, zA0, zA1, m.rail, true);
      b.boxMM(m.rail, 13.1, y + 1.44, zB0, 14.3, y + 1.5, zA1, { nav: true }); // mid landing grating
      flight(13.1, y + 1.5, 10.7, y + 3, zB0, zB1, m.rail, true);
      b.boxMM(m.rail, 9.5, y + 2.94, zB0, 10.7, y + 3.0, zA1, { nav: true }); // floor landing
      // rails
      rail(9.5, y + 3, zB0 + 0.02, 14.3, y + 3, zB0 + 0.02, true);
      rail(14.28, y + 1.5, zB0, 14.28, y + 1.5, zA1, false);
      rail(10.7, y, -11.0, 13.1, y + 1.5, -11.0, false);
      // support posts
      b.boxMM(m.rail, 14.22, 0, zB0, 14.3, y + 1.5, zB0 + 0.08, { collide: false, los: false });
      b.boxMM(m.rail, 9.5, 0, zB0, 9.58, y + 3, zB0 + 0.08, { collide: false, los: false });
    }
    // invisible safety colliders (railings)
    game.physics.addBoxAt(new Vector3(11.9, 7.05, -12.05), new Vector3(2.4, 6.15, 0.04));
    game.physics.addBoxAt(new Vector3(14.34, 6.6, -11.0), new Vector3(0.04, 6.6, 1.0));
    game.physics.addBoxAt(new Vector3(9.46, 8.1, -11.0), new Vector3(0.04, 5.1, 1.0));
    game.physics.addBoxAt(new Vector3(11.9, 6.6, -11.0), new Vector3(1.2, 6.6, 0.03));
    // bulb above door C
    b.box(m.bulb, 8.4, 2.55, -10.12, 0.12, 0.12, 0.12, { collide: false, los: false, castShadow: false });
  }
  // alley closing wall (east) + rear-gap wall (south)
  b.boxMM(m.concreteDark, 17.4, 0, -13, 17.6, 3.2, -10);

  // =========================================================================
  // ROOF: parapet done; tin shack 頂樓加蓋, water tanks, clutter
  // =========================================================================
  {
    const y = ROOF;
    const sh = 2.5;
    wall('z', 2.0, 9.6, 14.7, y, y + sh, 0.06, m.tin, [door({ id: 'shack', axis: 'z', wall: 2.0, c: 11.5, y, hinge: -1, swing: 1, breachable: true, style: 'wood', thick: 0.06 })]);
    wall('x', 9.6, 2.0, 7.7, y, y + sh, 0.06, m.tin, [win('x', 9.6, 4.0, 5.5, y + 1.0, y + 1.8, { th: 0.06, out: -1 })]);
    wall('x', 14.65, 2.0, 7.7, y, y + sh, 0.06, m.tin);
    wall('z', 7.7, 9.6, 14.7, y, y + sh, 0.06, m.tin);
    b.box(m.tin, 12.15, y + sh + 0.06, 4.85, 5.6, 0.04, 6.3, { rot: new Euler(0.03, 0, 0) });
    floor(m.homeTile, 9.63, 2.03, 14.62, 7.67, y + 0.02);
    // water tanks on stands (north-west), cover for the lookout
    for (const [tx, tz] of [[6.2, -7.6], [7.7, -7.6], [6.2, -6.0]] as const) {
      b.box(m.metal, tx, y + 0.33, tz, 1.3, 0.66, 1.3, { collide: true, los: false });
      b.geo(m.steel, new CylinderGeometry(0.6, 0.6, 1.4, 20).translate(tx, y + 1.36, tz), { collide: true, los: true });
    }
    // potted plants + clutter along the lane parapet
    for (let i = 0; i < 6; i++) b.box(m.plastic, 3.55, y + 0.2, 2.2 + i * 0.9, 0.5, 0.4, 0.5, { collide: true });
    b.boxMM(pm.ac, 13.4, y, -3.2, 14.6, y + 0.9, -2.6); // AC condensers
    b.boxMM(pm.ac, 13.4, y, -4.2, 14.6, y + 0.9, -3.6);
    // laundry rack poles
    b.box(m.steel, 7.0, y + 1.7, 4.5, 3.0, 0.03, 0.03, { collide: false, los: false });
    b.box(m.steel, 5.5, y + 0.85, 4.5, 0.04, 1.7, 0.04, { collide: false, los: false });
    b.box(m.steel, 8.5, y + 0.85, 4.5, 0.04, 1.7, 0.04, { collide: false, los: false });
    for (let i = 0; i < 5; i++) {
      const cloth = new MeshStandardMaterial({ color: ['#6a6f78', '#8b7d6b', '#3e4a5c', '#a09a90', '#5a3e3a'][i], roughness: 0.95, side: DoubleSide });
      b.box(cloth, 5.9 + i * 0.6, y + 1.35, 4.5, 0.45, 0.65, 0.01, { collide: false, los: false });
    }
  }

  // =========================================================================
  // ENTRY D: rear neighbour roof + plank
  // =========================================================================
  {
    const ry = 12.3;
    // building R (solid box with façade quads)
    bgBuilding(17.4, 27, -10, 8, ry, 1, true, 0.6);
    // walkable roof surface + parapet with plank gap
    floor(m.roofTop, 17.4, -10, 27, 8, ry + 0.02, true);
    const pz = (z0: number, z1: number) => b.boxMM(m.concrete, 17.4, ry, z0, 17.6, ry + 1.05, z1);
    pz(-10, -5.4);
    pz(-4.6, 8);
    b.boxMM(m.concrete, 26.8, ry, -10, 27, ry + 1.05, 8);
    b.boxMM(m.concrete, 17.4, ry, -10, 27, ry + 1.05, -9.8);
    b.boxMM(m.concrete, 17.4, ry, 7.8, 27, ry + 1.05, 8);
    // R's own stair housing (door locked — it's how the team got up here)
    b.boxMM(m.facadeGrey, 23, ry, 2, 26, ry + 2.5, 6);
    b.boxMM(m.metal, 22.95, ry, 3.6, 23.0, ry + 2.1, 4.5, { collide: false, los: false });
    P.tank.add(new Vector3(25.5, ry, -7.5));
    P.ac.add(new Vector3(17.4, 9.6, 0.5), Math.PI / 2);
    // the plank: 0.4 m wide, ~3.4 m long, from T roof (x 14.3) to R roof (x 17.7)
    const x0 = 14.3, y0 = ROOF + 0.02, x1 = 17.75, y1 = ry + 0.02;
    const len = Math.hypot(x1 - x0, y1 - y0), ang = Math.atan2(y1 - y0, x1 - x0);
    b.geo(m.plank, boxGeoRotZ(len, 0.045, 0.4, (x0 + x1) / 2, (y0 + y1) / 2 + 0.022, -5.0, ang), { castShadow: true });
    b.ramp('x', x0, y0 + 0.045, x1, y1 + 0.045, -5.2, -4.8, 'wood');
  }

  // =========================================================================
  // SURROUNDINGS: lane walls, Wuxing St, fill
  // =========================================================================
  function bgBuilding(x0: number, x1: number, z0: number, z1: number, h: number, matIdx: number, collide: boolean, uvShift = 0, pxFrom = 0) {
    const mat = m.bgFacades[matIdx % m.bgFacades.length];
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, w = x1 - x0, d = z1 - z0;
    const off: [number, number] = [Math.round(uvShift * 4) * 3, 0];
    const los = collide;
    b.quad(mat, new Vector3(x1, (h + pxFrom) / 2, cz), d, h - pxFrom, 'px', { uvOff: [off[0], pxFrom > 0 ? 0 : 0], castShadow: collide, los });
    b.quad(mat, new Vector3(x0, h / 2, cz), d, h, 'nx', { uvOff: off, castShadow: collide, los });
    b.quad(mat, new Vector3(cx, h / 2, z1), w, h, 'pz', { uvOff: off, castShadow: collide, los });
    b.quad(mat, new Vector3(cx, h / 2, z0), w, h, 'nz', { uvOff: off, castShadow: collide, los });
    b.quad(m.concreteDark, new Vector3(cx, h, cz), w, d, 'py', { castShadow: false });
    if (collide) game.physics.addBoxAt(new Vector3(cx, h / 2, cz), new Vector3(w / 2, h / 2, d / 2));
  }

  // West row (x -15..-3), lane-facing façade at x = -3
  const westBlocks: [number, number, number, number][] = [
    [18, 30, 18, 0],
    [6, 18, 15, 1],
    [-6, 6, 12, 2],
    [-18, -6, 21, 3],
    [-30, -18, 15, 0],
  ];
  westBlocks.forEach(([z0, z1, h, mi], i) => bgBuilding(-15, -3, z0, z1, h, mi, true, i * 0.37, 3.2));
  // North neighbour N (x 3..27, z -30..-13) and south neighbour S1 (z 8..30)
  bgBuilding(3, 27, -22, -13, 15, 1, true, 0.2);
  bgBuilding(3, 27, -30, -22, 12, 2, true, 0.5);
  bgBuilding(3, 27, 8, 18, 18, 3, true, 0.7);
  bgBuilding(3, 27, 18, 30, 15, 0, true, 0.9);
  // lane-end building E (low, so Taipei 101 rises above it)
  bgBuilding(-15, 27, -40, -30, 8, 2, true, 0.1);
  // Wuxing St rows
  for (let i = 0; i < 6; i++) bgBuilding(-64 + i * 21.3, -64 + (i + 1) * 21.3 - 0.6, 44.4, 58, 15 + Math.floor(rng() * 5) * 3, i, true, rng());
  for (const [x0, x1] of [[-64, -42], [-42, -27], [-27, -15], [27, 40], [40, 52], [52, 64]] as const)
    bgBuilding(x0, x1 - 0.4, 17, 29.6, 12 + Math.floor(rng() * 5) * 3, Math.floor(rng() * 4), true, rng());
  // invisible limits on Wuxing St (keep the player near the lane)
  game.physics.addBoxAt(new Vector3(-24, 3, 37), new Vector3(0.2, 3, 7.4));
  game.physics.addBoxAt(new Vector3(24, 3, 37), new Vector3(0.2, 3, 7.4));
  // city fill grid
  {
    const reserved = [
      [-15.5, -40.5, 27.5, 30],
      [-64, 29, 64, 58],
      [-64, 17, -15, 30],
      [27, 17, 64, 30],
    ];
    const cell = 12;
    for (let gx = -168; gx < 168; gx += cell)
      for (let gz = -168; gz < 168; gz += cell) {
        const x0 = gx + 0.6 + rng() * 1.2, x1 = gx + cell - 0.6 - rng() * 1.2;
        const z0 = gz + 0.6 + rng() * 1.2, z1 = gz + cell - 0.6 - rng() * 1.2;
        if (reserved.some(([a, c, d, e]) => x1 > a && x0 < d && z1 > c && z0 < e)) continue;
        const toward101 = z1 < -40 && Math.abs((x0 + x1) / 2) < 40;
        let h = 9 + Math.floor(rng() * rng() * 11) * 3;
        if (toward101) h = Math.min(h, 12 + Math.floor((-z1 - 40) / 25) * 3);
        bgBuilding(x0, x1, z0, z1, h, Math.floor(rng() * 4), false, rng());
      }
  }

  // ---- lane-side storefronts (west row ground floors) -----------------------
  {
    const xF = -3;
    // segments: [z0, z1, kind]
    const segs: [number, number, 'shutter' | 'shrine' | 'clinic' | 'dark'][] = [
      [26, 29.6, 'shutter'], [22.2, 25.8, 'clinic'], [18.4, 21.8, 'shutter'],
      [14.4, 18, 'shutter'], [10.6, 14, 'dark'], [6.4, 10.2, 'shutter'],
      [2.2, 6, 'shutter'], [-1.4, 1.8, 'shrine'], [-5.6, -1.8, 'shutter'],
      [-10, -6, 'dark'], [-14, -10.4, 'shutter'], [-17.8, -14.4, 'shutter'],
      [-22, -18.4, 'shutter'], [-26, -22.4, 'dark'], [-29.6, -26.4, 'shutter'],
    ];
    for (const [z0, z1, kind] of segs) {
      // pillar between shops
      b.boxMM(m.facadeGrey, xF - 0.05, 0, z1, xF + 0.25, 3.2, z1 + 0.4);
      // header band
      b.boxMM(m.metal, xF, 2.7, z0, xF + 0.22, 3.2, z1, { collide: false, los: false });
      if (kind === 'shutter' || kind === 'dark') {
        b.boxMM(kind === 'dark' ? m.metal : m.shutter, xF, 0, z0, xF + 0.06, 2.7, z1);
      } else if (kind === 'clinic') {
        b.boxMM(m.glass, xF, 0.1, z0, xF + 0.04, 2.6, z1, { los: false, castShadow: false });
        b.boxMM(m.plaster, xF - 3, 0, z0, xF - 2.9, 2.7, z1, { collide: false, los: false });
        signPlane('中醫診所', { fg: '#ffffff', bg: '#1d6b4a' }, 2.4, new Vector3(xF + 0.23, 2.95, (z0 + z1) / 2), 0.46, 'px');
      } else if (kind === 'shrine') {
        // small 土地公 shrine niche
        b.boxMM(m.red, xF - 1.2, 0, z0, xF, 0.04, z1, { collide: false, los: false });
        b.boxMM(m.red, xF - 1.25, 0, z0, xF - 1.2, 2.7, z1, { collide: false, los: false });
        b.boxMM(m.red, xF - 1.2, 0, z0 - 0.05, xF, 2.7, z0, { collide: false, los: false });
        b.boxMM(m.red, xF - 1.2, 0, z1, xF, 2.7, z1 + 0.05, { collide: false, los: false });
        b.boxMM(m.darkWood, xF - 1.15, 0, z0 + 0.6, xF - 0.55, 1.0, z1 - 0.6); // altar
        b.box(m.bulb, xF - 0.85, 1.2, (z0 + z1) / 2, 0.15, 0.25, 0.15, { collide: false, los: false, castShadow: false });
        b.boxMM(m.steel, xF + 0.2, 0, -0.2, xF + 0.7, 0.8, 0.3); // incense burner
        signPlane('福德宮', { fg: '#ffd27a', bg: '#7a1410' }, 3.2, new Vector3(xF + 0.23, 2.95, (z0 + z1) / 2), 0.46, 'px');
        for (const z of [z0 + 0.4, z1 - 0.4]) P.lantern.add(new Vector3(xF + 0.45, 2.3, z));
      }
    }
    // blade signs on the west row (stick out into the lane)
    bladeSign('卡拉OK', { fg: '#ff2fa0', neon: true }, 5.5, -2.45, 5.4, 12.0, 2.6, 0.0);
    bladeSign('旅社', { fg: '#ff3b2a', neon: true }, 6.0, -2.45, 8.0, -9.0, 1.8, 0.35);
    bladeSign('牙科', { fg: '#ffffff', bg: '#1d4f9a' }, 2.2, -2.45, 5.6, 15.0, 1.6);
    bladeSign('按摩', { fg: '#36f0ff', neon: true }, 5.0, -2.45, 4.8, -21.0, 1.9);
    // 當 pawnshop circle sign on N building lane façade
    {
      const { tex } = signTexture('當', { fg: '#ffffff', bg: '#a01818', border: '#ffffff' });
      const mat = new MeshStandardMaterial({ color: '#000', emissive: new Color('#fff'), emissiveMap: tex, emissiveIntensity: 3.2 });
      signs.push({ mat, base: 3.2 });
      const disc = new Mesh(new CylinderGeometry(0.55, 0.55, 0.12, 32).rotateZ(Math.PI / 2), [m.metal, mat, mat]);
      disc.position.set(2.3, 4.2, -18.0);
      disc.rotation.y = Math.PI / 2;
      root.add(disc);
    }
    // lane street-name plate at the mouth
    signPlane('吳興街101巷', { fg: '#ffffff', bg: '#1f4f8f', weight: 700 }, 1.6, new Vector3(-2.93, 2.4, 29.2), 0.32, 'px');
    // AC units + iron cages on west row lane façade (windows at z ≡ 1.5 mod 3)
    for (const [z0, z1, h] of westBlocks) {
      for (let y = 3; y < h - 1; y += 3)
        for (let z = Math.ceil((z0 - 1.5) / 3) * 3 + 1.5; z < z1 - 1; z += 3) {
          const r = rng();
          if (r < 0.45) b.box(m.grille, -2.75, y + 1.62, z, 0.5, 1.8, 2.05, { collide: false, los: false });
          if (rng() < 0.55) P.ac.add(new Vector3(-3, y + 0.42, z), -Math.PI / 2);
        }
    }
    // N + S1 lane façades (x = 3, windows at z ≡ 1.5 mod 3)
    for (const [z0, z1, h] of [[-30, -13, 12], [8, 30, 15]] as const) {
      for (let y = 3; y < h - 1; y += 3)
        for (let z = Math.ceil((z0 - 1.5) / 3) * 3 + 1.5; z < z1 - 1; z += 3) {
          if (rng() < 0.4) b.box(m.grille, 2.75, y + 1.62, z, 0.5, 1.8, 2.05, { collide: false, los: false });
          if (rng() < 0.5) P.ac.add(new Vector3(3, y + 0.42, z), Math.PI / 2);
        }
    }
    // S1 / N ground floors: shutters
    b.boxMM(m.shutter, 2.94, 0, 9.0, 3.0, 2.7, 13.0);
    b.boxMM(m.shutter, 2.94, 0, 13.6, 3.0, 2.7, 17.6);
    b.boxMM(m.metal, 2.94, 0, 18.6, 3.0, 2.7, 24.0);
    b.boxMM(m.shutter, 2.94, 0, 24.6, 3.0, 2.7, 29.4);
    b.boxMM(m.shutter, 2.94, 0, -16.4, 3.0, 2.7, -13.6);
    b.boxMM(m.metal, 2.94, 0, -22.0, 3.0, 2.7, -17.0);
    b.boxMM(m.shutter, 2.94, 0, -29.4, 3.0, 2.7, -22.6);
    // lane end wall details: a gate + wall-mounted lamp
    b.boxMM(m.metal, -1.5, 0, -30.06, 1.5, 2.4, -30.0);
  }

  // ---- overhead cables -------------------------------------------------------
  {
    const cable = (a: Vector3, c: Vector3, sag: number, r = 0.012) => {
      const mid = a.clone().lerp(c, 0.5);
      mid.y -= sag;
      const q1 = a.clone().lerp(mid, 0.5);
      q1.y -= sag * 0.25;
      const q2 = mid.clone().lerp(c, 0.5);
      q2.y -= sag * 0.25;
      b.geo(m.cable, new TubeGeometry(new CatmullRomCurve3([a, q1, mid, q2, c]), 12, r, 4), { castShadow: true });
    };
    for (const z of [24, 16.5, 9.2, 1.5, -6.5, -15, -24]) {
      const n = 2 + Math.floor(rng() * 3);
      for (let i = 0; i < n; i++) cable(new Vector3(-3, 5.2 + i * 0.35 + rng() * 0.3, z + rng() * 0.6), new Vector3(3, 5.6 + i * 0.3 + rng() * 0.4, z + rng() * 0.8 - 0.4), 0.35 + rng() * 0.3);
    }
    for (const x of [-2.6, 2.6]) for (let i = 0; i < 3; i++) cable(new Vector3(x, 4.7 + i * 0.2, 29.5), new Vector3(x, 4.8 + i * 0.25, -29.5), 0.6 + i * 0.2, 0.01);
    // junction box on a pole near the store
    b.boxMM(m.metal, -2.95, 3.8, 3.6, -2.7, 4.5, 4.1, { collide: false, los: false });
  }

  // =========================================================================
  // DRESSING
  // =========================================================================
  // ---- store interior (1F south, x 3.2..11, z 2.56..7.8)
  {
    // gondola shelves
    for (const z of [3.9, 5.7]) {
      b.boxMM(m.metal, 5.4, 0.02, z - 0.25, 9.3, 1.55, z + 0.25);
      for (const side of [-1, 1])
        for (let lvl = 0; lvl < 4; lvl++)
          for (let x = 5.55; x < 9.2; x += 0.26)
            if (rng() > 0.12) {
              const c = new Color().setHSL(rng(), 0.25 + rng() * 0.3, 0.3 + rng() * 0.35);
              P.stock.add(new Vector3(x, 0.17 + lvl * 0.36, z + side * 0.13), 0, c, 0.85 + rng() * 0.2);
            }
    }
    // fridge wall (cold glow) on x = 11 west face, z 5.0..7.7
    b.boxMM(m.metal, 10.3, 0.02, 4.95, 10.94, 2.3, 7.75);
    b.boxMM(m.fridgeGlow, 10.28, 0.15, 5.05, 10.3, 2.15, 7.65, { collide: false, los: false, castShadow: false });
    for (let z = 5.05; z < 7.7; z += 0.68) b.boxMM(m.steel, 10.25, 0.12, z - 0.02, 10.29, 2.18, z + 0.02, { collide: false, los: false });
    // counter + register near the entrance
    b.boxMM(m.laminate, 3.4, 0.02, 2.75, 3.95, 1.0, 4.8);
    b.boxMM(m.metal, 3.5, 1.0, 3.4, 3.85, 1.3, 3.8, { collide: false });
    // ceiling panels
    for (let x = 4.6; x < 10.5; x += 1.5) for (const z of [3.6, 5.2, 6.8]) P.panel.add(new Vector3(x, CEIL, z));
    // back room: boxes and shelving
    for (let i = 0; i < 4; i++) b.boxMM(m.laminate, 11.3 + i * 0.85, 0.02, 7.0, 11.9 + i * 0.85, 0.6 + (i % 2) * 0.45, 7.6);
    b.boxMM(m.metal, 14.2, 0.02, 3.2, 14.7, 2.0, 6.8);
    P.tubes.add(new Vector3(12.9, CEIL, 5.2));
  }
  // ---- 1F hall / passage / kitchen / eatery
  {
    P.tubes.add(new Vector3(6.0, CEIL, 1.9), Math.PI / 2 * 0);
    // kitchen: stainless counters along walls
    b.boxMM(m.steel, 9.4, 0.02, -9.7, 14.7, 0.9, -9.05);
    b.boxMM(m.steel, 14.05, 0.02, -8.9, 14.7, 0.9, -3.0);
    b.boxMM(m.metal, 11.5, 0.9, -9.7, 13.0, 1.0, -9.1, { collide: false }); // range
    b.boxMM(m.steel, 9.6, 0.02, -5.0, 11.4, 0.9, -4.0); // prep island (cover)
    // eatery dining: tables + stools in the dark
    for (const [x, z] of [[4.4, -8.2], [6.2, -8.2], [4.4, -4.2], [6.2, -4.2]] as const) {
      b.boxMM(m.laminate, x - 0.4, 0.72, z - 0.4, x + 0.4, 0.76, z + 0.4, { collide: true });
      for (const [dx, dz] of [[-0.55, 0], [0.55, 0]]) P.stool.add(new Vector3(x + dx, 0.02, z + dz), 0, new Color('#7a2a22'));
    }
  }
  // ---- 2F cram school
  const y2 = FL(1);
  {
    // classroom desks (rows along x, facing the whiteboard on the east wall)
    for (const zc of [2.9, 4.6, 6.3])
      for (const xr of [4.6, 5.9, 7.2, 8.5, 9.8]) {
        b.boxMM(m.laminate, xr - 0.25, y2 + 0.72, zc - 0.45, xr + 0.25, y2 + 0.75, zc + 0.45);
        b.boxMM(m.metal, xr - 0.24, y2, zc - 0.43, xr + 0.24, y2 + 0.72, zc - 0.4, { collide: false });
        b.boxMM(m.metal, xr - 0.24, y2, zc + 0.4, xr + 0.24, y2 + 0.72, zc + 0.43, { collide: false });
        b.boxMM(m.metal, xr + 0.15, y2 + 0.3, zc - 0.4, xr + 0.24, y2 + 0.72, zc + 0.4, { collide: true }); // modesty panel (cover)
        P.chair.add(new Vector3(xr - 0.45, y2 + 0.02, zc), -Math.PI / 2);
      }
    // whiteboard + teacher desk
    b.boxMM(m.metal, 14.7, y2 + 0.85, 2.6, 14.74, y2 + 2.15, 6.6, { collide: false, los: false });
    b.boxMM(m.whiteboard, 14.68, y2 + 0.9, 2.65, 14.7, y2 + 2.1, 6.55, { collide: false, los: false });
    {
      const { tex } = signTexture('金榜題名', { fg: '#b3261e', bg: '#f2efe6' });
      const mat = new MeshStandardMaterial({ map: tex, roughness: 0.8 });
      const ban = new Mesh(new PlaneGeometry(3.0, 0.75), mat);
      ban.position.set(7.0, y2 + 2.25, IZ1 - 0.01);
      ban.rotation.y = Math.PI;
      root.add(ban);
      // marker scribbles on the whiteboard
      const { tex: wt } = signTexture('明日考試', { fg: '#1d3f8c', bg: '#e8ebea', weight: 400 });
      const wb = new Mesh(new PlaneGeometry(2.2, 0.48), new MeshStandardMaterial({ map: wt, roughness: 0.2 }));
      wb.position.set(14.665, y2 + 1.7, 4.6);
      wb.rotation.y = -Math.PI / 2;
      root.add(wb);
    }
    b.boxMM(m.darkWood, 13.2, y2, 3.6, 13.8, y2 + 0.78, 5.6);
    for (let x = 4.8; x < 14; x += 2.2) for (const z of [2.9, 4.6, 6.3]) P.tubes.add(new Vector3(x, y2 + CEIL, z));
    // study room cubicles (north-west, x 3.2..9, z -9.8..-1.36)
    for (let i = 0; i < 4; i++) {
      const z = -9.0 + i * 1.6;
      b.boxMM(m.laminate, 3.25, y2 + 0.72, z, 4.0, y2 + 0.75, z + 1.2);
      b.boxMM(m.laminate, 3.25, y2, z - 0.03, 4.0, y2 + 1.3, z, { collide: true });
      P.chair.add(new Vector3(4.35, y2 + 0.02, z + 0.6), -Math.PI / 2);
    }
    b.boxMM(m.darkWood, 6.5, y2, -9.7, 8.9, y2 + 2.0, -9.3); // bookshelf
    // office: reception counter + filing cabinets
    b.boxMM(m.laminate, 12.2, y2, -3.0, 14.7, y2 + 1.05, -2.4);
    b.boxMM(m.metal, 14.2, y2, -9.6, 14.7, y2 + 1.4, -6.8);
    b.boxMM(m.darkWood, 12.0, y2, -7.6, 13.4, y2 + 0.76, -6.6);
    P.chair.add(new Vector3(12.7, y2 + 0.02, -6.1), 0);
    P.tubes.add(new Vector3(12.0, y2 + CEIL, -5.5));
  }
  // ---- 3F flats
  const y3 = FL(2);
  {
    // 3S living: sofa, TV, table; bedroom: bed, wardrobe
    b.boxMM(m.fabric, 5.0, y3, 5.0, 7.0, y3 + 0.85, 5.9);
    b.boxMM(m.darkWood, 5.0, y3, 1.42, 6.6, y3 + 0.5, 1.85);
    const tvMat = new MeshStandardMaterial({ color: '#000', emissive: new Color('#6f8cff'), emissiveIntensity: 1.8 });
    const tv = new Mesh(new PlaneGeometry(1.1, 0.62), tvMat);
    tv.position.set(5.8, y3 + 0.95, 1.8);
    root.add(tv);
    b.boxMM(m.metal, 5.2, y3 + 0.62, 1.7, 6.4, y3 + 1.28, 1.78, { collide: false });
    b.boxMM(m.laminate, 5.3, y3 + 0.42, 3.2, 6.3, y3 + 0.46, 4.0);
    b.boxMM(m.mattress, 11.0, y3, 6.2, 14.7, y3 + 0.5, 7.7);
    b.boxMM(m.darkWood, 14.1, y3, 2.0, 14.7, y3 + 2.1, 4.0);
    // 3N: kitchen zone + living + bedroom (sleeper on a floor mattress)
    b.boxMM(m.steel, 13.9, y3, -5.3, 14.7, y3 + 0.9, -1.5);
    b.boxMM(m.fabric, 3.4, y3, -8.5, 4.3, y3 + 0.85, -6.0);
    b.boxMM(m.laminate, 5.0, y3 + 0.72, -8.2, 6.2, y3 + 0.76, -7.0);
    b.boxMM(m.mattress, 12.4, y3, -9.6, 14.5, y3 + 0.2, -7.8, { collide: false, los: false });
    b.boxMM(m.darkWood, 14.1, y3, -7.4, 14.7, y3 + 2.1, -5.7); // wardrobe
    // junk crates near the 3F landing (cover for the guard)
    b.boxMM(m.laminate, 13.6, y3, -1.1, 14.6, y3 + 0.9, -0.3);
  }
  // ---- 4F hostage flat (north) + abandoned flat (south)
  const y4 = FL(3);
  {
    // living room x 3.2..9.4: sofa facing the archway, low table, bottles
    b.boxMM(m.fabric, 3.4, y4, -7.5, 4.3, y4 + 0.85, -4.0);
    b.boxMM(m.laminate, 5.0, y4 + 0.4, -6.4, 6.0, y4 + 0.45, -4.8);
    b.boxMM(m.darkWood, 8.6, y4, -9.6, 9.25, y4 + 1.8, -8.0);
    b.boxMM(m.laminate, 3.4, y4, -2.6, 4.6, y4 + 1.0, -1.6); // stacked boxes by the window
    // corridor clutter
    // back bedroom (hostage) x 11..14.8, z -9.8..-5.8
    b.boxMM(m.mattress, 13.3, y4, -9.4, 14.74, y4 + 0.55, -7.3);
    b.boxMM(m.darkWood, 13.6, y4, -6.8, 14.7, y4 + 0.8, -6.0);
    P.chair.add(new Vector3(12.0, y4 + 0.02, -9.2), Math.PI);
    // kitchen
    b.boxMM(m.steel, 13.9, y4, -5.6, 14.7, y4 + 0.9, -1.5);
    // 4S abandoned: crates and a sheet-covered sofa
    for (const [x, z, s] of [[4.2, 2.2, 0.7], [5.0, 2.3, 0.5], [13.8, 7.1, 0.8], [13.9, 6.1, 0.6], [12.0, 7.2, 0.6], [8.0, 7.3, 0.5]] as const)
      b.box(m.laminate, x, y4 + s / 2, z, s, s, s, { rotY: rng() * 0.5 });
    b.boxMM(m.mattress, 3.4, y4, 5.0, 4.3, y4 + 0.85, 7.4);
    // bare bulb over the hostage (hanging cord)
    b.box(m.cable, 12.4, y4 + 2.55, -8.4, 0.01, 0.5, 0.01, { collide: false, los: false });
    b.box(m.bulb, 12.4, y4 + 2.25, -8.4, 0.09, 0.12, 0.09, { collide: false, los: false, castShadow: false });
  }
  // stairwell fluorescent fixtures (per floor landing) — materials animated
  const stairTubeMats: MeshStandardMaterial[] = [];
  for (let k = 0; k <= 4; k++) {
    const mat = m.tubeWarm.clone();
    stairTubeMats.push(mat);
    const y = k === 4 ? HOUSE - 0.02 : FL(k) + CEIL;
    b.boxMM(m.metal, 7.5, y - 0.05, -0.7, 8.6, y, -0.5, { collide: false, los: false });
    b.boxMM(mat, 7.55, y - 0.09, -0.66, 8.55, y - 0.05, -0.54, { collide: false, los: false, castShadow: false });
  }

  // ---- lane props: scooters, food stall, police van, lamps -------------------
  {
    const cols = ['#b7b9b8', '#2b2e31', '#6e2a28', '#2e3b4f', '#d8d6d0', '#556058', '#8b8d87', '#9a8f7a', '#1c1d1f'];
    const pick = () => new Color(cols[Math.floor(rng() * cols.length)]);
    const parkW = [20.2, 19.5, 18.8, 14.4, 13.7, 9.2, 8.5, 7.8, -2.6, -11.0, -11.7, -16.2, -16.9, -17.6, -23.0, -23.7];
    for (const z of parkW) {
      const yaw = Math.PI / 2 + (rng() - 0.5) * 0.25;
      const p = new Vector3(-1.95, 0, z);
      P.scooter.add(p, yaw, pick());
      game.physics.addBoxAt(new Vector3(-1.95, 0.55, z), new Vector3(0.9, 0.55, 0.3));
    }
    const parkE = [-14.4, -15.1, -15.8, -19.6, -20.3, 12.5, 13.2];
    for (const z of parkE) {
      const yaw = -Math.PI / 2 + (rng() - 0.5) * 0.25;
      P.scooter.add(new Vector3(1.95, 0, z), yaw, pick());
      game.physics.addBoxAt(new Vector3(1.95, 0.55, z), new Vector3(0.9, 0.55, 0.3));
    }
    // ---- food stall in front of the eatery (x 1.7..2.9, z -7.6..-4.4)
    b.boxMM(m.steel, 1.85, 0, -7.4, 2.85, 0.95, -4.6);
    b.boxMM(m.glass, 1.9, 0.95, -7.3, 2.8, 1.4, -4.7, { collide: false, los: false, castShadow: false });
    b.boxMM(m.bulb, 1.95, 1.36, -7.2, 2.75, 1.39, -4.8, { collide: false, los: false, castShadow: false });
    // awning (sloped) + posts
    {
      const g = boxGeoRotZ(1.9, 0.03, 3.6, 2.0, 2.35, -6.0, 0.18);
      b.geo(m.awning, g, { castShadow: true });
      for (const z of [-7.7, -4.3]) b.box(m.steel, 1.15, 1.08, z, 0.04, 2.16, 0.04, { collide: false, los: false });
      signPlane('阿嬤滷味', { fg: '#ffe2a8', bg: '#5a1a12', border: '#e0b060' }, 3.0, new Vector3(1.1, 2.0, -6.0), 0.36, 'nx');
      signPlane('阿嬤滷味', { fg: '#ffe2a8', bg: '#5a1a12', border: '#e0b060' }, 3.0, new Vector3(2.0, 2.05, -4.15), 0.36, 'pz');
      for (const z of [-7.5, -4.5]) P.lantern.add(new Vector3(1.2, 1.75, z));
    }
    // folding tables + stools (cover in the lane)
    for (const z of [-7.2, -5.0]) {
      b.boxMM(m.laminate, -0.45, 0.7, z - 0.4, 0.45, 0.74, z + 0.4, { collide: true });
      b.boxMM(m.metal, -0.4, 0, z - 0.02, 0.4, 0.7, z + 0.02, { collide: false });
      for (const [dx, dz] of [[-0.62, -0.2], [0.62, 0.15], [0.1, 0.62]]) P.stool.add(new Vector3(dx, 0, z + dz), 0, new Color(rng() < 0.5 ? '#7d2b24' : '#2d4a6b'));
    }
    // gas cylinder + crates
    b.box(m.ironGate, 2.6, 0.45, -8.0, 0.32, 0.9, 0.32, { collide: true });
    b.boxMM(m.plastic, 2.3, 0, -3.9, 2.9, 0.6, -3.3);

    // ---- police van at the lane mouth (nose into the lane)
    {
      const vx = 1.45, vz = 26.6;
      b.boxMM(m.vanWhite, vx - 0.95, 0.38, vz - 2.55, vx + 0.95, 2.0, vz + 2.55);
      b.boxMM(m.vanWhite, vx - 0.92, 2.0, vz - 1.2, vx + 0.92, 2.15, vz + 2.5, { collide: false });
      b.boxMM(m.vanBlue, vx - 0.96, 0.95, vz - 2.5, vx + 0.96, 1.2, vz + 2.5, { collide: false, los: false });
      b.boxMM(m.glass, vx - 0.9, 1.3, vz - 2.58, vx + 0.9, 1.95, vz - 2.5, { collide: false, los: false });
      b.boxMM(m.glass, vx - 0.97, 1.35, vz - 2.3, vx + 0.97, 1.9, vz - 1.0, { collide: false, los: false });
      for (const dz of [-1.7, 1.7]) for (const dx of [-0.85, 0.85]) b.geo(m.tyre, new CylinderGeometry(0.34, 0.34, 0.24, 18).rotateZ(Math.PI / 2).translate(vx + dx, 0.34, vz + dz), {});
      const sideTxt = signTexture('警察', { fg: '#1d2f5a', bg: '#c9ccce' });
      const pt = new Mesh(new PlaneGeometry(1.0, 0.46), new MeshStandardMaterial({ map: sideTxt.tex, roughness: 0.4 }));
      pt.position.set(vx - 0.965, 1.55, vz + 0.6);
      pt.rotation.y = -Math.PI / 2;
      root.add(pt);
      // light bar
      const red = new MeshStandardMaterial({ color: '#200', emissive: new Color('#ff1a1a'), emissiveIntensity: 6 });
      const blue = new MeshStandardMaterial({ color: '#002', emissive: new Color('#1f4dff'), emissiveIntensity: 6 });
      const lb1 = new Mesh(new BoxGeometry(0.7, 0.12, 0.25), red);
      lb1.position.set(vx - 0.4, 2.12, vz - 1.9);
      const lb2 = new Mesh(new BoxGeometry(0.7, 0.12, 0.25), blue);
      lb2.position.set(vx + 0.4, 2.12, vz - 1.9);
      root.add(lb1, lb2);
      const pl = new PointLight(new Color('#ff2020'), 14, 16, 2);
      pl.position.set(vx, 2.6, vz - 2.2);
      root.add(pl);
      lights.push(pl);
      ticks.push((t) => {
        const ph = Math.floor(t * 3.2) % 4;
        const onR = ph === 0 || ph === 1, sR = ph === 0 ? 1 : 0.3;
        red.emissiveIntensity = onR ? 7 * sR + 1 : 0.2;
        blue.emissiveIntensity = !onR ? (ph === 2 ? 8 : 3) : 0.2;
        pl.color.set(onR ? '#ff2a20' : '#2a55ff');
        pl.intensity = onR ? 10 * sR + 2 : ph === 2 ? 16 : 6;
      });
    }
    // ---- street lamps (Wuxing St) emissive heads
    for (const x of [-9, 9]) {
      b.box(m.metal, x, 3.5, 30.2, 0.12, 7.0, 0.12, { collide: true });
      b.box(m.metal, x, 7.0, 31.0, 0.1, 0.1, 1.6, { collide: false, los: false });
      b.box(m.bulb, x, 6.92, 31.6, 0.35, 0.06, 0.6, { collide: false, los: false, castShadow: false });
    }
    // trash bins + recycling at the lane mouth
    b.boxMM(m.plastic, -2.85, 0, 27.0, -2.25, 1.0, 27.6);
    b.boxMM(m.vanBlue, -2.85, 0, 27.7, -2.25, 1.0, 28.3);
  }

  // =========================================================================
  // LIGHTS
  // =========================================================================
  const spot = (color: string, intensity: number, pos: Vector3, target: Vector3, angle: number, dist: number, shadow: boolean, pen = 0.6) => {
    const s = new SpotLight(new Color(color), intensity, dist, angle, pen, 2);
    s.position.copy(pos);
    s.target.position.copy(target);
    if (shadow) {
      s.castShadow = true;
      s.shadow.mapSize.set(1024, 1024);
      s.shadow.bias = -0.0005;
      s.shadow.normalBias = 0.03;
      s.shadow.camera.near = 0.2;
      s.shadow.radius = 3;
    }
    root.add(s, s.target);
    lights.push(s);
    return s;
  };
  const point = (color: string, intensity: number, pos: Vector3, dist: number) => {
    const p = new PointLight(new Color(color), intensity, dist, 2);
    p.position.copy(pos);
    root.add(p);
    lights.push(p);
    return p;
  };
  // 1) shadow: convenience store cold-white wash spilling onto the lane
  spot('#e4f0ff', 28, new Vector3(8.6, 2.7, 5.2), new Vector3(-1.5, 0, 5.0), 1.05, 22, true, 0.7);
  point('#e9f3ff', 4, new Vector3(7.0, 2.4, 4.8), 10);
  // 2) shadow: sodium lamp on the west wall mid-lane
  b.box(m.metal, -2.3, 6.05, -2.0, 1.4, 0.08, 0.08, { collide: false, los: false });
  b.box(m.bulb, -1.65, 5.95, -2.0, 0.45, 0.08, 0.22, { collide: false, los: false, castShadow: false });
  spot('#ffb46b', 140, new Vector3(-1.65, 5.9, -2.0), new Vector3(0.8, 0, -2.5), 1.15, 24, true, 0.8);
  // 3) shadow: bare bulb over the hostage
  const bulbLight = spot('#ffc477', 22, new Vector3(12.4, FL(3) + 2.18, -8.4), new Vector3(12.4, FL(3), -8.4), 1.25, 8, true, 0.9);
  // non-shadow points
  point('#ffb46b', 26, new Vector3(9, 6.6, 31.4), 22); // Wuxing St lamp near the mouth
  point('#ffb070', 5, new Vector3(1.6, 1.9, -6.0), 7); // food stall
  point('#ff2fa0', 7, new Vector3(-1.7, 5.4, 12.0), 9); // karaoke neon spill
  point('#36d8ff', 6, new Vector3(-1.9, 4.8, -21.0), 9); // massage neon spill
  point('#ff3018', 4, new Vector3(-2.3, 2.0, 0.2), 6); // shrine lanterns
  point('#ffc58a', 3.5, new Vector3(8.4, 2.4, -10.6), 7); // alley bulb above door C
  point('#e6efff', 12, new Vector3(8.5, y2 + 2.5, 4.8), 14); // classroom
  const tvLight = point('#6f8cff', 1.8, new Vector3(5.8, y3 + 1.1, 2.4), 6); // 3S TV
  point('#ffc477', 4, new Vector3(12.2, ROOF + 2.3, 4.8), 8); // roof shack bulb
  const stairLights: PointLight[] = [];
  for (let k = 0; k < 4; k++) stairLights.push(point('#ffdca8', 4.5, new Vector3(8.0, FL(k) + 2.5, -0.2), 9));

  // =========================================================================
  // finalize props
  // =========================================================================
  for (const k of Object.values(P)) k.build(root);
  b.finish();

  // ---- animations
  const flickRng = mulberry32(7);
  const stairState = stairLights.map(() => ({ v: 1, t: 0 }));
  ticks.push((t, dt) => {
    // stairwell tubes: steady hum with dips; 3F tube is dying
    stairLights.forEach((l, i) => {
      const s = stairState[i];
      s.t -= dt;
      if (s.t <= 0) {
        const dying = i === 2;
        s.v = flickRng() < (dying ? 0.45 : 0.06) ? flickRng() * 0.3 : 0.85 + flickRng() * 0.15;
        s.t = dying ? 0.03 + flickRng() * 0.25 : 0.05 + flickRng() * 1.6;
      }
      l.intensity = 4.5 * s.v;
      stairTubeMats[i].emissiveIntensity = 5 * s.v;
    });
    stairTubeMats[4].emissiveIntensity = 0.1;
    // neon flicker
    for (const s of signs) {
      if (!s.flicker) continue;
      const n = Math.sin(t * 37.0) * Math.sin(t * 13.3 + 1.7);
      s.mat.emissiveIntensity = n > 1 - s.flicker * 0.5 ? s.base * 0.15 : s.base;
    }
    // TV flicker
    const tv = 0.6 + 0.4 * Math.sin(t * 7.3) * Math.sin(t * 2.1 + 0.5);
    tvLight.intensity = 1.8 * tv;
    // bulb sway
    bulbLight.intensity = 22 * (0.93 + 0.07 * Math.sin(t * 2.3));
  });

  // =========================================================================
  // SPAWNS, ENTRIES, ROUTES, ENEMIES
  // =========================================================================
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
  const playerSpawns: SpawnPoint[] = [
    { name: 'lane-south', pos: v(-1.0, 0, 24.5), yaw: 0 },
    // back from the parapet: the roof lookout (lookoutRange 40 × dark factor ≈ 17 m) must not
    // spot a player who has only just spawned; crossing the plank still has to be timed.
    { name: 'roof-east', pos: v(23.0, 12.32, -5.0), yaw: Math.PI / 2 },
    { name: 'lane-store', pos: v(0.6, 0, 9.5), yaw: -Math.PI / 4 },
    { name: 'alley-mouth', pos: v(1.0, 0, -11.5), yaw: -Math.PI / 2 },
  ];
  const entries: EntryPoint[] = [
    { id: 'A', label: 'A — 便利商店後門 Store back room', pos: v(3.6, 0, 6.8), spawn: 'lane-south', doorId: 'A1' },
    { id: 'B', label: 'B — 公寓鐵門 Iron gate (lockpick)', pos: v(2.7, 0, 1.9), spawn: 'lane-south', doorId: 'B' },
    { id: 'C', label: 'C — 防火巷廚房門 Kitchen door (breach)', pos: v(8.4, 0, -10.6), spawn: 'lane-south', doorId: 'C' },
    { id: 'D', label: 'D — 屋頂木板 Rooftop plank', pos: v(16.0, 12.2, -5.0), spawn: 'roof-east', doorId: 'R' },
  ];
  const patrolRoutes: Record<string, Vector3[]> = {
    // 2F loop A: hall → classroom west opening → back aisle → front aisle → east opening → hall
    '2F-classroom': [v(9.8, y2, 0.2), v(10.2, y2, 2.0), v(3.8, y2, 2.0), v(3.8, y2, 5.45), v(11.2, y2, 5.45), v(12.4, y2, 4.2), v(13.8, y2, 2.0), v(13.4, y2, 0.2)],
    // 2F loop B: office ↔ study room
    '2F-office': [v(10.0, y2, -2.1), v(12.5, y2, -4.8), v(10.2, y2, -8.9), v(9.6, y2, -6.0), v(6.0, y2, -6.0), v(5.0, y2, -3.0), v(5.0, y2, -8.6), v(6.0, y2, -6.0), v(9.6, y2, -6.0), v(12.5, y2, -4.8)],
    // 1F service loop: hall ↔ kitchen ↔ back room door
    '1F-service': [v(9.8, 0, 0.6), v(12.5, 0, 0.0), v(12.5, 0, -2.2), v(12.0, 0, -6.6), v(8.6, 0, -7.6), v(12.0, 0, -6.6), v(12.5, 0, -2.2), v(13.0, 0, 1.8), v(9.8, 0, 1.9)],
    // roof lookout: lane side ↔ tanks ↔ plank side ↔ fire-escape gap
    'roof-watch': [v(4.2, ROOF, -3.2), v(4.2, ROOF, -9.2), v(9.4, ROOF, -9.2), v(13.0, ROOF, -5.0), v(11.0, ROOF, -0.5), v(9.2, ROOF, 1.75), v(6.5, ROOF, 3.2), v(9.2, ROOF, 1.75), v(11.0, ROOF, -0.5), v(9.4, ROOF, -2.6)],
  };
  const enemySpawns: EnemySpawn[] = [
    { id: 'e1', role: 'patrol', pos: v(9.8, y2, 0.2), yaw: 0, route: '2F-classroom' },
    { id: 'e2', role: 'patrol', pos: v(12.5, y2, -4.8), yaw: Math.PI, route: '2F-office' },
    { id: 'e3', role: 'guard', pos: v(12.6, y3, 0.0), yaw: Math.PI / 2 },
    { id: 'e4', role: 'sleeper', pos: v(13.4, y3, -8.7), yaw: Math.PI / 2 },
    { id: 'e5', role: 'guard', pos: v(6.6, y4, -3.6), yaw: -Math.PI / 2 - 0.3 },
    { id: 'e6', role: 'executioner', pos: v(12.6, y4, -8.2), yaw: Math.PI / 2 + 0.6 },
    { id: 'e7', role: 'lookout', pos: v(4.2, ROOF, -3.2), yaw: Math.PI, route: 'roof-watch' },
    { id: 'e8', role: 'patrol', pos: v(9.8, 0, 0.6), yaw: Math.PI, route: '1F-service' },
  ];
  const hostagePos = v(12.0, y4, -9.15);
  const extractionZone = new Box3(v(-3, 0, 21.5), v(3, 3, 30));

  // =========================================================================
  // NAV GRAPH (see nav.ts for the contract)
  // =========================================================================
  const nav = buildNavGraph();

  // LOS blockers: merged static meshes + door panels + extra
  const losBlockers = [...b.losMeshes, ...doors.map((d) => d.panel), ...extraLos];
  const navMeshSource = [...b.navMeshes, ...navOut];

  const data: LevelData = {
    root,
    playerSpawns,
    entries,
    doors,
    patrolRoutes,
    enemySpawns,
    hostagePos,
    extractionZone,
    navMeshSource,
    losBlockers,
    lights,
  };
  return {
    data,
    doors,
    nav,
    tick: (t, dt) => {
      for (const d of doors) d.update(dt);
      for (const f of ticks) f(t, dt);
    },
  };
}

// ---------------------------------------------------------------------------
/** Box geometry rotated about Z by `ang` and translated (for sloped stringers, plank, awning). */
function boxGeoRotZ(sx: number, sy: number, sz: number, cx: number, cy: number, cz: number, ang: number) {
  const g = new BoxGeometry(sx, sy, sz);
  g.applyMatrix4(new Matrix4().compose(new Vector3(cx, cy, cz), new Quaternion().setFromEuler(new Euler(0, 0, ang)), new Vector3(1, 1, 1)));
  return g;
}

// ---------------------------------------------------------------------------
function buildNavGraph(): NavGraph {
  const n = new NavBuilder();
  // ---- outdoors (y 0)
  n.chain('street', [0, 0, 36], 'lane-mouth', [0, 0, 26], 'lane-s', [0, 0, 18], 'lane-store', [0.4, 0, 9.5], 'lane-gate', [0.4, 0, 1.9], 'lane-mid', [0, 0, -3.0], 'lane-stall', [-0.2, 0, -8.6], 'lane-alley', [0.0, 0, -11.5], 'lane-n', [0, 0, -20], 'lane-end', [0, 0, -27]);
  n.chain('lane-store', 'store-door-out', [2.4, 0, 6.8]);
  n.chain('lane-gate', 'B-out', [2.4, 0, 1.9]);
  n.chain('lane-alley', 'alley-w', [4.5, 0, -11.5], 'C-out', [8.4, 0, -10.7], 'fe-base', [10.1, 0, -10.9]);
  n.chain('alley-w', 'alley-mid', [7.0, 0, -12.45], 'alley-e', [11.0, 0, -12.5], 'alley-gap', [16.2, 0, -11.5], 'reargap', [16.2, 0, -2.0]);
  n.link('C-out', 'alley-mid');
  // ---- 1F store (Entry A)
  n.chain('store-door-out', 'store-in', [4.2, 0, 6.8], 'store-aisle', [5.0, 0, 4.8], 'store-mid', [9.85, 0, 4.8], 'A1-w', [10.5, 0, 4.2], 'A1-e', [11.6, 0, 4.2], 'backroom', [12.8, 0, 4.6], 'A2-s', [13.0, 0, 3.2], 'A2-n', [13.0, 0, 1.8]);
  n.chain('store-in', 'store-front', [9.6, 0, 6.8], 'store-mid');
  n.chain('store-in', 'store-w', [4.8, 0, 3.1], 'store-counter', [9.5, 0, 3.1], 'A1-w');
  // ---- 1F passage / hall (Entry B) + kitchen (Entry C)
  n.chain('B-out', 'B-in', [3.7, 0, 1.9], 'passage', [6.2, 0, 1.9], 'hall0-sw', [9.8, 0, 1.9], 'hall0-w', [9.8, 0, 0.0], 'st0', [8.0, 0, -0.6]);
  n.chain('hall0-sw', 'A2-n');
  n.chain('hall0-w', 'hall0-c', [12.5, 0, 0.0], 'hall0-e', [14.2, 0, 0.4]);
  n.link('A2-n', 'hall0-c');
  n.chain('hall0-c', 'K1-s', [12.5, 0, -0.6], 'K1-n', [12.5, 0, -2.2], 'kitchen', [12.2, 0, -6.6], 'C-in', [8.4, 0, -9.0], 'C-out');
  n.chain('kitchen', 'kitchen-w', [8.6, 0, -7.6], 'C-in');
  n.chain('kitchen-w', 'K2-e', [8.0, 0, -5.5], 'K2-w', [7.0, 0, -5.5], 'eatery', [5.3, 0, -6.2]);
  // ---- stairwell: floor landings st0..st4, each flight split into its lane
  for (let k = 0; k < 4; k++) {
    const y = k * 3;
    n.chain(`st${k}`, `fa${k}-b`, [7.3, y, -0.65], `fa${k}-t`, [4.4, y + 1.5, -0.65], `mid${k}`, [3.9, y + 1.5, 0], `fb${k}-b`, [4.4, y + 1.5, 0.65], `fb${k}-t`, [7.3, y + 3, 0.65], `st${k + 1}`, [8.0, y + 3, 0.0]);
  }
  // ---- upper halls (2F..4F)
  for (let k = 1; k <= 3; k++) {
    const y = k * 3;
    n.chain(`st${k}`, `hall${k}-w`, [9.6, y, 0.0], `hall${k}-c`, [12.2, y, 0.0], `hall${k}-e`, [13.9, y, 0.2]);
    n.chain(`hall${k}-w`, `N${k}-out`, [10.0, y, -0.6], `N${k}-in`, [10.0, y, -2.1]);
    if (k >= 2) n.chain(`hall${k}-w`, `S${k}-out`, [10.0, y, 0.6], `S${k}-in`, [10.0, y, 2.1]);
  }
  // ---- 2F cram school (classroom south, office + study north)
  n.chain('hall1-w', 'cl-o1-out', [10.2, 3, 0.5], 'cl-o1-in', [10.2, 3, 2.0], 'cl-front-w', [3.8, 3, 2.0]);
  n.chain('hall1-e', 'cl-o2-out', [13.8, 3, 0.5], 'cl-o2-in', [13.8, 3, 2.0], 'cl-teacher', [12.4, 3, 4.2], 'cl-aisle2-e', [11.2, 3, 5.45], 'cl-aisle2-w', [3.8, 3, 5.45], 'cl-back-n', [3.8, 3, 3.75], 'cl-front-w');
  n.link('cl-o1-in', 'cl-o2-in');
  n.chain('cl-aisle2-w', 'cl-back-s', [3.8, 3, 7.25], 'cl-rear', [11.2, 3, 7.25], 'cl-teacher');
  n.chain('cl-back-n', 'cl-aisle1-e', [11.2, 3, 3.75], 'cl-teacher');
  n.chain('N1-in', 'office', [12.5, 3, -4.8], 'office-fe', [10.2, 3, -8.9], 'FE2-in', [10.1, 3, -9.3]);
  n.chain('office', 'office-w', [9.6, 3, -6.0], 'study-e', [8.4, 3, -6.0], 'study', [6.0, 3, -6.0], 'study-s', [5.0, 3, -3.0]);
  n.chain('study', 'study-n', [5.0, 3, -8.6]);
  n.link('office-fe', 'office-w');
  n.link('N1-in', 'office-w');
  // ---- 3F flats
  n.chain('N2-in', 'k3n', [11.8, 6, -3.4], 'bed3n-s', [12.0, 6, -4.8], 'bed3n-n', [12.0, 6, -6.2], 'bed3n', [11.6, 6, -8.2], 'FE3-in', [10.1, 6, -9.3]);
  n.chain('N2-in', 'liv3n-e', [9.6, 6, -3.4], 'liv3n-w', [8.4, 6, -3.4], 'liv3n', [6.5, 6, -5.5]);
  n.link('k3n', 'liv3n-e');
  n.chain('S2-in', 'liv3s', [7.6, 6, 4.2], 'bed3s-w', [10.0, 6, 5.5], 'bed3s-e', [11.0, 6, 5.5], 'bed3s', [12.5, 6, 4.4]);
  n.link('S2-in', 'bed3s-w');
  // ---- 4F hostage flat (north) + abandoned flat (south)
  n.chain('N3-in', 'cor-n', [10.2, 9, -2.6], 'cor-m', [10.2, 9, -4.5], 'cor-s', [10.2, 9, -7.8], 'FE4-in', [10.1, 9, -9.2]);
  n.chain('cor-m', 'arch-e', [9.9, 9, -4.5], 'arch-w', [8.9, 9, -4.5], 'liv4', [7.0, 9, -4.0], 'liv4-n', [6.5, 9, -8.4]);
  n.chain('liv4', 'liv4-s', [6.0, 9, -2.2]);
  n.chain('cor-s', 'hb-w', [10.5, 9, -7.8], 'hb-e', [11.6, 9, -7.8], 'hostage-room', [12.4, 9, -7.0]);
  n.chain('cor-n', 'kit4-w', [10.5, 9, -3.2], 'kit4-e', [11.6, 9, -3.2], 'kit4', [12.8, 9, -3.6]);
  n.chain('S3-in', 's4', [7.2, 9, 4.6], 's4-e', [12.8, 9, 5.0]);
  n.link('S3-in', 's4-e');
  // ---- roof
  n.chain('st4', 'R-in', [8.35, 12, 0.0], 'R-out', [9.4, 12, 0.0], 'roof-e', [11.2, 12, -0.5], 'roof-n', [12.0, 12, -5.0], 'roof-plank-w', [14.0, 12, -5.0], 'plank-mid', [16.0, 12.2, -5.0], 'roof-plank-e', [18.2, 12.32, -5.0], 'D-spawn', [19.4, 12.32, -5.0]);
  n.chain('roof-e', 'roof-ne', [9.4, 12, -2.6], 'roof-nw', [4.2, 12, -3.2], 'roof-nw2', [4.2, 12, -9.2], 'roof-fe', [10.1, 12, -9.2], 'roof-n');
  n.link('roof-ne', 'roof-n');
  n.chain('R-out', 'roof-s', [9.2, 12, 1.75], 'shack-out', [11.5, 12, 1.4], 'shack-in', [11.5, 12, 2.7], 'shack', [12.2, 12, 4.8]);
  n.chain('roof-s', 'roof-sw', [6.5, 12, 3.2]);
  n.link('roof-s', 'roof-e');
  // ---- fire escape (floor landings fe0..fe4 at x 10.1; flights split into lanes)
  n.node('fe0', [10.1, 0, -10.6]);
  n.link('fe-base', 'fe0');
  for (let k = 0; k < 4; k++) {
    const y = k * 3;
    n.chain(`fe${k}`, `fe${k}-1b`, [10.9, y, -10.5], `fe${k}-1t`, [12.9, y + 1.5, -10.5], `fe${k}-m`, [13.7, y + 1.5, -11.0], `fe${k}-2b`, [12.9, y + 1.5, -11.5], `fe${k}-2t`, [10.9, y + 3, -11.5], `fe${k + 1}`, [10.1, y + 3, -11.0]);
  }
  n.link('fe1', 'FE2-in');
  n.link('fe2', 'FE3-in');
  n.link('fe3', 'FE4-in');
  n.link('fe4', 'roof-fe');
  return n.build({
    B: ['B-out', 'B-in'],
    C: ['C-out', 'C-in'],
    A1: ['A1-w', 'A1-e'],
    A2: ['A2-s', 'A2-n'],
    K1: ['K1-s', 'K1-n'],
    K2: ['K2-e', 'K2-w'],
    '2N': ['N1-out', 'N1-in'],
    '3N': ['N2-out', 'N2-in'],
    '4N': ['N3-out', 'N3-in'],
    '3S': ['S2-out', 'S2-in'],
    '4S': ['S3-out', 'S3-in'],
    FE2: ['fe1', 'FE2-in'],
    FE3: ['fe2', 'FE3-in'],
    FE4: ['fe3', 'FE4-in'],
    '3N-bed': ['bed3n-s', 'bed3n-n'],
    '3S-bed': ['bed3s-w', 'bed3s-e'],
    '4-bed': ['hb-w', 'hb-e'],
    '4-kit': ['kit4-w', 'kit4-e'],
    R: ['R-in', 'R-out'],
    shack: ['shack-out', 'shack-in'],
  });
}
