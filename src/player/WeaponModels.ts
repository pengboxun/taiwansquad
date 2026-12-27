/**
 * Procedural first-person weapon models (owner: Player & Weapons).
 * Built from three primitives at real-world scale (metres). Local frame:
 *   -Z = muzzle direction, +Y = up, origin = bore axis at the rear of the
 *   grip area (roughly where the firing hand sits).
 * Each builder returns the group plus anchor objects the system animates
 * (muzzle, magazine, slide/bolt) and `sightHeight` = height of the sight
 * line above the origin (used to centre the gun when aiming down sights).
 */
import {
  BoxGeometry,
  CanvasTexture,
  CapsuleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  RepeatWrapping,
  SRGBColorSpace,
  TorusGeometry,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export interface WeaponModel {
  root: Group;
  muzzle: Object3D;
  mag: Object3D;
  /** Moving part animated on each shot (pistol slide / carbine bolt carrier / shotgun pump). */
  slide: Object3D;
  /** Optional rotating barrel cluster (minigun). */
  spinner?: Object3D;
  sightHeight: number;
  /** Distance of the sight line's rear aperture from origin along -Z (eye relief reference). */
  sightZ: number;
}

export type SleevePattern = 'swat' | 'stealth' | 'camo' | 'urban';

export interface SoldierHandsTheme {
  pattern: SleevePattern;
  sleeveHex: number;
  cuffHex: number;
  gloveHex: number;
  knuckleHex: number;
  accentHex: number;
}

// --- materials (shared, PBR) -------------------------------------------------
// The lane is dark and scene.environmentIntensity is low, so the viewmodel
// materials get a higher envMapIntensity to keep metal edges readable.
const ENV = 1.6;
export const MAT = {
  polymer: new MeshStandardMaterial({ color: 0x2a2b2e, roughness: 0.68, metalness: 0.0, envMapIntensity: ENV, name: 'vm-polymer' }),
  polymerTex: new MeshStandardMaterial({ color: 0x242528, roughness: 0.9, metalness: 0.0, envMapIntensity: ENV, name: 'vm-polymer-grip' }),
  slide: new MeshStandardMaterial({ color: 0x34363a, roughness: 0.38, metalness: 0.85, envMapIntensity: ENV, name: 'vm-slide' }),
  steel: new MeshStandardMaterial({ color: 0x3a3c40, roughness: 0.3, metalness: 1.0, envMapIntensity: ENV, name: 'vm-steel' }),
  anodized: new MeshStandardMaterial({ color: 0x2c2d30, roughness: 0.5, metalness: 0.7, envMapIntensity: ENV, name: 'vm-anodized' }),
  cerakote: new MeshStandardMaterial({ color: 0x3b3a33, roughness: 0.62, metalness: 0.25, envMapIntensity: ENV, name: 'vm-cerakote' }),
  dark: new MeshStandardMaterial({ color: 0x050505, roughness: 0.9, metalness: 0.0, name: 'vm-dark' }),
  brass: new MeshStandardMaterial({ color: 0x9a7a3a, roughness: 0.35, metalness: 1.0, envMapIntensity: ENV, name: 'vm-brass' }),
  sightDot: new MeshStandardMaterial({ color: 0x000000, emissive: 0x9cff5a, emissiveIntensity: 2.5, name: 'vm-tritium' }),
  redDot: new MeshStandardMaterial({ color: 0x000000, emissive: 0xff2a1a, emissiveIntensity: 7, name: 'vm-reddot' }),
  lens: new MeshPhysicalMaterial({
    color: 0x223322, roughness: 0.05, metalness: 0.0, transmission: 0, transparent: true, opacity: 0.18, envMapIntensity: 2.5, name: 'vm-lens',
  }),
  glove: new MeshStandardMaterial({ color: 0x3a3a34, roughness: 0.82, metalness: 0.04, envMapIntensity: ENV, name: 'vm-glove' }),
  gloveKnuckle: new MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.48, metalness: 0.22, envMapIntensity: ENV, name: 'vm-glove-armor' }),
  gloveStrap: new MeshStandardMaterial({ color: 0x17181a, roughness: 0.88, metalness: 0.0, envMapIntensity: ENV, name: 'vm-glove-strap' }),
  sleeve: new MeshStandardMaterial({ color: 0x3c4249, roughness: 0.92, metalness: 0.0, envMapIntensity: ENV, name: 'vm-sleeve' }),
  cuff: new MeshStandardMaterial({ color: 0x262a30, roughness: 0.88, metalness: 0.05, envMapIntensity: ENV, name: 'vm-cuff' }),
  unitTrim: new MeshStandardMaterial({ color: 0x5fa4e6, roughness: 0.55, metalness: 0.15, envMapIntensity: ENV, name: 'vm-unit-trim' }),
  watchGlow: new MeshStandardMaterial({ color: 0x051412, emissive: 0x48c78e, emissiveIntensity: 2.4, roughness: 0.15, name: 'vm-watch-glow' }),
  chrome: new MeshStandardMaterial({ color: 0x8c929a, roughness: 0.24, metalness: 0.95, envMapIntensity: ENV * 1.2, name: 'vm-chrome' }),
  tan: new MeshStandardMaterial({ color: 0x6b5c47, roughness: 0.68, metalness: 0.05, envMapIntensity: ENV, name: 'vm-tan' }),
};

const sleeveTexCache = new Map<SleevePattern, CanvasTexture>();

