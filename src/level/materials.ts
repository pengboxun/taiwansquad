/**
 * Procedural PBR textures + materials for Lane 101 (owner: Level agent).
 * Everything is generated on canvases at init — no texture downloads.
 * Textures are tileable and authored in WORLD units: geometry built by
 * `builder.ts` has UVs in metres, so `tex.repeat = 1 / metresPerTile`.
 */
import {
  CanvasTexture,
  Color,
  DoubleSide,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Vector2,
  type Texture,
} from 'three';

// ---------------------------------------------------------------------------
// noise
// ---------------------------------------------------------------------------
export function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Tileable value noise, `period` cells per unit square. x,y in [0,1). */
function vnoise(x: number, y: number, period: number, seed: number): number {
  const fx = x * period, fy = y * period;
  const ix = Math.floor(fx), iy = Math.floor(fy);
  let tx = fx - ix, ty = fy - iy;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  const x0 = ((ix % period) + period) % period, y0 = ((iy % period) + period) % period;
  const x1 = (x0 + 1) % period, y1 = (y0 + 1) % period;
  const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed), c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

function fbm(x: number, y: number, period: number, seed: number, oct = 5): number {
  let s = 0, a = 0.5, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * vnoise(x, y, period << i, seed + i * 17);
    n += a;
    a *= 0.5;
  }
  return s / n;
}

// ---------------------------------------------------------------------------
// canvas helpers
// ---------------------------------------------------------------------------
let maxAniso = 8;
export function setMaxAnisotropy(n: number) {
  maxAniso = Math.min(8, n);
}

function canvas(w: number, h = w): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

function toTex(c: HTMLCanvasElement, srgb: boolean, metresPerTile = 1): CanvasTexture {
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.anisotropy = maxAniso;
  t.repeat.set(1 / metresPerTile, 1 / metresPerTile);
  return t;
}

interface PBRMaps {
  map: CanvasTexture;
  roughnessMap?: CanvasTexture;
  normalMap?: CanvasTexture;
  emissiveMap?: CanvasTexture;
}

/**
 * Generic painter: `fn(u, v) → [r,g,b (0..1 sRGB), rough (0..1), height (0..1)]`.
 * Produces colour, roughness and a normal map derived from the height.
 */
function paint(
  size: number,
  metresPerTile: number,
  fn: (u: number, v: number, px: number, py: number) => [number, number, number, number, number],
  normalStrength = 2,
): PBRMaps {
  const [cc, cx] = canvas(size);
  const [rc, rx] = canvas(size);
  const [nc, nx] = canvas(size);
  const col = cx.createImageData(size, size);
  const rough = rx.createImageData(size, size);
  const nrm = nx.createImageData(size, size);
  const H = new Float32Array(size * size);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const [r, g, b, ro, h] = fn(px / size, py / size, px, py);
      const i = (py * size + px) * 4;
      col.data[i] = clamp255(r * 255);
      col.data[i + 1] = clamp255(g * 255);
      col.data[i + 2] = clamp255(b * 255);
      col.data[i + 3] = 255;
      rough.data[i] = rough.data[i + 1] = rough.data[i + 2] = clamp255(ro * 255);
      rough.data[i + 3] = 255;
      H[py * size + px] = h;
    }
  }
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const l = H[py * size + ((px - 1 + size) % size)], r = H[py * size + ((px + 1) % size)];
      const u = H[((py - 1 + size) % size) * size + px], d = H[((py + 1) % size) * size + px];
      let x = (l - r) * normalStrength, y = (d - u) * normalStrength, z = 1;
      const len = Math.hypot(x, y, z);
      x /= len; y /= len; z /= len;
      const i = (py * size + px) * 4;
      nrm.data[i] = (x * 0.5 + 0.5) * 255;
      nrm.data[i + 1] = (y * 0.5 + 0.5) * 255;
      nrm.data[i + 2] = (z * 0.5 + 0.5) * 255;
      nrm.data[i + 3] = 255;
    }
  }
  cx.putImageData(col, 0, 0);
  rx.putImageData(rough, 0, 0);
  nx.putImageData(nrm, 0, 0);
  return { map: toTex(cc, true, metresPerTile), roughnessMap: toTex(rc, false, metresPerTile), normalMap: toTex(nc, false, metresPerTile) };
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// texture recipes
// ---------------------------------------------------------------------------
function concreteMaps(base: [number, number, number], seed: number, metres = 2, stain = 0.25): PBRMaps {
  return paint(512, metres, (u, v) => {
    const n = fbm(u, v, 4, seed);
    const fine = vnoise(u, v, 128, seed + 5);
    const st = smooth(0.55, 0.8, fbm(u, v, 2, seed + 9, 4)) * stain;
    const k = 0.86 + n * 0.28 - st * 0.35 + (fine - 0.5) * 0.06;
    return [base[0] * k, base[1] * k, base[2] * k, 0.78 + n * 0.18 - st * 0.1, n * 0.6 + fine * 0.4];
  }, 1.2);
}

