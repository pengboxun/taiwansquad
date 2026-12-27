/**
 * Live 3D Soldier Turntable Preview for the Briefing Loadout screen.
 * Loads GitHub glTF/GLB soldier models (soldier.glb / operator.glb) via
 * game.assets, plays their Idle clip, applies unit color tinting, and
 * supports smooth auto-rotation + drag-to-orbit.
 */
import {
  ACESFilmicToneMapping,
  AmbientLight,
  AnimationMixer,
  Box3,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  PointLight,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Game } from '../../core/Game';
import type { SoldierDef } from '../../player/Loadout';

export class SoldierPreview {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer | null = null;
  private scene = new Scene();
  private camera = new PerspectiveCamera(34, 0.78, 0.1, 20);
  private stage = new Group();
  private rimLight: PointLight;
  private currentModel: Object3D | null = null;
  private mixer: AnimationMixer | null = null;
  private raf = 0;
  private lastT = 0;
  private active = false;
  private dragging = false;
  private lastX = 0;
  private yaw = 0.28;
  private loadSeq = 0;

  constructor(private game: Game) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'soldier-canvas';

    this.camera.position.set(0, 1.08, 2.75);
    this.camera.lookAt(0, 0.96, 0);

    // Subtle dark tactical plinth
    const plinth = new Mesh(
      new CylinderGeometry(0.68, 0.74, 0.08, 36),
      new MeshStandardMaterial({ color: 0x161c24, roughness: 0.72, metalness: 0.35 }),
    );
    plinth.position.y = -0.04;
    this.stage.add(plinth);
    this.scene.add(this.stage);

    // 3-point tactical studio lighting
    this.scene.add(new AmbientLight(0x8fa8c8, 0.9));
    const key = new DirectionalLight(0xeef4ff, 2.1);
    key.position.set(2.2, 3.2, 2.6);
    this.scene.add(key);

    const fill = new DirectionalLight(0x557799, 1.0);
    fill.position.set(-2.5, 1.8, 1.2);
    this.scene.add(fill);

    this.rimLight = new PointLight(0x5fa4e6, 6, 6, 1.6);
    this.rimLight.position.set(-1.1, 1.9, -1.5);
    this.scene.add(this.rimLight);

    // Drag to orbit
    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.yaw += (e.clientX - this.lastX) * 0.012;
      this.lastX = e.clientX;
    });
    const endDrag = () => (this.dragging = false);
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
  }

  private ensureRenderer(): WebGLRenderer | null {
    if (this.renderer) return this.renderer;
    try {
      const r = new WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
      r.outputColorSpace = SRGBColorSpace;
      r.toneMapping = ACESFilmicToneMapping;
      r.toneMappingExposure = 1.15;
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer = r;
      this.resize();
      return r;
    } catch {
      return null;
    }
  }

  resize(): void {
    if (!this.renderer) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(180, Math.floor(rect.width || 280));
    const h = Math.max(240, Math.floor(rect.height || 360));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  async setSoldier(soldier: SoldierDef): Promise<void> {
    const seq = ++this.loadSeq;
    this.rimLight.color.set(soldier.accentColor);
    try {
      const gltf = await this.game.assets.gltf(soldier.modelUrl);
      if (seq !== this.loadSeq) return;
      if (this.currentModel) {
        this.stage.remove(this.currentModel);
        this.currentModel = null;
      }
      this.mixer?.stopAllAction();
      this.mixer = null;

      const root = cloneSkinned(gltf.scene);
      // Normalize scale to ~1.78 m tall and stand feet at y = 0
      root.updateMatrixWorld(true);
      const box = new Box3().setFromObject(root);
      const size = box.getSize(new Vector3());
      const scale = size.y > 0.05 ? 1.78 / size.y : 1;
      root.scale.setScalar(scale);
      root.updateMatrixWorld(true);
      const box2 = new Box3().setFromObject(root);
      const center = box2.getCenter(new Vector3());
      root.position.set(-center.x, -box2.min.y, -center.z);

      // Face camera (+Z): operator.glb faces -Z while Soldier.glb faces -Z too
      const wrapper = new Group();
      wrapper.add(root);
      wrapper.rotation.y = Math.PI;

      // Apply subtle unit tint so each operator has distinct gear look
      const tint = new Color(soldier.previewTint);
      root.traverse((obj) => {
        const m = obj as Mesh;
        if (!m.isMesh || !m.material) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        const cloned = mats.map((mat) => {
          const c = mat.clone();
          if ((c as MeshStandardMaterial).isMeshStandardMaterial) {
            const sm = c as MeshStandardMaterial;
            sm.color.multiply(tint);
            sm.envMapIntensity = 1.2;
          }
          return c;
        });
        m.material = Array.isArray(m.material) ? cloned : cloned[0];
      });

      this.stage.add(wrapper);
      this.currentModel = wrapper;

      if (gltf.animations && gltf.animations.length > 0) {
        this.mixer = new AnimationMixer(root);
        const idle = gltf.animations.find((a) => /^idle$/i.test(a.name)) ?? gltf.animations.find((a) => /idle/i.test(a.name)) ?? gltf.animations[0];
        if (idle) this.mixer.clipAction(idle).play();
      }
    } catch (err) {
      console.warn('[preview] failed to load soldier model', soldier.modelUrl, err);
    }
  }

  start(): void {
    if (this.active) return;
    if (!this.ensureRenderer()) return;
    this.active = true;
    this.resize();
    this.lastT = performance.now();
    const loop = (now: number) => {
      if (!this.active) return;
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - this.lastT) / 1000);
      this.lastT = now;
      if (!this.dragging) this.yaw += dt * 0.35;
      this.stage.rotation.y = this.yaw;
      this.mixer?.update(dt);
      this.renderer?.render(this.scene, this.camera);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.active = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  dispose(): void {
    this.stop();
    this.renderer?.dispose();
    this.renderer = null;
  }
}