function getSleeveTexture(pattern: SleevePattern): CanvasTexture {
  const cached = sleeveTexCache.get(pattern);
  if (cached) return cached;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  // Base mid-grey so material.color tints cleanly
  ctx.fillStyle = '#d4d4d4';
  ctx.fillRect(0, 0, 128, 128);
  // Subtle ripstop weave grid
  ctx.strokeStyle = 'rgba(0,0,0,0.09)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 128; i += 8) {
    ctx.beginPath();
    ctx.moveTo(i, 0); ctx.lineTo(i, 128);
    ctx.moveTo(0, i); ctx.lineTo(128, i);
    ctx.stroke();
  }
  if (pattern === 'camo') {
    // Organic woodland/olive BDU blotches matching soldier.glb
    const blobs: [number, number, number, number, string][] = [
      [18, 22, 34, 22, '#6d7552'], [86, 18, 40, 26, '#8f8764'], [46, 62, 44, 28, '#4a503a'],
      [104, 78, 36, 26, '#6d7552'], [12, 98, 38, 24, '#9a8f6a'], [68, 108, 34, 20, '#3e4232'],
      [110, 44, 28, 20, '#3e4232'], [28, 52, 24, 18, '#8f8764'],
    ];
    for (const [x, y, rx, ry, col] of blobs) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(x, y, rx * 0.6, ry * 0.6, 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (pattern === 'urban') {
    // Digital tactical urban pattern matching Overwatch's soldier.glb
    const cols = ['#8d949c', '#5b636b', '#aeb3b8', '#42484f'];
    let seed = 1337;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 42; i++) {
      ctx.fillStyle = cols[i % cols.length];
      const w = 10 + Math.floor(rnd() * 18);
      const h = 6 + Math.floor(rnd() * 12);
      ctx.fillRect(Math.floor(rnd() * 116), Math.floor(rnd() * 116), w, h);
    }
  } else if (pattern === 'stealth') {
    // Subtle dark carbon/hex-rib stealth weave
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    for (let y = 0; y < 128; y += 16) {
      for (let x = 0; x < 128; x += 16) {
        ctx.fillRect(x + ((y / 16) % 2 ? 6 : 0), y, 8, 6);
      }
    }
  } else {
    // SWAT crisp ripstop with tactical seam stripes
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    for (let y = 0; y < 128; y += 32) ctx.fillRect(0, y, 128, 2);
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.repeat.set(2, 2);
  sleeveTexCache.set(pattern, tex);
  return tex;
}

/** Synchronize first-person arms, cuffs, gloves, and wrist watch with the chosen soldier. */
export function applySoldierHandsTheme(theme: SoldierHandsTheme): void {
  MAT.sleeve.color.setHex(theme.sleeveHex);
  MAT.sleeve.map = getSleeveTexture(theme.pattern);
  MAT.sleeve.needsUpdate = true;
  MAT.cuff.color.setHex(theme.cuffHex);
  MAT.glove.color.setHex(theme.gloveHex);
  MAT.gloveKnuckle.color.setHex(theme.knuckleHex);
  MAT.unitTrim.color.setHex(theme.accentHex);
  MAT.watchGlow.emissive.setHex(theme.accentHex);
}

function mesh(geo: BufferGeometry, mat: Material, x = 0, y = 0, z = 0, parent?: Object3D): Mesh {
  const m = new Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = false;
  m.receiveShadow = false;
  parent?.add(m);
  return m;
}
const rbox = (w: number, h: number, d: number, r = 0.003, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2, h / 2, d / 2) * 0.999);
const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
/** Cylinder along Z. */
const cylZ = (r: number, len: number, seg = 20, r2 = r) => new CylinderGeometry(r2, r, len, seg).rotateX(Math.PI / 2);

// ---------------------------------------------------------------------------
// Suppressed pistol (Glock-17 style, polymer frame, steel slide, long can)
// ---------------------------------------------------------------------------
export function buildPistol(): WeaponModel {
  const root = new Group();
  root.name = 'vm-pistol';
  const g = new Group(); // gun body, origin at bore axis above grip
  root.add(g);

  // Slide: 0.186 long, 0.025 wide, 0.03 tall, sitting above the bore line.
  const slide = new Group();
  g.add(slide);
  mesh(rbox(0.025, 0.029, 0.186, 0.004, 3), MAT.slide, 0, 0.006, -0.093 + 0.01, slide);
  // slide top flat & chamfers suggestion
  mesh(rbox(0.018, 0.004, 0.17, 0.0015), MAT.slide, 0, 0.0215, -0.083, slide);
  // rear serrations
  for (let i = 0; i < 7; i++) mesh(box(0.0262, 0.02, 0.0016), MAT.dark, 0, 0.004, 0.006 - i * 0.004, slide);
  // ejection port (dark recess) + exposed barrel hood
  mesh(box(0.008, 0.006, 0.04), MAT.dark, 0.009, 0.019, -0.05, slide);
  mesh(box(0.01, 0.004, 0.036), MAT.steel, 0.004, 0.0185, -0.05, slide);
  // sights: rear notch (two posts) + front post with tritium dots
  mesh(box(0.006, 0.006, 0.008), MAT.steel, -0.0055, 0.026, 0.0, slide);
  mesh(box(0.006, 0.006, 0.008), MAT.steel, 0.0055, 0.026, 0.0, slide);
  mesh(box(0.0018, 0.0018, 0.001), MAT.sightDot, -0.0055, 0.027, -0.0042, slide);
  mesh(box(0.0018, 0.0018, 0.001), MAT.sightDot, 0.0055, 0.027, -0.0042, slide);
  mesh(box(0.0035, 0.0065, 0.006), MAT.steel, 0, 0.0265, -0.165, slide);
  mesh(box(0.002, 0.002, 0.001), MAT.sightDot, 0, 0.028, -0.1618, slide);

  // Frame (polymer) under slide, with dust-cover rail.
  mesh(rbox(0.024, 0.016, 0.165, 0.004), MAT.polymer, 0, -0.016, -0.075, g);
  mesh(box(0.02, 0.004, 0.05), MAT.polymer, 0, -0.026, -0.12, g); // rail
  for (let i = 0; i < 3; i++) mesh(box(0.0205, 0.0025, 0.004), MAT.dark, 0, -0.0275, -0.105 - i * 0.012, g);
  // Trigger guard (squared Glock style)
  const guard = mesh(new TorusGeometry(0.019, 0.0035, 8, 24, Math.PI), MAT.polymer, 0, -0.026, -0.045, g);
  guard.rotation.set(0, Math.PI / 2, Math.PI);
  guard.scale.set(1, 0.95, 1.15);
  // Trigger
  const trig = mesh(rbox(0.006, 0.02, 0.006, 0.002), MAT.dark, 0, -0.033, -0.037, g);
  trig.rotation.x = -0.15;

  // Grip (angled ~18°) with texture panel and backstrap
  const grip = new Group();
  grip.position.set(0, -0.02, 0.005);
  grip.rotation.x = -0.32;
  g.add(grip);
  mesh(rbox(0.03, 0.105, 0.05, 0.008, 3), MAT.polymerTex, 0, -0.05, 0, grip);
  mesh(rbox(0.031, 0.07, 0.035, 0.006), MAT.polymer, 0, -0.05, 0.002, grip); // texture inset tint
  mesh(rbox(0.028, 0.015, 0.012, 0.004), MAT.polymer, 0, -0.004, 0.026, grip); // beavertail
  // Magazine floorplate sticking out at bottom
  const mag = new Group();
  grip.add(mag);
  mesh(rbox(0.027, 0.09, 0.033, 0.003), MAT.steel, 0, -0.05, -0.004, mag).visible = false; // body hidden inside grip
  mesh(rbox(0.032, 0.008, 0.052, 0.003), MAT.polymer, 0, -0.105, -0.002, mag);

  // Barrel threads + suppressor (Ø 35 mm, 170 mm), with knurled rings
  mesh(cylZ(0.0065, 0.016, 12), MAT.steel, 0, 0.0, -0.183, g);
  const can = new Group();
  can.position.set(0, 0.0, -0.19);
  g.add(can);
  mesh(cylZ(0.0175, 0.17, 28), MAT.cerakote, 0, 0, -0.085, can);
  mesh(cylZ(0.0182, 0.012, 28), MAT.anodized, 0, 0, -0.006, can);
  mesh(cylZ(0.0182, 0.01, 28), MAT.anodized, 0, 0, -0.165, can);
  for (let i = 0; i < 6; i++) mesh(cylZ(0.0179, 0.0018, 28), MAT.anodized, 0, 0, -0.018 - i * 0.004, can);
  mesh(cylZ(0.0055, 0.002, 16), MAT.dark, 0, 0, -0.1705, can); // bore
  const muzzle = new Object3D();
  muzzle.position.set(0, 0, -0.365);
  g.add(muzzle);

  // Hands: firing hand around the grip, support hand cupped over it.
  const hr = buildGripHand(1, 0.03, 0.05, { indexForward: true });
  hr.position.set(0, -0.006, 0);
  grip.add(hr);
  addForearm(hr, new Vector3(0.6, -1.15, 1), 1);
  const hl = buildGripHand(-1, 0.058, 0.07);
  hl.position.set(-0.004, -0.018, -0.008);
  hl.rotation.set(0.05, 0.12, 0);
  grip.add(hl);
  addForearm(hl, new Vector3(-0.75, -1.15, 1), -1);

  return { root, muzzle, mag, slide, sightHeight: 0.028, sightZ: 0 };
}