/** 二丁掛 façade tiles: 227×60 mm bricks, running bond, rain streaks. */
function facadeTileMaps(base: [number, number, number], seed: number): PBRMaps {
  const bw = 0.2375, bh = 0.0625; // incl. 5 mm grout, 1 m tile
  return paint(512, 1, (u, v) => {
    const row = Math.floor(v / bh);
    const off = row % 2 ? bw / 2 : 0;
    const col = Math.floor((u + off) / bw);
    const fx = ((u + off) % bw) / bw, fy = (v % bh) / bh;
    const grout = fx < 0.04 || fy < 0.12;
    const tv = hash2(col, row, seed);
    const streak = fbm(u, v * 0.1, 8, seed + 3, 3);
    const dirt = smooth(0.45, 0.75, streak) * 0.25 + (1 - v) * 0.0;
    let k = grout ? 0.62 : 0.88 + tv * 0.2;
    k *= 1 - dirt;
    const n = vnoise(u, v, 64, seed + 1);
    k *= 0.96 + n * 0.08;
    return [base[0] * k, base[1] * k, base[2] * k, grout ? 0.95 : 0.55 + tv * 0.2 + dirt * 0.3, grout ? 0 : 0.6 + n * 0.1];
  }, 3);
}

function tileFloorMaps(base: [number, number, number], tiles: number, seed: number, metres: number, terrazzo = false): PBRMaps {
  return paint(512, metres, (u, v) => {
    const fx = (u * tiles) % 1, fy = (v * tiles) % 1;
    const tx = Math.floor(u * tiles), ty = Math.floor(v * tiles);
    const g = 0.012 * tiles;
    const grout = fx < g || fy < g;
    const tv = hash2(tx, ty, seed);
    let k = grout ? 0.55 : 0.92 + tv * 0.1;
    let r = base[0], gg = base[1], b = base[2];
    if (terrazzo && !grout) {
      const chip = hash2(Math.floor(u * 300), Math.floor(v * 300), seed + 4);
      if (chip > 0.86) k *= 0.6 + hash2(Math.floor(u * 300), Math.floor(v * 300), seed + 8) * 0.7;
    }
    const wear = fbm(u, v, 4, seed + 2, 4);
    k *= 0.9 + wear * 0.15;
    return [r * k, gg * k, b * k, grout ? 0.9 : 0.35 + wear * 0.25, grout ? 0 : 0.5];
  }, 2);
}

