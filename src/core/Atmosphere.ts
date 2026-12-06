import {
  BackSide,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  EquirectangularReflectionMapping,
  FogExp2,
  Group,
  HemisphereLight,
  InstancedMesh,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PMREMGenerator,
  Quaternion,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Assets } from './Assets';

/**
 * Night atmosphere for a Xinyi District lane:
 *  - procedural sky dome: navy zenith, sodium/neon light-pollution glow at the
 *    horizon, under-lit cloud deck, sparse twinkling stars, moon disc + halo
 *  - FogExp2 warm-teal city haze
 *  - moon DirectionalLight (casts shadows, shadow frustum follows the camera)
 *  - HemisphereLight fill (cool sky / warm sodium bounce)
 *  - IBL: Poly Haven "night" HDRI (CC0, via @pmndrs/assets) → PMREM →
 *    scene.environment at low intensity (falls back to a PMREM of our own sky)
 *  - distant skyline ring + Taipei 101 (unlit, fog-exempt, baked haze)
 *
 * Everything lives under `atmosphere.root` (never in physics or LOS blockers).
 * Level can orient the landmark: `game.atmosphere.setLandmark(yaw, distance)`.
 */
export class Atmosphere {
  readonly root = new Group();
  readonly moon: DirectionalLight;
  readonly hemi: HemisphereLight;
  readonly fog: FogExp2;
  readonly sky: Mesh<SphereGeometry, ShaderMaterial>;
  readonly skyline = new Group();
  readonly taipei101 = new Group();
  /** Unit vector pointing TOWARDS the moon. */
  readonly moonDir = new Vector3();
  /** World-space radius around the camera covered by the moon shadow map. */
  shadowRadius = 35;

  private skyUniforms: Record<string, { value: unknown }>;
  private beacon!: Mesh<SphereGeometry, MeshBasicMaterial>;
  private beaconMat!: MeshBasicMaterial;
  private time = 0;
  private envTex: Texture | null = null;
  private skylineMats: ShaderMaterial[] = [];

  static readonly FOG_COLOR = new Color('#1a2629');