// ---------------------------------------------------------------------------
// Compact carbine (10.5" AR/MCX style) with red dot, foregrip, light
// ---------------------------------------------------------------------------
export function buildCarbine(): WeaponModel {
  const root = new Group();
  root.name = 'vm-carbine';
  const g = new Group();
  root.add(g);

  // Upper receiver (sits above the bore). Origin = bore axis at grip/trigger.
  mesh(rbox(0.032, 0.05, 0.19, 0.005), MAT.anodized, 0, 0.012, -0.02, g);
  // Picatinny top rail running the full length
  const railLen = 0.43;
  mesh(box(0.022, 0.008, railLen), MAT.anodized, 0, 0.041, -0.115, g);
  for (let i = 0; i < 44; i++) mesh(box(0.0226, 0.004, 0.0045), MAT.dark, 0, 0.0435, 0.095 - i * 0.0098, g);
  // ejection port + forward assist + brass deflector
  mesh(box(0.004, 0.016, 0.05), MAT.dark, 0.0162, 0.01, -0.025, g);
  mesh(cylZ(0.006, 0.02, 12), MAT.anodized, 0.019, 0.022, 0.035, g).rotation.y = -0.4;
  mesh(rbox(0.012, 0.022, 0.014, 0.003), MAT.anodized, 0.02, 0.018, 0.01, g);
  // charging handle
  mesh(rbox(0.05, 0.008, 0.02, 0.002), MAT.anodized, 0, 0.036, 0.085, g);
  const slide = new Group(); // bolt carrier visible through port
  mesh(box(0.003, 0.012, 0.04), MAT.steel, 0.0145, 0.01, -0.025, slide);
  g.add(slide);

  // Handguard: 0.26 long octagon-ish (8-sided cylinder) with M-LOK slots
  const hg = mesh(cylZ(0.024, 0.26, 8), MAT.anodized, 0, 0.0, -0.245, g);
  hg.rotation.z = Math.PI / 8;
  hg.scale.set(1, 1.05, 1);
  for (let i = 0; i < 5; i++) {
    for (const s of [-1, 1]) mesh(rbox(0.003, 0.01, 0.026, 0.0012), MAT.dark, s * 0.0235, -0.004, -0.15 - i * 0.042, g);
    mesh(rbox(0.01, 0.003, 0.026, 0.0012), MAT.dark, 0, -0.0245, -0.15 - i * 0.042, g);
  }
  // Barrel, gas block area hidden; flash hider (3-prong-ish) beyond handguard
  mesh(cylZ(0.0085, 0.05, 16), MAT.steel, 0, 0, -0.395, g);
  mesh(cylZ(0.011, 0.055, 16), MAT.dark, 0, 0, -0.445, g);
  for (let i = 0; i < 4; i++) {
    const p = mesh(box(0.004, 0.0225, 0.035), MAT.anodized, 0, 0, -0.448, g);
    p.rotation.z = (i * Math.PI) / 4;
  }
  const muzzle = new Object3D();
  muzzle.position.set(0, 0, -0.48);
  g.add(muzzle);

  // Weapon light on the right at the front
  const light = new Group();
  light.position.set(0.032, -0.006, -0.33);
  g.add(light);
  mesh(cylZ(0.0115, 0.1, 20), MAT.anodized, 0, 0, 0, light);
  mesh(cylZ(0.014, 0.03, 20, 0.0115), MAT.anodized, 0, 0, -0.06, light);
  mesh(cylZ(0.012, 0.002, 20), MAT.lens, 0, 0, -0.076, light);
  mesh(box(0.012, 0.02, 0.03), MAT.anodized, -0.012, 0, 0, light);

  // Short vertical foregrip under the handguard
  const vfg = new Group();
  vfg.position.set(0, -0.024, -0.25);
  vfg.rotation.x = 0.18;
  g.add(vfg);
  mesh(rbox(0.024, 0.012, 0.045, 0.004), MAT.polymer, 0, -0.004, 0, vfg); // clamp
  mesh(rbox(0.026, 0.075, 0.03, 0.01, 3), MAT.polymerTex, 0, -0.045, 0, vfg);

  // Lower receiver + magwell + trigger guard
  mesh(rbox(0.03, 0.03, 0.16, 0.004), MAT.anodized, 0, -0.028, 0.0, g);
  mesh(rbox(0.034, 0.05, 0.075, 0.005), MAT.anodized, 0, -0.05, -0.065, g); // magwell
  mesh(box(0.004, 0.004, 0.06), MAT.anodized, 0, -0.058, 0.0, g); // trigger guard bottom
  mesh(rbox(0.005, 0.018, 0.006, 0.002), MAT.dark, 0, -0.05, 0.0, g); // trigger
  // Curved 30-rd magazine (stack of tapered segments)
  const mag = new Group();
  mag.position.set(0, -0.07, -0.065);
  g.add(mag);
  // segments follow an arc that curves FORWARD (toward -Z) as it goes down
  let y = 0, z = 0, th = 0;
  for (let i = 0; i < 7; i++) {
    const seg = mesh(rbox(0.026, 0.034, 0.064, 0.004), MAT.polymer, 0, y, z, mag);
    seg.rotation.x = th;
    if (i > 0 && i < 6) {
      const rib = mesh(box(0.0272, 0.004, 0.05), MAT.polymerTex, 0, y, z, mag);
      rib.rotation.x = th;
    }
    y -= Math.cos(th) * 0.026;
    z -= Math.sin(th) * 0.026;
    th += 0.075;
  }
  const fp = mesh(rbox(0.031, 0.012, 0.072, 0.004), MAT.polymer, 0, y + 0.008, z, mag);
  fp.rotation.x = th;

  // Pistol grip
  const pgA = new Group();
  pgA.position.set(0, -0.035, 0.045);
  pgA.rotation.x = -0.35;
  g.add(pgA);
  mesh(rbox(0.03, 0.1, 0.04, 0.008, 3), MAT.polymerTex, 0, -0.05, 0, pgA);
  // Buffer tube + collapsible stock
  mesh(cylZ(0.0145, 0.2, 18), MAT.anodized, 0, 0.0, 0.2, g);
  mesh(rbox(0.034, 0.06, 0.12, 0.008), MAT.polymer, 0, -0.012, 0.29, g);
  mesh(rbox(0.04, 0.13, 0.025, 0.01), MAT.polymer, 0, -0.04, 0.355, g);
  // Ambi selector + mag release
  mesh(rbox(0.004, 0.006, 0.018, 0.002), MAT.steel, 0.017, -0.02, 0.03, g);
  mesh(cylZ(0.005, 0.006, 10), MAT.steel, 0.016, -0.035, -0.035, g).rotation.y = Math.PI / 2;

  // Red dot (Aimpoint T-2 style) on a mount
  const sight = new Group();
  sight.position.set(0, 0.045, -0.02);
  g.add(sight);
  mesh(rbox(0.028, 0.016, 0.045, 0.003), MAT.anodized, 0, 0.008, 0, sight); // mount
  const tube = new Group();
  tube.position.set(0, 0.04, 0);
  sight.add(tube);
  // thin-walled tube built from a cylinder ring (open front/back)
  const ring = new Mesh(new CylinderGeometry(0.017, 0.017, 0.05, 28, 1, true).rotateX(Math.PI / 2), MAT.anodized);
  ring.material = MAT.anodized.clone();
  (ring.material as MeshStandardMaterial).side = DoubleSide;
  tube.add(ring);
  mesh(new TorusGeometry(0.0172, 0.0025, 8, 28), MAT.anodized, 0, 0, -0.025, tube);
  mesh(new TorusGeometry(0.0172, 0.0025, 8, 28), MAT.anodized, 0, 0, 0.025, tube);
  mesh(new CylinderGeometry(0.0155, 0.0155, 0.001, 28).rotateX(Math.PI / 2), MAT.lens, 0, 0, -0.012, tube);
  mesh(rbox(0.012, 0.01, 0.016, 0.003), MAT.anodized, 0.02, 0, 0, tube); // turret
  mesh(rbox(0.012, 0.012, 0.016, 0.003), MAT.anodized, 0, 0.02, 0, tube);
  const dot = mesh(new CylinderGeometry(0.0007, 0.0007, 0.0005, 10).rotateX(Math.PI / 2), MAT.redDot, 0, 0, -0.011, tube);
  dot.renderOrder = 2;
  // backup iron sight (folded) at the rear
  mesh(rbox(0.02, 0.008, 0.02, 0.002), MAT.anodized, 0, 0.049, 0.08, g);

  // Hands
  const hr = buildGripHand(1, 0.03, 0.04, { indexForward: true });
  hr.position.set(0, -0.008, 0);
  pgA.add(hr);
  addForearm(hr, new Vector3(0.7, -0.55, 1), 1);
  const hl = buildGripHand(-1, 0.026, 0.03);
  hl.position.set(0, -0.012, 0);
  vfg.add(hl);
  addForearm(hl, new Vector3(-0.55, -0.6, 1), -1, 0.5);

  return { root, muzzle, mag, slide, sightHeight: 0.045 + 0.04, sightZ: -0.02 };
}