function asphaltMaps(seed: number): PBRMaps {
  return paint(1024, 6, (u, v) => {
    const agg = hash2(Math.floor(u * 900), Math.floor(v * 900), seed);
    const n = fbm(u, v, 6, seed + 1);
    const puddle = smooth(0.6, 0.68, fbm(u, v, 5, seed + 7, 4));
    let k = 0.12 + n * 0.04 + (agg > 0.8 ? 0.03 : 0) - puddle * 0.02;
    const patch = smooth(0.62, 0.64, fbm(u, v, 2, seed + 11, 3)) * 0.04;
    k += patch;
    return [k, k * 1.0, k * 1.04, mix(0.62 + agg * 0.1, 0.28, puddle), puddle ? (1 - puddle) * (agg * 0.3 + n * 0.5) : agg * 0.3 + n * 0.5];
  }, 1.0);
}

function corrugatedMaps(base: [number, number, number], seed: number, rust: number): PBRMaps {
  return paint(256, 1, (u, v) => {
    const ridge = 0.5 + 0.5 * Math.sin(u * Math.PI * 2 * 13);
    const n = fbm(u, v, 4, seed);
    const r = smooth(0.6 - rust * 0.3, 0.85, n) * rust;
    const k = 0.8 + ridge * 0.2;
    const c: [number, number, number] = [mix(base[0], 0.33, r) * k, mix(base[1], 0.17, r) * k, mix(base[2], 0.08, r) * k];
    return [c[0], c[1], c[2], 0.45 + r * 0.45, ridge];
  }, 6);
}

function woodMaps(base: [number, number, number], seed: number): PBRMaps {
  return paint(256, 1, (u, v) => {
    const plank = Math.floor(u * 6);
    const grain = vnoise(u * 6 + plank * 0.3, v * 0.6, 24, seed + plank);
    const tv = hash2(plank, 0, seed);
    const k = 0.75 + grain * 0.35 + tv * 0.15;
    const gap = (u * 6) % 1 < 0.03;
    return [base[0] * k * (gap ? 0.4 : 1), base[1] * k * (gap ? 0.4 : 1), base[2] * k * (gap ? 0.4 : 1), 0.7 - grain * 0.15, grain];
  }, 1.5);
}

/** Generic apartment façade: 3 m bays × 3 m floors, 12 m tile. Returns colour/rough/emissive. */
function facadeWindowMaps(base: [number, number, number], seed: number, litRatio: number): PBRMaps {
  const size = 512;
  const ppm = size / 12;
  const [cc, cx] = canvas(size);
  const [rc, rx] = canvas(size);
  const [ec, ex] = canvas(size);
  const rnd = mulberry32(seed);
  // wall: noisy tiles
  const img = cx.createImageData(size, size);
  const rimg = rx.createImageData(size, size);
  for (let py = 0; py < size; py++)
    for (let px = 0; px < size; px++) {
      const u = px / size, v = py / size;
      const n = fbm(u, v, 8, seed);
      const streak = smooth(0.5, 0.8, fbm(u, v * 0.15, 16, seed + 5, 3)) * 0.3;
      const k = (0.85 + n * 0.25) * (1 - streak);
      const i = (py * size + px) * 4;
      img.data[i] = clamp255(base[0] * k * 255);
      img.data[i + 1] = clamp255(base[1] * k * 255);
      img.data[i + 2] = clamp255(base[2] * k * 255);
      img.data[i + 3] = 255;
      rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = 215;
      rimg.data[i + 3] = 255;
    }
  cx.putImageData(img, 0, 0);
  rx.putImageData(rimg, 0, 0);
  ex.fillStyle = '#000';
  ex.fillRect(0, 0, size, size);
  for (let fl = 0; fl < 4; fl++)
    for (let bay = 0; bay < 4; bay++) {
      const x0 = (bay * 3 + 0.6) * ppm, w = 1.8 * ppm;
      const yTop = size - (fl * 3 + 2.3) * ppm, h = 1.4 * ppm;
      // slab line / ledge
      cx.fillStyle = 'rgba(30,28,26,0.35)';
      cx.fillRect(0, size - (fl * 3) * ppm - 3, size, 4);
      // frame
      cx.fillStyle = '#3b3d3e';
      cx.fillRect(x0 - 3, yTop - 3, w + 6, h + 6);
      const lit = rnd() < litRatio;
      cx.fillStyle = lit ? '#2a2620' : '#101418';
      cx.fillRect(x0, yTop, w, h);
      cx.fillStyle = '#3b3d3e';
      cx.fillRect(x0 + w / 2 - 1.5, yTop, 3, h);
      rx.fillStyle = '#202020';
      rx.fillRect(x0, yTop, w, h);
      if (lit) {
        const pick = rnd();
        const c = pick < 0.6 ? [255, 196, 120] : pick < 0.85 ? [215, 230, 255] : [120, 160, 255];
        const g = ex.createLinearGradient(0, yTop, 0, yTop + h);
        const s = 0.55 + rnd() * 0.45;
        g.addColorStop(0, `rgb(${c[0] * s * 0.7},${c[1] * s * 0.7},${c[2] * s * 0.7})`);
        g.addColorStop(1, `rgb(${c[0] * s},${c[1] * s},${c[2] * s})`);
        ex.fillStyle = g;
        // curtain: only part lit
        const cov = rnd();
        if (cov < 0.5) ex.fillRect(x0, yTop, w, h);
        else ex.fillRect(x0 + (rnd() < 0.5 ? 0 : w * 0.5), yTop, w * 0.5, h);
      }
    }
  return { map: toTex(cc, true, 12), roughnessMap: toTex(rc, false, 12), emissiveMap: toTex(ec, true, 12) };
}

