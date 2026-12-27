/**
 * Live 3D Soldier + Weapon Showcase Preview for the Briefing Loadout screen.
 * Loads GitHub glTF/GLB soldier models (soldier.glb / operator.glb) via
 * game.assets, plays their Idle clip, applies unit color tinting, and renders
 * the currently selected 3D firearm (with FP hands stripped) right in the
 * foreground showcase — including live spinning barrels for the M134 Minigun.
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
import { WEAPONS, type WeaponId } from '../../player/Weapons';

export class SoldierPreview {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer | null = null;
  private scene = new Scene();
  private camera = new PerspectiveCamera(35, 0.78, 0.1, 20);
  private stage = new Group();
  private weaponPivot = new Group();
  private rimLight: PointLight;
  private currentModel: Object3D | null = null;
  private currentWeapon: Object3D | null = null;
  private weaponSpinner: Object3D | null = null;
  private mixer: AnimationMixer | null = null;
  private raf = 0;
  private lastT = 0;
  private elapsed = 0;
  private active = false;
  private dragging = false;
  private lastX = 0;
  private yaw = 0.25;
  private loadSeq = 0;
  private activeSoldierId: string | null = null;
  private activeWeaponId: WeaponId | null = null;

  constructor(private game: Game) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'soldier-canvas';

    this.camera.position.set(0, 1.08, 2.95);
    this.camera.lookAt(0, 0.96, 0);

    // Subtle dark tactical plinth for the soldier
    const plinth = new Mesh(
      new CylinderGeometry(0.68, 0.74, 0.08, 36),
      new MeshStandardMaterial({ color: 0x161c24, roughness: 0.72, metalness: 0.35 }),
    );
    plinth.position.y = -0.04;
    this.stage.add(plinth);
    this.stage.position.set(0, 0.06, -0.18);
    this.scene.add(this.stage);

    // Dedicated foreground 3D weapon showcase pivot (clearly visible in front/lower-center)
    this.weaponPivot.position.set(0, 0.44, 1.05);
    this.scene.add(this.weaponPivot);

    // 3-point tactical studio lighting
    this.scene.add(new AmbientLight(0x9bb2cf, 1.05));
    const key = new DirectionalLight(0xf2f6ff, 2.3);
    key.position.set(2.2, 3.2, 2.8);
    this.scene.add(key);

    const fill = new DirectionalLight(0x6382a3, 1.15);
    fill.position.set(-2.5, 1.8, 1.4);
    this.scene.add(fill);

    this.rimLight = new PointLight(0x5fa4e6, 7, 7, 1.6);
    this.rimLight.position.set(-1.1, 1.9, -1.4);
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
      r.toneMappingExposure = 1.18;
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
    this.rimLight.color.set(soldier.accentColor);
    if (this.activeSoldierId === soldier.id && this.currentModel) return;
    this.activeSoldierId = soldier.id;
    const seq = ++this.loadSeq;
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
      // Hide any built-in enemy rifle inside operator.glb so it doesn't clash with the chosen weapon
      root.traverse((obj) => {
        if (/rifle|gun|weapon/i.test(obj.name)) obj.visible = false;
      });
      root.updateMatrixWorld(true);
      const box = new Box3().setFromObject(root);
      const size = box.getSize(new Vector3());
      const scale = size.y > 0.05 ? 1.76 / size.y : 1;
      root.scale.setScalar(scale);
      root.updateMatrixWorld(true);
      const box2 = new Box3().setFromObject(root);
      const center = box2.getCenter(new Vector3());
      root.position.set(-center.x, -box2.min.y, -center.z);

      const wrapper = new Group();
      wrapper.add(root);
      wrapper.rotation.y = Math.PI;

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
            sm.envMapIntensity = 1.25;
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

  /** Display the selected firearm's 3D model in the foreground showcase. */
  setWeapon(id: WeaponId): void {
    if (this.activeWeaponId === id && this.currentWeapon) return;
    this.activeWeaponId = id;
    if (this.currentWeapon) {
      this.weaponPivot.remove(this.currentWeapon);
      this.currentWeapon = null;
    }
    this.weaponSpinner = null;

    const def = WEAPONS[id];
    if (!def) return;
    const built = def.build();
    const gun = built.root;

    // Strip first-person hands & forearms so the pure 3D weapon model is showcased cleanly
    const toRemove: Object3D[] = [];
    gun.traverse((obj) => {
      if (obj.name === 'vm-hand-r' || obj.name === 'vm-hand-l') toRemove.push(obj);
    });
    for (const o of toRemove) o.removeFromParent();

    // Normalize gun to a consistent showcase width (~0.88 m for rifles/minigun, ~0.52 m for pistols)
    gun.updateMatrixWorld(true);
    const box = new Box3().setFromObject(gun);
    const size = box.getSize(new Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.05);
    const targetSpan = def.slot === 'secondary' ? 0.5 : id === 'minigun' ? 0.92 : 0.84;
    const scale = targetSpan / maxDim;
    gun.scale.setScalar(scale);
    gun.updateMatrixWorld(true);
    const box2 = new Box3().setFromObject(gun);
    const center = box2.getCenter(new Vector3());
    gun.position.set(-center.x, -center.y, -center.z);

    // Orient sideways (+X = muzzle) so the gun's full side profile reads clearly
    const holder = new Group();
    holder.add(gun);
    holder.rotation.set(0.08, -Math.PI / 2 + 0.22, 0.04);

    this.weaponPivot.add(holder);
    this.currentWeapon = holder;
    this.weaponSpinner = built.spinner ?? null;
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
      this.elapsed += dt;
      if (!this.dragging) this.yaw += dt * 0.32;
      this.stage.rotation.y = this.yaw;
      // Gentle showcase sway + live barrel spin for the Minigun!
      this.weaponPivot.position.y = 0.44 + Math.sin(this.elapsed * 1.9) * 0.018;
      this.weaponPivot.rotation.y = Math.sin(this.elapsed * 0.85) * 0.34;
      if (this.weaponSpinner) this.weaponSpinner.rotation.z += dt * 7.5;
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