// ---------------------------------------------------------------------------
// Heavy pistol (Desert Eagle .50 — heavy brushed steel slide, chunky barrel)
// ---------------------------------------------------------------------------
export function buildHeavyPistol(): WeaponModel {
  const root = new Group();
  root.name = 'vm-pistol-heavy';
  const g = new Group();
  root.add(g);

  // Heavy fixed barrel shroud + rail
  mesh(rbox(0.032, 0.034, 0.21, 0.004, 3), MAT.chrome, 0, 0.008, -0.105, g);
  mesh(box(0.024, 0.005, 0.14), MAT.dark, 0, 0.027, -0.12, g); // top rib
  mesh(cylZ(0.009, 0.004, 16), MAT.dark, 0, 0.008, -0.211, g); // big .50 bore

  // Rear reciprocating slide
  const slide = new Group();
  g.add(slide);
  mesh(rbox(0.033, 0.033, 0.085, 0.004, 3), MAT.chrome, 0, 0.008, -0.02, slide);
  for (let i = 0; i < 6; i++) mesh(box(0.034, 0.02, 0.002), MAT.dark, 0, 0.006, 0.012 - i * 0.0045, slide);
  // Sights
  mesh(box(0.007, 0.007, 0.008), MAT.dark, -0.0065, 0.029, 0.012, slide);
  mesh(box(0.007, 0.007, 0.008), MAT.dark, 0.0065, 0.029, 0.012, slide);
  mesh(box(0.002, 0.002, 0.001), MAT.sightDot, -0.0065, 0.03, 0.0075, slide);
  mesh(box(0.002, 0.002, 0.001), MAT.sightDot, 0.0065, 0.03, 0.0075, slide);
  mesh(box(0.004, 0.008, 0.008), MAT.dark, 0, 0.03, -0.195, g);
  mesh(box(0.0022, 0.0022, 0.001), MAT.redDot, 0, 0.031, -0.1905, g);

  // Heavy frame + trigger guard
  mesh(rbox(0.03, 0.02, 0.19, 0.004), MAT.slide, 0, -0.017, -0.088, g);
  const guard = mesh(new TorusGeometry(0.021, 0.004, 8, 24, Math.PI), MAT.slide, 0, -0.028, -0.048, g);
  guard.rotation.set(0, Math.PI / 2, Math.PI);
  mesh(rbox(0.006, 0.02, 0.006, 0.002), MAT.dark, 0, -0.034, -0.039, g);

  // Wide ergonomic grip
  const grip = new Group();
  grip.position.set(0, -0.022, 0.008);
  grip.rotation.x = -0.3;
  g.add(grip);
  mesh(rbox(0.035, 0.112, 0.056, 0.008, 3), MAT.polymerTex, 0, -0.052, 0, grip);
  const mag = new Group();
  grip.add(mag);
  mesh(rbox(0.036, 0.01, 0.058, 0.003), MAT.steel, 0, -0.112, -0.002, mag);

  const muzzle = new Object3D();
  muzzle.position.set(0, 0.008, -0.22);
  g.add(muzzle);

  const hr = buildGripHand(1, 0.035, 0.056, { indexForward: true });
  hr.position.set(0, -0.006, 0);
  grip.add(hr);
  addForearm(hr, new Vector3(0.6, -1.15, 1), 1);
  const hl = buildGripHand(-1, 0.062, 0.074);
  hl.position.set(-0.004, -0.018, -0.008);
  hl.rotation.set(0.05, 0.12, 0);
  grip.add(hl);
  addForearm(hl, new Vector3(-0.75, -1.15, 1), -1);

  return { root, muzzle, mag, slide, sightHeight: 0.031, sightZ: 0 };
}