/** 鐵窗 iron grille pattern (alpha). 1 m tile. */
function grilleTexture(): CanvasTexture {
  const [c, x] = canvas(256);
  x.clearRect(0, 0, 256, 256);
  x.strokeStyle = '#fff';
  x.lineWidth = 5;
  for (let i = 0; i <= 8; i++) {
    x.beginPath();
    x.moveTo(i * 32, 0);
    x.lineTo(i * 32, 256);
    x.stroke();
  }
  x.lineWidth = 6;
  [0, 128, 256].forEach((y) => {
    x.beginPath();
    x.moveTo(0, y);
    x.lineTo(256, y);
    x.stroke();
  });
  x.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    x.beginPath();
    x.arc(i * 64 + 32, 128, 22, Math.PI, 0);
    x.stroke();
  }
  const t = toTex(c, true, 1);
  return t;
}

// ---------------------------------------------------------------------------
// material library
// ---------------------------------------------------------------------------
export interface LevelMaterials {
  asphalt: MeshStandardMaterial;
  concrete: MeshStandardMaterial;
  concreteDark: MeshStandardMaterial;
  plaster: MeshStandardMaterial;
  plasterGreen: MeshStandardMaterial;
  ceiling: MeshStandardMaterial;
  facadeBeige: MeshStandardMaterial;
  facadeGrey: MeshStandardMaterial;
  facadeBrown: MeshStandardMaterial;
  storeFloor: MeshStandardMaterial;
  terrazzo: MeshStandardMaterial;
  homeTile: MeshStandardMaterial;
  shutter: MeshStandardMaterial;
  tin: MeshStandardMaterial;
  wood: MeshStandardMaterial;
  darkWood: MeshStandardMaterial;
  metal: MeshStandardMaterial;
  ironGate: MeshStandardMaterial;
  steel: MeshStandardMaterial;
  rail: MeshStandardMaterial;
  grille: MeshStandardMaterial;
  glass: MeshStandardMaterial;
  glassStore: MeshStandardMaterial;
  doorPaint: MeshStandardMaterial;
  laminate: MeshStandardMaterial;
  whiteboard: MeshStandardMaterial;
  fabric: MeshStandardMaterial;
  mattress: MeshStandardMaterial;
  plastic: MeshStandardMaterial;
  rubber: MeshStandardMaterial;
  roofTop: MeshStandardMaterial;
  fridgeGlow: MeshStandardMaterial;
  tubeWarm: MeshStandardMaterial;
  panelCold: MeshStandardMaterial;
  stairGlow: MeshStandardMaterial;
  bulb: MeshStandardMaterial;
  shelfStock: MeshStandardMaterial;
  bgFacades: MeshStandardMaterial[];
  curb: MeshStandardMaterial;
  cable: MeshStandardMaterial;
  plank: MeshStandardMaterial;
  vanWhite: MeshStandardMaterial;
  vanBlue: MeshStandardMaterial;
  tyre: MeshStandardMaterial;
  awning: MeshStandardMaterial;
  red: MeshStandardMaterial;
}