  constructor(private scene: Scene) {
    this.root.name = 'atmosphere';
    scene.add(this.root);

    // --- fog ---------------------------------------------------------------
    this.fog = new FogExp2(Atmosphere.FOG_COLOR.clone(), 0.017);
    scene.fog = this.fog;
    scene.background = null;

    // --- moon --------------------------------------------------------------
    this.moonDir.setFromSphericalCoords(1, MathUtils.degToRad(90 - 38), MathUtils.degToRad(-35));
    this.moon = new DirectionalLight(new Color('#a9bde6'), 0.55);
    this.moon.name = 'moon';
    this.moon.castShadow = true;
    const s = this.moon.shadow;
    s.mapSize.set(2048, 2048);
    s.bias = -0.0004;
    s.normalBias = 0.035;
    s.radius = 3;
    s.camera.near = 1;
    s.camera.far = 220;
    this.setShadowRadius(this.shadowRadius);
    this.root.add(this.moon, this.moon.target);

    // --- hemisphere fill ---------------------------------------------------
    this.hemi = new HemisphereLight(new Color('#2e4366'), new Color('#3d2a1c'), 0.45);
    this.hemi.name = 'hemi';
    this.root.add(this.hemi);

    // --- sky ---------------------------------------------------------------
    this.skyUniforms = {
      uZenith: { value: new Color('#02040b') },
      uHorizon: { value: new Color('#0f1a24') },
      uGlow: { value: new Color('#5a3a26') }, // sodium/neon light pollution
      uHaze: { value: new Color('#1f4a4c') }, // teal haze band
      uMoonDir: { value: this.moonDir },
      uMoonColor: { value: new Color('#dfe8ff') },
      uTime: { value: 0 },
    };
    const skyMat = new ShaderMaterial({
      name: 'NightSky',
      uniforms: this.skyUniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: BackSide,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.sky = new Mesh(new SphereGeometry(1500, 48, 24), skyMat);
    this.sky.name = 'sky';
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    this.root.add(this.sky);

    // --- skyline + Taipei 101 ---------------------------------------------
    this.buildSkyline();
    this.buildTaipei101();
    this.root.add(this.skyline, this.taipei101);
    this.setLandmark(MathUtils.degToRad(8), 750);
  }

  /**
   * Environment lighting. Tries the CC0 night HDRI from @pmndrs/assets
   * (separate lazy chunk); falls back to a PMREM bake of the procedural sky.
   */
  async initEnvironment(renderer: WebGLRenderer, assets: Assets, intensity = 0.35): Promise<void> {
    const pmrem = new PMREMGenerator(renderer);
    try {
      const mod = await import('@pmndrs/assets/hdri/night.exr.js');
      const tex = await assets.exrLoader.loadAsync(mod.default);
      tex.mapping = EquirectangularReflectionMapping;
      this.envTex = pmrem.fromEquirectangular(tex).texture;
      tex.dispose();
    } catch (err) {
      console.warn('[atmosphere] HDRI failed, using procedural sky env', err);
      const envScene = new Scene();
      const dome = new Mesh(new SphereGeometry(100, 32, 16), this.sky.material);
      envScene.add(dome);
      this.envTex = pmrem.fromScene(envScene, 0.02).texture;
      dome.geometry.dispose();
    }
    pmrem.dispose();
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = intensity;
  }

  /** Place Taipei 101 at compass `yaw` (same convention as player yaw: 0 = -Z) and `distance` metres. */
  setLandmark(yaw: number, distance = 750): void {
    this.taipei101.position.set(-Math.sin(yaw) * distance, -6, -Math.cos(yaw) * distance);
  }

  setShadowRadius(r: number): void {
    this.shadowRadius = r;
    const c = this.moon.shadow.camera;
    c.left = -r;
    c.right = r;
    c.top = r;
    c.bottom = -r;
    c.updateProjectionMatrix();
  }

  setShadowMapSize(size: number): void {
    const s = this.moon.shadow;
    if (s.mapSize.x === size) return;
    s.mapSize.set(size, size);
    s.map?.dispose();
    s.map = null;
  }

  private tmp = new Vector3();
  private tmp2 = new Vector3();
  private lightSpace = new Matrix4();
  private lightSpaceInv = new Matrix4();

  update(dt: number, camera: PerspectiveCamera): void {
    this.time += dt;
    this.skyUniforms.uTime.value = this.time;
    this.sky.position.copy(camera.position);
    this.skyline.position.set(camera.position.x * 0.98, 0, camera.position.z * 0.98); // parallax-free ring

    // Shadow frustum follows the camera, snapped to shadow texels to stop shimmering.
    const target = this.tmp.copy(camera.position);
    const texel = (this.shadowRadius * 2) / this.moon.shadow.mapSize.x;
    this.lightSpace.lookAt(ORIGIN, this.tmp2.copy(this.moonDir).negate(), UP);
    this.lightSpaceInv.copy(this.lightSpace).invert();
    target.applyMatrix4(this.lightSpaceInv);
    target.x = Math.round(target.x / texel) * texel;
    target.y = Math.round(target.y / texel) * texel;
    target.applyMatrix4(this.lightSpace);
    this.moon.target.position.copy(target);
    this.moon.position.copy(target).addScaledVector(this.moonDir, 120);
    this.moon.target.updateMatrixWorld();

    // aviation beacon blink on the spire
    const on = (this.time % 1.6) < 0.35;
    this.beaconMat.color.setRGB(on ? 9 : 0.25, on ? 0.5 : 0.02, on ? 0.4 : 0.02);
  }

  // ------------------------------------------------------------------------
  private makeSkylineMaterial(opts: { tint: Color; lit: number; glass: Color; seed: number }): ShaderMaterial {
    const m = new ShaderMaterial({
      name: 'SkylineWindows',
      uniforms: {
        uTint: { value: opts.tint },
        uGlass: { value: opts.glass },
        uLit: { value: opts.lit },
        uSeed: { value: opts.seed },
        uHaze: { value: Atmosphere.FOG_COLOR.clone().multiplyScalar(0.9) },
        uGlow: { value: new Color('#4a3020') },
      },
      vertexShader: SKYLINE_VERT,
      fragmentShader: SKYLINE_FRAG,
      fog: false,
    });
    this.skylineMats.push(m);
    return m;
  }

  private buildSkyline(): void {
    const rng = mulberry32(101);
    const count = 260;
    const geo = new BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    const mat = this.makeSkylineMaterial({ tint: new Color('#ffc98a'), lit: 0.2, glass: new Color('#05080b'), seed: 3.1 });
    const inst = new InstancedMesh(geo, mat, count);
    inst.name = 'skyline';
    inst.frustumCulled = false;
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    for (let i = 0; i < count; i++) {
      const a = rng() * Math.PI * 2;
      const d = 320 + rng() * 650;
      const tall = rng() < 0.1;
      const h = (tall ? 90 + rng() * 120 : 20 + rng() * 55) * (0.6 + 0.4 * Math.min(1, (d - 320) / 400));
      const w = 18 + rng() * 30;
      const dd = 18 + rng() * 30;
      q.setFromAxisAngle(up, rng() * Math.PI);
      m.compose(new Vector3(Math.cos(a) * d, -4, Math.sin(a) * d), q, new Vector3(w, h, dd));
      inst.setMatrixAt(i, m);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.skyline.add(inst);
  }

  private buildTaipei101(): void {
    const g = this.taipei101;
    g.name = 'taipei101';
    const parts = [];
    const sq = (rTop: number, rBot: number, h: number, y: number) => {
      const c = new CylinderGeometry(rTop * Math.SQRT2, rBot * Math.SQRT2, h, 4, 1, false, Math.PI / 4);
      c.translate(0, y + h / 2, 0);
      return c.toNonIndexed();
    };
    // podium + tapered base (0–90 m)
    parts.push(sq(34, 42, 25, 0));
    parts.push(sq(24, 31, 65, 25));
    // 8 flared "bamboo" modules, 8 floors each (~33.6 m)
    let y = 90;
    for (let i = 0; i < 8; i++) {
      parts.push(sq(27, 22.5, 33.6, y));
      y += 33.6;
    }
    // top body, pinnacle sections, spire
    parts.push(sq(18, 21, 16, y));
    y += 16;
    parts.push(sq(13, 16, 26, y));
    y += 26;
    parts.push(sq(8, 11, 18, y));
    y += 18;
    const towerTop = y;
    const body = mergeGeometries(parts, false)!;
    const mat = this.makeSkylineMaterial({ tint: new Color('#a8ffdc'), lit: 0.75, glass: new Color('#0d1d1c'), seed: 7.7 });
    const tower = new Mesh(body, mat);
    tower.frustumCulled = false;
    g.add(tower);

    // spire
    const spire = new Mesh(
      new CylinderGeometry(0.8, 2.2, 60, 8).translate(0, towerTop + 30, 0),
      new MeshBasicMaterial({ color: new Color(0.55, 0.62, 0.6), fog: false }),
    );
    g.add(spire);
    // module edge light strips (bloom): a thin glowing band at the top of each module
    const stripMat = new MeshBasicMaterial({ color: new Color(1.8, 3.2, 2.4), fog: false });
    const strips = [];
    for (let i = 0; i < 8; i++) {
      const sy = 90 + 33.6 * (i + 1) - 0.8;
      strips.push(sq(27.3, 27.2, 0.8, sy));
    }
    g.add(new Mesh(mergeGeometries(strips, false)!, stripMat));
    // beacon
    this.beaconMat = new MeshBasicMaterial({ color: new Color(6, 0.3, 0.3), fog: false });
    this.beacon = new Mesh(new SphereGeometry(2.2, 8, 6), this.beaconMat);
    this.beacon.position.y = towerTop + 61;
    g.add(this.beacon);
    g.traverse((o: Object3D) => {
      o.castShadow = false;
      o.receiveShadow = false;
    });
  }

  dispose(): void {
    this.envTex?.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.skylineMats.forEach((m) => m.dispose());
    this.root.removeFromParent();
  }
}

const ORIGIN = new Vector3();
const UP = new Vector3(0, 1, 0);

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww; // always at far plane
  gl_Position.z = gl_Position.w * 0.99999;
}`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uZenith, uHorizon, uGlow, uHaze, uMoonDir, uMoonColor;
uniform float uTime;
varying vec3 vDir;

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  float hc = max(h, 0.0);

  vec3 col = mix(uHorizon, uZenith, pow(hc, 0.42));
  col += uGlow * exp(-hc * 10.0) * 0.85;        // sodium/neon light dome near horizon
  col += uHaze * exp(-hc * 3.5) * 0.25;         // teal haze band

  // low cloud deck, lit from below by the city
  vec2 cp = d.xz / (hc + 0.12) * 0.9 + vec2(uTime * 0.0035, uTime * 0.0012);
  float c = fbm(vec3(cp * 1.4, uTime * 0.002));
  float cloud = smoothstep(0.48, 0.82, c) * smoothstep(0.0, 0.18, hc);
  vec3 cloudCol = uGlow * (0.35 + 0.9 * exp(-hc * 3.0)) + uHaze * 0.08;
  col = mix(col, cloudCol, cloud * 0.75);

  // sparse stars (Taipei light pollution hides most)
  vec3 sp = d * 420.0;
  vec3 cell = floor(sp);
  float r = hash13(cell);
  vec3 f = fract(sp) - 0.5;
  float star = step(0.9965, r) * smoothstep(0.3, 0.0, length(f));
  float tw = 0.65 + 0.35 * sin(uTime * (2.0 + r * 5.0) + r * 80.0);
  col += vec3(0.9, 0.95, 1.0) * star * tw * 1.4 * (1.0 - cloud) * smoothstep(0.12, 0.45, hc);

  // moon disc + halo
  float md = dot(d, normalize(uMoonDir));
  float disc = smoothstep(0.99990, 0.99994, md);
  float crater = 0.85 + 0.15 * noise(d * 900.0);
  col += uMoonColor * disc * 5.0 * crater;
  col += uMoonColor * (pow(max(md, 0.0), 400.0) * 0.35 + pow(max(md, 0.0), 24.0) * 0.035) * (1.0 - cloud * 0.6);

  // below horizon: glow of the city fading to dark
  if (h < 0.0) col = mix(uHorizon + uGlow * 0.85, uGlow * 0.35, clamp(-h * 6.0, 0.0, 1.0));

  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const SKYLINE_VERT = /* glsl */ `
varying vec3 vLocal;
varying vec3 vScale;
varying vec3 vNormal2;
varying float vWorldY;
void main() {
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
    m = modelMatrix * instanceMatrix;
  #endif
  vScale = vec3(length(m[0].xyz), length(m[1].xyz), length(m[2].xyz));
  vLocal = position * vScale;
  vNormal2 = normal;
  vec4 wp = m * vec4(position, 1.0);
  vWorldY = wp.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const SKYLINE_FRAG = /* glsl */ `
uniform vec3 uTint, uGlass, uHaze, uGlow;
uniform float uLit, uSeed;
varying vec3 vLocal;
varying vec3 vScale;
varying vec3 vNormal2;
varying float vWorldY;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec3 n = abs(vNormal2);
  vec3 col = uGlass;
  if (n.y < 0.5) {
    float u = n.x > n.z ? vLocal.z : vLocal.x;
    vec2 g = vec2(u / 3.2, vLocal.y / 3.6);
    vec2 cell = floor(g);
    vec2 f = fract(g);
    float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.25, f.y) * step(f.y, 0.85);
    float r = hash12(cell + uSeed + floor(vScale.xz * 7.0));
    float lit = step(1.0 - uLit, r);
    vec3 wc = mix(uTint, vec3(0.75, 0.85, 1.0), step(0.8, hash12(cell * 1.7 + uSeed)));
    col += wc * win * lit * (0.3 + 0.45 * hash12(cell + 9.1));
  }
  // atmospheric haze: low parts sink into the light-pollution haze; silhouettes stay darker than the sky glow
  float low = exp(-max(vWorldY, 0.0) / 60.0);
  col = mix(col, uHaze + uGlow * 0.35, 0.25 + 0.45 * low);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;