// ---------------------------------------------------------------------------
// Machine Pistol (Glock-18C — full-auto, extended mag, compensated slide)
// ---------------------------------------------------------------------------
export function buildMachinePistol(): WeaponModel {
  const root = new Group();
  root.name = 'vm-machine-pistol';
  const g = new Group();
  root.add(g);

  const slide = new Group();
  g.add(slide);
  mesh(rbox(0.026, 0.028, 0.184, 0.003, 3), MAT.anodized, 0, 0.006, -0.082, slide);
  // Compensator ports on top front
  mesh(box(0.006, 0.005, 0.014), MAT.dark, -0.005, 0.02, -0.145, slide);
  mesh(box(0.006, 0.005, 0.014), MAT.dark, 0.005, 0.02, -0.145, slide);
  // Selector switch on left rear
  mesh(cylZ(0.004, 0.006, 10), MAT.brass, -0.014, 0.008, -0.005, slide).rotation.y = Math.PI / 2;
  // Micro RMR optic on slide
  mesh(rbox(0.026, 0.018, 0.038, 0.003), MAT.anodized, 0, 0.028, -0.03, slide);
  mesh(box(0.02, 0.012, 0.04), MAT.lens, 0, 0.029, -0.03, slide);
  const dot = mesh(new CylinderGeometry(0.0008, 0.0008, 0.0005, 10).rotateX(Math.PI / 2), MAT.sightDot, 0, 0.029, -0.03, slide);
  dot.renderOrder = 2;

  // Tan polymer frame
  mesh(rbox(0.025, 0.016, 0.165, 0.004), MAT.tan, 0, -0.016, -0.075, g);
  const guard = mesh(new TorusGeometry(0.019, 0.0035, 8, 24, Math.PI), MAT.tan, 0, -0.026, -0.045, g);
  guard.rotation.set(0, Math.PI / 2, Math.PI);
  mesh(rbox(0.006, 0.02, 0.006, 0.002), MAT.dark, 0, -0.033, -0.037, g);

  const grip = new Group();
  grip.position.set(0, -0.02, 0.005);
  grip.rotation.x = -0.32;
  g.add(grip);
  mesh(rbox(0.03, 0.105, 0.05, 0.008, 3), MAT.tan, 0, -0.05, 0, grip);
  // Extended 20-rd magazine protruding below grip
  const mag = new Group();
  grip.add(mag);
  mesh(rbox(0.026, 0.065, 0.038, 0.003), MAT.polymer, 0, -0.125, -0.002, mag);
  mesh(rbox(0.031, 0.01, 0.046, 0.003), MAT.polymerTex, 0, -0.158, -0.002, mag);

  const muzzle = new Object3D();
  muzzle.position.set(0, 0.005, -0.185);
  g.add(muzzle);

  const hr = buildGripHand(1, 0.03, 0.05, { indexForward: true });
  hr.position.set(0, -0.006, 0);
  grip.add(hr);
  addForearm(hr, new Vector3(0.6, -1.15, 1), 1);
  const hl = buildGripHand(-1, 0.058, 0.07);
  hl.position.set(-0.004, -0.018, -0.008);
  hl.rotation.set(0.05, 0.12, 0);
  grip.add(hl);
  addForearm(hl, new Vector3(-0.75, -1.15, 1), -1);

  return { root, muzzle, mag, slide, sightHeight: 0.029, sightZ: -0.03 };
}

// ---------------------------------------------------------------------------
// Suppressed SMG (MP5SD — integral ribbed suppressor, curved 9mm mag)
// ---------------------------------------------------------------------------
export function buildSmg(): WeaponModel {
  const root = new Group();
  root.name = 'vm-smg';
  const g = new Group();
  root.add(g);

  // Stamped steel receiver + cocking tube above
  mesh(rbox(0.032, 0.046, 0.2, 0.006), MAT.anodized, 0, 0.008, -0.03, g);
  mesh(cylZ(0.013, 0.24, 16), MAT.anodized, 0, 0.028, -0.11, g); // upper cocking tube
  const slide = new Group();
  mesh(box(0.004, 0.012, 0.035), MAT.steel, 0.016, 0.01, -0.04, slide);
  g.add(slide);

  // Ribbed SD cylindrical handguard + integral suppressor
  mesh(cylZ(0.024, 0.18, 22), MAT.polymerTex, 0, 0.006, -0.21, g);
  for (let i = 0; i < 8; i++) mesh(cylZ(0.0252, 0.005, 22), MAT.dark, 0, 0.006, -0.135 - i * 0.02, g);
  mesh(cylZ(0.019, 0.16, 24), MAT.cerakote, 0, 0.006, -0.37, g); // integral suppressor
  mesh(cylZ(0.006, 0.002, 16), MAT.dark, 0, 0.006, -0.451, g);
  const muzzle = new Object3D();
  muzzle.position.set(0, 0.006, -0.455);
  g.add(muzzle);

  // Lower trigger pack + grip
  mesh(rbox(0.028, 0.032, 0.12, 0.004), MAT.polymer, 0, -0.028, 0.01, g);
  const pg = new Group();
  pg.position.set(0, -0.036, 0.04);
  pg.rotation.x = -0.32;
  g.add(pg);
  mesh(rbox(0.028, 0.095, 0.038, 0.008, 3), MAT.polymerTex, 0, -0.048, 0, pg);

  // Slim curved 9mm magazine
  const mag = new Group();
  mag.position.set(0, -0.048, -0.095);
  g.add(mag);
  let y = 0, z = 0, th = 0.06;
  for (let i = 0; i < 6; i++) {
    const seg = mesh(rbox(0.02, 0.032, 0.036, 0.003), MAT.steel, 0, y, z, mag);
    seg.rotation.x = th;
    y -= Math.cos(th) * 0.027;
    z -= Math.sin(th) * 0.027;
    th += 0.08;
  }

  // Retractable stock rails + buttpad
  mesh(cylZ(0.005, 0.22, 10), MAT.steel, -0.017, 0.002, 0.17, g);
  mesh(cylZ(0.005, 0.22, 10), MAT.steel, 0.017, 0.002, 0.17, g);
  mesh(rbox(0.038, 0.11, 0.024, 0.008), MAT.polymer, 0, -0.025, 0.285, g);

  // Compact Holo/Micro Red Dot on low rail
  const sight = new Group();
  sight.position.set(0, 0.042, -0.03);
  g.add(sight);
  mesh(rbox(0.028, 0.01, 0.055, 0.002), MAT.anodized, 0, 0.004, 0, sight);
  mesh(rbox(0.03, 0.028, 0.042, 0.004), MAT.anodized, 0, 0.023, 0, sight);
  mesh(box(0.022, 0.02, 0.044), MAT.lens, 0, 0.024, 0, sight);
  const dot = mesh(new CylinderGeometry(0.0008, 0.0008, 0.0005, 10).rotateX(Math.PI / 2), MAT.redDot, 0, 0.024, 0, sight);
  dot.renderOrder = 2;

  // Hands
  const hr = buildGripHand(1, 0.028, 0.038, { indexForward: true });
  hr.position.set(0, -0.008, 0);
  pg.add(hr);
  addForearm(hr, new Vector3(0.65, -0.55, 1), 1);

  const sup = new Group();
  sup.position.set(0, -0.015, -0.22);
  g.add(sup);
  const hl = buildGripHand(-1, 0.044, 0.044);
  hl.position.set(0, 0.01, 0);
  sup.add(hl);
  addForearm(hl, new Vector3(-0.55, -0.6, 1), -1, 0.48);

  return { root, muzzle, mag, slide, sightHeight: 0.042 + 0.024, sightZ: -0.03 };
}