const std = (p: ConstructorParameters<typeof MeshStandardMaterial>[0]) => new MeshStandardMaterial(p);

function withMaps(m: PBRMaps, extra: ConstructorParameters<typeof MeshStandardMaterial>[0] = {}, normal = 1): MeshStandardMaterial {
  return std({
    map: m.map,
    roughnessMap: m.roughnessMap,
    normalMap: m.normalMap,
    normalScale: new Vector2(normal, normal),
    roughness: 1,
    ...extra,
  });
}

export function createMaterials(): LevelMaterials {
  const concrete = concreteMaps([0.52, 0.51, 0.48], 11, 2);
  const concreteDark = concreteMaps([0.36, 0.36, 0.35], 12, 3, 0.4);
  const plaster = concreteMaps([0.74, 0.72, 0.67], 21, 2, 0.15);
  const plasterGreen = concreteMaps([0.55, 0.62, 0.56], 22, 2, 0.2);
  const ceiling = concreteMaps([0.78, 0.77, 0.74], 23, 2, 0.1);
  const roof = concreteMaps([0.42, 0.42, 0.4], 31, 4, 0.6);
  const tex = {
    facadeBeige: facadeTileMaps([0.62, 0.55, 0.46], 41),
    facadeGrey: facadeTileMaps([0.55, 0.55, 0.53], 42),
    facadeBrown: facadeTileMaps([0.45, 0.33, 0.27], 43),
  };
  const asphalt = asphaltMaps(51);
  const storeFloor = tileFloorMaps([0.8, 0.8, 0.78], 2, 61, 1.2);
  const terrazzo = tileFloorMaps([0.6, 0.58, 0.54], 1, 62, 1.0, true);
  const homeTile = tileFloorMaps([0.72, 0.66, 0.56], 3, 63, 0.9);
  const shutter = corrugatedMaps([0.48, 0.5, 0.5], 71, 0.25);
  shutter.map.rotation = 0;
  const tin = corrugatedMaps([0.55, 0.57, 0.56], 72, 0.7);
  const wood = woodMaps([0.5, 0.37, 0.24], 81);
  const darkWood = woodMaps([0.28, 0.19, 0.13], 82);

  const bg: MeshStandardMaterial[] = [
    facadeWindowMaps([0.55, 0.5, 0.44], 101, 0.22),
    facadeWindowMaps([0.48, 0.48, 0.47], 102, 0.16),
    facadeWindowMaps([0.42, 0.36, 0.32], 103, 0.2),
    facadeWindowMaps([0.6, 0.6, 0.57], 104, 0.12),
  ].map((m) =>
    std({ map: m.map, roughnessMap: m.roughnessMap, roughness: 1, emissiveMap: m.emissiveMap, emissive: new Color(1, 1, 1), emissiveIntensity: 2.2 }),
  );

  const grilleTex = grilleTexture();

  const mats: LevelMaterials = {
    asphalt: withMaps(asphalt, { color: 0xffffff, envMapIntensity: 0.45 }, 0.6),
    concrete: withMaps(concrete),
    concreteDark: withMaps(concreteDark),
    plaster: withMaps(plaster, {}, 0.4),
    plasterGreen: withMaps(plasterGreen, {}, 0.4),
    ceiling: withMaps(ceiling, {}, 0.3),
    facadeBeige: withMaps(tex.facadeBeige, {}, 0.8),
    facadeGrey: withMaps(tex.facadeGrey, {}, 0.8),
    facadeBrown: withMaps(tex.facadeBrown, {}, 0.8),
    storeFloor: withMaps(storeFloor, {}, 0.3),
    terrazzo: withMaps(terrazzo, {}, 0.3),
    homeTile: withMaps(homeTile, {}, 0.4),
    shutter: withMaps(shutter, { metalness: 0.55 }, 1.5),
    tin: withMaps(tin, { metalness: 0.5, side: DoubleSide }, 1.5),
    wood: withMaps(wood, {}, 0.3),
    darkWood: withMaps(darkWood, {}, 0.3),
    metal: std({ color: '#2d2f31', roughness: 0.55, metalness: 0.7 }),
    ironGate: std({ color: '#3d2523', roughness: 0.6, metalness: 0.55 }),
    steel: std({ color: '#a7abad', roughness: 0.32, metalness: 0.9 }),
    rail: std({ color: '#2a2c2c', roughness: 0.5, metalness: 0.75 }),
    grille: std({ color: '#2b2d2e', roughness: 0.5, metalness: 0.7, alphaMap: grilleTex, alphaTest: 0.5, side: DoubleSide }),
    glass: std({ color: '#0d1418', envMapIntensity: 0.5, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.55, depthWrite: false }),
    glassStore: std({ color: '#5a6a72', envMapIntensity: 0.15, roughness: 0.25, metalness: 0.0, transparent: true, opacity: 0.1, depthWrite: false }),
    doorPaint: std({ color: '#6b5a48', roughness: 0.6 }),
    laminate: std({ color: '#b8ad98', roughness: 0.55 }),
    whiteboard: std({ color: '#e8ebea', roughness: 0.15 }),
    fabric: std({ color: '#4b4f55', roughness: 0.95 }),
    mattress: std({ color: '#8a8478', roughness: 0.95 }),
    plastic: std({ color: '#8c3a33', roughness: 0.5 }),
    rubber: std({ color: '#141414', roughness: 0.85 }),
    roofTop: withMaps(roof, {}, 1),
    fridgeGlow: std({ color: '#111', emissive: new Color('#e2f2ff'), emissiveIntensity: 2.2 }),
    tubeWarm: std({ color: '#111', emissive: new Color('#fff0d0'), emissiveIntensity: 5 }),
    panelCold: std({ color: '#111', emissive: new Color('#eef6ff'), emissiveIntensity: 2.6 }),
    stairGlow: std({ color: '#2a2820', emissive: new Color('#ffcf8a'), emissiveIntensity: 1.2, roughness: 0.3 }),
    bulb: std({ color: '#111', emissive: new Color('#ffc477'), emissiveIntensity: 8 }),
    shelfStock: std({ color: '#7a6e62', roughness: 0.7 }),
    bgFacades: bg,
    curb: std({ color: '#6a6a66', roughness: 0.85 }),
    cable: std({ color: '#0c0c0c', roughness: 0.7 }),
    plank: withMaps(woodMaps([0.42, 0.33, 0.24], 83), {}, 0.6),
    vanWhite: std({ color: '#c9ccce', roughness: 0.35, metalness: 0.3 }),
    vanBlue: std({ color: '#1d2f5a', roughness: 0.4, metalness: 0.3 }),
    tyre: std({ color: '#121212', roughness: 0.9 }),
    awning: std({ color: '#5d2a24', roughness: 0.85, side: DoubleSide }),
    red: std({ color: '#5a1612', roughness: 0.6 }),
  };
  // Footstep surfaces (read by audio via mesh.userData.surface; Builder copies it onto merged meshes).
  const SURF: Partial<Record<keyof LevelMaterials, Surface>> = {
    metal: 'metal', ironGate: 'metal', steel: 'metal', rail: 'metal', grille: 'metal', tin: 'metal', shutter: 'metal',
    wood: 'wood', darkWood: 'wood', plank: 'wood', laminate: 'wood',
    storeFloor: 'tile', terrazzo: 'tile', homeTile: 'tile',
  };
  for (const [k, v] of Object.entries(mats)) {
    const s = SURF[k as keyof LevelMaterials] ?? 'concrete';
    if (Array.isArray(v)) v.forEach((mm) => (mm.userData.surface = s));
    else (v as MeshStandardMaterial).userData.surface = s;
  }
  return mats;
}