// ---------------------------------------------------------------------------
// Tactical Shotgun (M870 — heavy barrel, under-barrel tube, sliding pump)
// ---------------------------------------------------------------------------
export function buildShotgun(): WeaponModel {
  const root = new Group();
  root.name = 'vm-shotgun';
  const g = new Group();
  root.add(g);

  // Steel receiver
  mesh(rbox(0.036, 0.058, 0.21, 0.005), MAT.slide, 0, 0.0, -0.03, g);
  mesh(box(0.005, 0.018, 0.068), MAT.dark, 0.018, 0.006, -0.045, g); // ejection port
  mesh(box(0.004, 0.014, 0.06), MAT.chrome, 0.016, 0.006, -0.045, g); // bolt

  // Heavy barrel + under-barrel magazine tube
  mesh(cylZ(0.0115, 0.44, 20), MAT.steel, 0, 0.014, -0.35, g);
  mesh(cylZ(0.012, 0.39, 18), MAT.anodized, 0, -0.015, -0.32, g); // mag tube
  mesh(rbox(0.026, 0.044, 0.018, 0.003), MAT.anodized, 0, 0.0, -0.49, g); // barrel clamp
  mesh(cylZ(0.0095, 0.003, 16), MAT.dark, 0, 0.014, -0.571, g);
  const muzzle = new Object3D();
  muzzle.position.set(0, 0.014, -0.58);
  g.add(muzzle);

  // Side saddle shells (4 red shells on left of receiver!)
  const shellMat = new MeshStandardMaterial({ color: 0x9b2220, roughness: 0.55, metalness: 0.05 });
  for (let i = 0; i < 4; i++) {
    mesh(new CylinderGeometry(0.0085, 0.0085, 0.052, 12), shellMat, -0.025, 0.0, -0.01 - i * 0.022, g);
    mesh(new CylinderGeometry(0.0088, 0.0088, 0.014, 12), MAT.brass, -0.025, 0.022, -0.01 - i * 0.022, g);
  }

  // Sliding pump forend (animated via `slide`)
  const slide = new Group();
  g.add(slide);
  mesh(cylZ(0.023, 0.17, 18), MAT.polymerTex, 0, -0.015, -0.27, slide);
  for (let i = 0; i < 6; i++) mesh(cylZ(0.0242, 0.005, 18), MAT.dark, 0, -0.015, -0.21 - i * 0.022, slide);
  // Support hand moves with the pump!
  const hl = buildGripHand(-1, 0.044, 0.046);
  hl.position.set(0, -0.015, -0.27);
  slide.add(hl);
  addForearm(hl, new Vector3(-0.5, -0.65, 1), -1, 0.5);

  // Ghost-ring rear sight + glowing front bead
  mesh(new TorusGeometry(0.009, 0.0022, 8, 20), MAT.anodized, 0, 0.042, 0.03, g);
  mesh(box(0.005, 0.014, 0.01), MAT.anodized, 0, 0.032, -0.55, g);
  mesh(box(0.003, 0.003, 0.003), MAT.redDot, 0, 0.04, -0.548, g);

  // Pistol grip + tactical stock
  const pg = new Group();
  pg.position.set(0, -0.032, 0.08);
  pg.rotation.x = -0.38;
  g.add(pg);
  mesh(rbox(0.032, 0.1, 0.042, 0.008, 3), MAT.polymerTex, 0, -0.048, 0, pg);
  mesh(rbox(0.036, 0.075, 0.22, 0.008), MAT.polymer, 0, -0.025, 0.21, g);

  const mag = new Group(); // tube-fed, dummy anchor for reload anim
  g.add(mag);

  const hr = buildGripHand(1, 0.032, 0.042, { indexForward: true });
  hr.position.set(0, -0.008, 0);
  pg.add(hr);
  addForearm(hr, new Vector3(0.65, -0.55, 1), 1);

  return { root, muzzle, mag, slide, sightHeight: 0.042, sightZ: 0.03 };
}

// ---------------------------------------------------------------------------
// Marksman DMR (T91S — long barrel, LPVO scope, 20-rd straight mag)
// ---------------------------------------------------------------------------
export function buildDmr(): WeaponModel {
  const root = new Group();
  root.name = 'vm-dmr';
  const g = new Group();
  root.add(g);

  // Upper receiver + long Picatinny rail
  mesh(rbox(0.033, 0.052, 0.21, 0.005), MAT.cerakote, 0, 0.012, -0.02, g);
  mesh(box(0.022, 0.008, 0.54), MAT.anodized, 0, 0.042, -0.17, g);
  const slide = new Group();
  mesh(box(0.003, 0.012, 0.045), MAT.steel, 0.0155, 0.01, -0.025, slide);
  g.add(slide);

  // Extended quad/M-LOK handguard + long barrel + muzzle brake
  const hg = mesh(cylZ(0.024, 0.34, 8), MAT.cerakote, 0, 0.0, -0.295, g);
  hg.rotation.z = Math.PI / 8;
  for (let i = 0; i < 7; i++) {
    for (const s of [-1, 1]) mesh(rbox(0.003, 0.01, 0.028, 0.0012), MAT.dark, s * 0.024, -0.004, -0.16 - i * 0.042, g);
  }
  mesh(cylZ(0.009, 0.14, 16), MAT.steel, 0, 0, -0.53, g);
  mesh(rbox(0.022, 0.018, 0.055, 0.003), MAT.dark, 0, 0, -0.615, g); // heavy muzzle brake
  const muzzle = new Object3D();
  muzzle.position.set(0, 0, -0.65);
  g.add(muzzle);

  // Lower receiver + straight 20-rd DMR mag
  mesh(rbox(0.031, 0.032, 0.17, 0.004), MAT.anodized, 0, -0.028, 0.0, g);
  mesh(rbox(0.035, 0.05, 0.08, 0.005), MAT.anodized, 0, -0.05, -0.068, g);
  const mag = new Group();
  mag.position.set(0, -0.07, -0.068);
  g.add(mag);
  mesh(rbox(0.027, 0.135, 0.072, 0.004), MAT.anodized, 0, -0.065, 0, mag);

  // Precision stock + grip
  const pg = new Group();
  pg.position.set(0, -0.035, 0.048);
  pg.rotation.x = -0.3;
  g.add(pg);
  mesh(rbox(0.03, 0.102, 0.042, 0.008, 3), MAT.polymerTex, 0, -0.05, 0, pg);
  mesh(rbox(0.036, 0.09, 0.24, 0.008), MAT.cerakote, 0, -0.02, 0.24, g);
  mesh(rbox(0.038, 0.025, 0.12, 0.006), MAT.polymerTex, 0, 0.032, 0.22, g); // cheek riser

  // LPVO 1-4x tactical scope
  const sight = new Group();
  sight.position.set(0, 0.046, -0.04);
  g.add(sight);
  mesh(rbox(0.028, 0.022, 0.024, 0.003), MAT.anodized, 0, 0.012, 0.04, sight); // rear ring
  mesh(rbox(0.028, 0.022, 0.024, 0.003), MAT.anodized, 0, 0.012, -0.05, sight); // front ring
  const tube = new Group();
  tube.position.set(0, 0.042, 0);
  sight.add(tube);
  const body = new Mesh(new CylinderGeometry(0.018, 0.02, 0.22, 24, 1, true).rotateX(Math.PI / 2), MAT.anodized.clone());
  (body.material as MeshStandardMaterial).side = DoubleSide;
  tube.add(body);
  mesh(new TorusGeometry(0.02, 0.0028, 8, 24), MAT.anodized, 0, 0, 0.11, tube);
  mesh(new TorusGeometry(0.018, 0.0028, 8, 24), MAT.anodized, 0, 0, -0.11, tube);
  mesh(new CylinderGeometry(0.017, 0.017, 0.001, 24).rotateX(Math.PI / 2), MAT.lens, 0, 0, -0.06, tube);
  // Illuminated crosshair dot
  mesh(box(0.018, 0.0005, 0.0005), MAT.dark, 0, 0, -0.058, tube);
  mesh(box(0.0005, 0.018, 0.0005), MAT.dark, 0, 0, -0.058, tube);
  const dot = mesh(new CylinderGeometry(0.0008, 0.0008, 0.0005, 10).rotateX(Math.PI / 2), MAT.redDot, 0, 0, -0.057, tube);
  dot.renderOrder = 2;

  // Hands
  const hr = buildGripHand(1, 0.03, 0.042, { indexForward: true });
  hr.position.set(0, -0.008, 0);
  pg.add(hr);
  addForearm(hr, new Vector3(0.7, -0.55, 1), 1);

  const sup = new Group();
  sup.position.set(0, -0.02, -0.28);
  g.add(sup);
  const hl = buildGripHand(-1, 0.046, 0.044);
  hl.position.set(0, 0.01, 0);
  sup.add(hl);
  addForearm(hl, new Vector3(-0.55, -0.6, 1), -1, 0.5);

  return { root, muzzle, mag, slide, sightHeight: 0.046 + 0.042, sightZ: -0.04 };
}

// ---------------------------------------------------------------------------
// M134 Vulcan Minigun (6 rotating barrels, electric motor, chainsaw grip, drum)
// ---------------------------------------------------------------------------
export function buildMinigun(): WeaponModel {
  const root = new Group();
  root.name = 'vm-minigun';
  const g = new Group();
  root.add(g);

  // Heavy cylindrical breech & rotary housing
  mesh(cylZ(0.068, 0.24, 24), MAT.anodized, 0, 0, -0.02, g);
  mesh(cylZ(0.072, 0.032, 24), MAT.steel, 0, 0, -0.13, g); // front flange
  mesh(cylZ(0.072, 0.03, 24), MAT.steel, 0, 0, 0.095, g); // rear flange
  // Top electric drive motor + cooling fins
  mesh(cylZ(0.032, 0.16, 18), MAT.slide, 0, 0.076, -0.01, g);
  for (let i = 0; i < 6; i++) mesh(cylZ(0.036, 0.005, 18), MAT.dark, 0, 0.076, -0.07 + i * 0.024, g);

  // Rotating 6-barrel cluster (`spinner` rotates around Z!)
  const spinner = new Group();
  spinner.position.set(0, 0, -0.14);
  g.add(spinner);
  const ringR = 0.036;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const bx = Math.cos(a) * ringR;
    const by = Math.sin(a) * ringR;
    mesh(cylZ(0.0095, 0.56, 14), MAT.steel, bx, by, -0.28, spinner);
    mesh(cylZ(0.0065, 0.004, 10), MAT.dark, bx, by, -0.561, spinner); // barrel bore
  }
  // Central drive shaft + 3 perforated barrel clamp discs
  mesh(cylZ(0.014, 0.52, 14), MAT.anodized, 0, 0, -0.26, spinner);
  for (const cz of [-0.14, -0.34, -0.51]) {
    mesh(cylZ(0.052, 0.018, 22), MAT.anodized, 0, 0, cz, spinner);
    mesh(new TorusGeometry(0.052, 0.004, 8, 24), MAT.steel, 0, 0, cz, spinner);
  }
  // Flash suppressor collar at the muzzle
  mesh(cylZ(0.054, 0.025, 22), MAT.dark, 0, 0, -0.555, spinner);

  const muzzle = new Object3D();
  muzzle.position.set(0, 0, -0.72);
  g.add(muzzle);

  // Side ammo feed chute + massive 200-round ammo drum (`mag`)
  const mag = new Group();
  mag.position.set(-0.08, -0.055, -0.04);
  g.add(mag);
  mesh(rbox(0.09, 0.14, 0.18, 0.012), MAT.cerakote, -0.04, -0.02, 0, mag);
  mesh(rbox(0.095, 0.018, 0.184, 0.004), MAT.dark, -0.04, 0.02, 0, mag);
  // Brass linked ammo belt feeding into breech
  for (let i = 0; i < 6; i++) {
    mesh(cylZ(0.006, 0.048, 8), MAT.brass, 0.012, 0.025 + i * 0.011, -0.01 + (i % 2) * 0.004, mag).rotation.y = Math.PI / 2;
  }

  // Top chainsaw carry handle (support hand grips here!)
  const handle = new Group();
  handle.position.set(0, 0.125, -0.21);
  g.add(handle);
  mesh(rbox(0.014, 0.075, 0.022, 0.003), MAT.anodized, -0.048, -0.032, 0, handle);
  mesh(rbox(0.014, 0.075, 0.022, 0.003), MAT.anodized, 0.048, -0.032, 0, handle);
  const bar = mesh(cylZ(0.014, 0.11, 14), MAT.polymerTex, 0, 0.006, 0, handle);
  bar.rotation.y = Math.PI / 2;
  // Red tactical status LED on motor
  mesh(box(0.008, 0.008, 0.006), MAT.redDot, 0.024, 0.096, 0.05, g);

  // Rear spade grip + firing trigger (firing hand grips here!)
  const rear = new Group();
  rear.position.set(0, 0.02, 0.155);
  g.add(rear);
  mesh(rbox(0.09, 0.018, 0.07, 0.004), MAT.anodized, 0, 0.042, -0.02, rear);
  mesh(rbox(0.09, 0.018, 0.07, 0.004), MAT.anodized, 0, -0.042, -0.02, rear);
  const spade = new Group();
  spade.position.set(0.038, 0.04, 0.015);
  rear.add(spade);
  mesh(rbox(0.026, 0.095, 0.034, 0.007), MAT.polymerTex, 0, -0.042, 0, spade);

  const slide = new Group(); // dummy anchor (minigun uses spinner)
  g.add(slide);

  // Hands: right hand on rear spade grip, left hand on top chainsaw bar
  const hr = buildGripHand(1, 0.028, 0.036, { indexForward: true });
  hr.position.set(0, -0.004, 0);
  spade.add(hr);
  addForearm(hr, new Vector3(0.65, -0.45, 1), 1, 0.45);

  const hlWrap = new Group();
  hlWrap.position.set(-0.01, 0.008, 0);
  hlWrap.rotation.z = -Math.PI / 2;
  handle.add(hlWrap);
  const hl = buildGripHand(-1, 0.028, 0.03);
  hl.position.set(0, 0.01, 0);
  hlWrap.add(hl);
  addForearm(hl, new Vector3(-0.75, -0.65, 1), -1, 0.48);

  return { root, muzzle, mag, slide, spinner, sightHeight: 0.125, sightZ: -0.06 };
}