export type Surface = 'metal' | 'wood' | 'tile' | 'concrete';

// ---------------------------------------------------------------------------
// signs (Noto Sans TC canvas text)
// ---------------------------------------------------------------------------
export const SIGN_FONT = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';

/** Make sure the glyph subsets for all sign strings are downloaded before drawing. */
export async function loadSignFonts(texts: string[]): Promise<void> {
  if (!('fonts' in document)) return;
  const all = texts.join('');
  try {
    await Promise.race([
      Promise.all([document.fonts.load(`700 64px "Noto Sans TC"`, all), document.fonts.load(`400 64px "Noto Sans TC"`, all)]),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  } catch {
    /* fall back to system fonts */
  }
}

export interface SignOpts {
  vertical?: boolean;
  /** text colour (css) */
  fg: string;
  /** background (css) or null for transparent/black */
  bg?: string | null;
  /** neon glow stroke (draws blurred halo) */
  neon?: boolean;
  sub?: string;
  subColor?: string;
  weight?: 400 | 700;
  border?: string;
  /** minimum width/height ratio (pads the canvas and centres the text) */
  aspect?: number;
}

/** Canvas sign texture. Returns texture and the aspect (w/h). */
export function signTexture(text: string, o: SignOpts): { tex: Texture; aspect: number } {
  const chars = [...text];
  const cell = 128;
  const pad = 36;
  const h = o.vertical ? chars.length * cell + pad * 2 : cell + pad * 2 + (o.sub ? 56 : 0);
  const natW = o.vertical ? cell + pad * 2 : chars.length * cell + pad * 2;
  const w = Math.max(natW, Math.round(h * (o.aspect ?? 0)));
  const x0 = (w - natW) / 2;
  const [c, x] = canvas(w, h);
  if (o.bg !== null) {
    x.fillStyle = o.bg ?? '#000';
    x.fillRect(0, 0, w, h);
  }
  if (o.border) {
    x.strokeStyle = o.border;
    x.lineWidth = 10;
    x.strokeRect(10, 10, w - 20, h - 20);
  }
  x.font = `${o.weight ?? 700} ${cell * 0.86}px ${SIGN_FONT}`;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  const draw = () => {
    chars.forEach((ch, i) => {
      const cx0 = o.vertical ? w / 2 : x0 + pad + cell * i + cell / 2;
      const cy0 = o.vertical ? pad + cell * i + cell / 2 : pad + cell / 2 + 6;
      x.fillText(ch, cx0, cy0);
    });
  };
  if (o.neon) {
    x.shadowColor = o.fg;
    x.shadowBlur = 24;
    x.fillStyle = o.fg;
    draw();
    x.shadowBlur = 8;
    draw();
    x.shadowBlur = 0;
    x.fillStyle = '#ffffff';
    x.globalAlpha = 0.55;
    x.font = `${o.weight ?? 700} ${cell * 0.86}px ${SIGN_FONT}`;
    draw();
    x.globalAlpha = 1;
  } else {
    x.fillStyle = o.fg;
    draw();
  }
  if (o.sub && !o.vertical) {
    x.font = `400 40px ${SIGN_FONT}`;
    x.fillStyle = o.subColor ?? o.fg;
    x.fillText(o.sub, w / 2, h - 46);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = maxAniso;
  return { tex: t, aspect: w / h };
}