// ---------------------------------------------------------------------------
// Gloved hands gripping a handle. Frame: +Y along the handle (up), -Z = front
// of the handle, +X = right. `side` 1 = right hand, -1 = left hand.
// gw/gd = handle width/depth. Origin = top centre of the handle.
// ---------------------------------------------------------------------------
export function buildGripHand(side: 1 | -1, gw: number, gd: number, opts: { indexForward?: boolean } = {}): Group {
  const h = new Group();
  h.name = side > 0 ? 'vm-hand-r' : 'vm-hand-l';
  const r = 0.0094; // finger radius
  // Sculpted palm + thumb-webbing + heel pad
  mesh(rbox(0.027, 0.084, gd + 0.024, 0.012, 4), MAT.glove, side * (gw / 2 + 0.012), -0.045, 0.004, h);
  mesh(rbox(gw + 0.028, 0.052, 0.032, 0.014, 4), MAT.glove, side * 0.008, -0.032, gd / 2 + 0.012, h);
  // Reinforced palm grip leather patch
  mesh(rbox(0.006, 0.062, gd + 0.006, 0.003), MAT.gloveStrap, side * (gw / 2 + 0.001), -0.044, -0.002, h);
  // Molded carbon hard-knuckle guard + individual knuckle ridges on back of hand
  mesh(rbox(0.009, 0.072, 0.032, 0.004), MAT.gloveKnuckle, side * (gw / 2 + 0.024), -0.045, -0.008, h);
  for (let i = 0; i < 4; i++) {
    mesh(rbox(0.007, 0.014, 0.014, 0.004), MAT.gloveKnuckle, side * (gw / 2 + 0.026), -0.018 - i * 0.0185, -0.018, h);
  }
  // Wrapped fingers with armored mid-phalanx pads
  const fingers = opts.indexForward ? 3 : 4;
  for (let i = 0; i < fingers; i++) {
    const y = -0.024 - i * 0.0205 - (opts.indexForward ? 0 : -0.012);
    const len = gw + 0.012 - i * 0.002;
    const f = mesh(new CapsuleGeometry(r, len, 4, 10), MAT.glove, side * 0.004, y, -gd / 2 - r * 0.85, h);
    f.rotation.z = Math.PI / 2;
    // knuckle joint pad on each finger
    mesh(rbox(0.012, 0.011, 0.005, 0.002), MAT.gloveKnuckle, side * (gw / 4), y, -gd / 2 - r * 1.65, h);
    const tip = mesh(new CapsuleGeometry(r * 0.94, 0.016, 4, 8), MAT.glove, -side * (gw / 2 + r * 0.6), y, -gd / 2 + 0.01, h);
    tip.rotation.x = Math.PI / 2;
  }
  // Index finger laid forward along the frame (trigger discipline / support)
  if (opts.indexForward) {
    const idx = mesh(new CapsuleGeometry(r * 0.94, 0.052, 4, 10), MAT.glove, side * (gw / 2 + 0.006), 0.002, -gd / 2 - 0.022, h);
    idx.rotation.x = Math.PI / 2;
    mesh(rbox(0.01, 0.009, 0.014, 0.002), MAT.gloveKnuckle, side * (gw / 2 + 0.012), 0.003, -gd / 2 - 0.016, h);
  }
  // Thumb along the far side, pointing forward
  const th = mesh(new CapsuleGeometry(0.0105, 0.046, 4, 10), MAT.glove, -side * (gw / 2 + 0.009), 0.004, -0.006, h);
  th.rotation.x = Math.PI / 2 - 0.15;
  th.rotation.y = side * 0.12;
  return h;
}

/**
 * Adds a tactical glove cuff, velcro wrist strap, glowing GPS watch (left wrist),
 * and textured ripstop/camo combat sleeve forearm pointing along `dirParent`.
 */
export function addForearm(hand: Group, dirParent: Vector3, side: 1 | -1, len = 0.42): void {
  let top: Object3D = hand;
  while (top.parent) top = top.parent;
  top.updateMatrixWorld(true);
  const inv = hand.getWorldQuaternion(new Quaternion()).invert();
  const d = dirParent.clone().normalize().applyQuaternion(inv);
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), d);
  const wrist = new Vector3(side * 0.012, -0.06, 0.035);

  const arm = new Group();
  arm.position.copy(wrist);
  arm.quaternion.copy(q);
  hand.add(arm);

  // Tapered glove gauntlet + velcro wrist strap
  mesh(cylZ(0.03, 0.068, 16, 0.033), MAT.glove, 0, 0, 0.03, arm);
  mesh(cylZ(0.0345, 0.018, 18, 0.0345), MAT.gloveStrap, 0, 0, 0.044, arm);
  mesh(rbox(0.018, 0.008, 0.016, 0.002), MAT.gloveKnuckle, 0, 0.032, 0.044, arm); // strap buckle

  // Left wrist tactical OLED GPS watch (visible in first-person!)
  if (side === -1) {
    const watch = new Group();
    watch.position.set(0.014, 0.031, 0.056);
    watch.rotation.z = -0.35;
    arm.add(watch);
    mesh(rbox(0.034, 0.011, 0.038, 0.004), MAT.dark, 0, 0, 0, watch);
    mesh(rbox(0.025, 0.003, 0.028, 0.001), MAT.watchGlow, 0, 0.0055, 0, watch);
  }

  // Rolled tactical cuff + unit color trim + ripstop/camo combat sleeve
  mesh(new TorusGeometry(0.036, 0.0075, 8, 22), MAT.cuff, 0, 0, 0.072, arm);
  mesh(cylZ(0.0372, 0.012, 18, 0.0378), MAT.unitTrim, 0, 0, 0.088, arm);
  mesh(cylZ(0.036, len, 18, 0.044), MAT.sleeve, 0, 0, 0.072 + len / 2, arm);
}

/** Flashbang (M84 style) for the throw viewmodel / world projectile. */
export function buildFlashbang(): Group {
  const g = new Group();
  mesh(new CylinderGeometry(0.022, 0.022, 0.11, 18), MAT.cerakote, 0, 0, 0, g);
  for (let i = 0; i < 5; i++) mesh(new CylinderGeometry(0.0225, 0.0225, 0.004, 18), MAT.dark, 0, -0.04 + i * 0.02, 0, g);
  mesh(new CylinderGeometry(0.012, 0.016, 0.02, 14), MAT.steel, 0, 0.064, 0, g);
  const lever = mesh(box(0.008, 0.08, 0.004), MAT.steel, 0.0, 0.03, 0.024, g);
  lever.rotation.x = 0.1;
  mesh(new TorusGeometry(0.01, 0.0015, 6, 16), MAT.steel, 0.016, 0.075, 0, g);
  return g;
}

/** Breach charge (strip charge on a door). */
export function buildBreachCharge(): Group {
  const g = new Group();
  mesh(rbox(0.08, 0.32, 0.03, 0.006), MAT.cerakote, 0, 0, 0, g);
  mesh(rbox(0.05, 0.04, 0.04, 0.006), MAT.polymer, 0, 0.12, 0.012, g);
  mesh(box(0.008, 0.008, 0.004), MAT.redDot, 0.012, 0.13, 0.033, g);
  mesh(box(0.084, 0.02, 0.032), MAT.dark, 0, -0.1, 0, g);
  mesh(box(0.084, 0.02, 0.032), MAT.dark, 0, 0.06, 0, g);
  return g;
}

/** Disable shadows / set flags for every mesh under `o`. */
export function prepViewmodel(o: Object3D): void {
  o.traverse((c) => {
    const m = c as Mesh;
    if (m.isMesh) {
      m.castShadow = false;
      m.receiveShadow = false;
      m.frustumCulled = false;
    }
  });
}
