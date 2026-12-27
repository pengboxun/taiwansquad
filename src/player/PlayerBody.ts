/**
 * Visible first-person player body (legs, boots, tactical vest/torso) built from
 * the selected soldier's actual glTF model (`operator.glb` or `soldier.glb`).
 *
 * When the player looks down, they see their chosen operator's exact uniform &
 * boots walking/running/crouching. Head, neck, shoulders/arms, and any embedded
 * rifle are collapsed/hidden so they never clip the camera or first-person hands.
 */
import {
  AnimationAction,
  AnimationMixer,
  Bone,
  Box3,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Vector3,
} from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Game } from '../core/Game';
import type { SoldierDef } from './Loadout';

const HIDE_BONE_RE = /head|neck|shoulder|arm|hand|finger|thumb|index|middle|ring|pinky/i;
const HIDE_MESH_RE = /head|goggle|helmet|rifle|gun|weapon/i;

export class PlayerBody {
  readonly root = new Group();
  private model: Object3D | null = null;
  private mixer: AnimationMixer | null = null;
  private actions: { idle?: AnimationAction; walk?: AnimationAction; run?: AnimationAction; crouch?: AnimationAction } = {};
  private hideBones: Bone[] = [];
  private activeSoldierId: string | null = null;
  private loadSeq = 0;

  constructor(private game: Game) {
    this.root.name = 'player-fp-body';
    this.root.visible = false;
    game.scene.add(this.root);
  }

  async setSoldier(soldier: SoldierDef): Promise<void> {
    if (this.activeSoldierId === soldier.id && this.model) return;
    this.activeSoldierId = soldier.id;
    const seq = ++this.loadSeq;
    try {
      const gltf = await this.game.assets.gltf(soldier.modelUrl);
      if (seq !== this.loadSeq) return;
      this.clearModel();

      const inst = cloneSkinned(gltf.scene);
      inst.updateMatrixWorld(true);
      const box = new Box3().setFromObject(inst);
      const size = box.getSize(new Vector3());
      const scale = size.y > 0.05 ? 1.78 / size.y : 1;
      inst.scale.setScalar(scale);
      inst.updateMatrixWorld(true);
      const box2 = new Box3().setFromObject(inst);
      const center = box2.getCenter(new Vector3());
      inst.position.set(-center.x, -box2.min.y, -center.z);

      const tint = new Color(soldier.previewTint);
      const hideBones: Bone[] = [];
      inst.traverse((obj) => {
        if ((obj as Bone).isBone && HIDE_BONE_RE.test(obj.name)) {
          hideBones.push(obj as Bone);
        }
        const m = obj as Mesh;
        if (!m.isMesh) return;
        if (HIDE_MESH_RE.test(m.name)) {
          m.visible = false;
          return;
        }
        m.castShadow = false;
        m.receiveShadow = true;
        m.frustumCulled = false;
        if (m.material) {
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
        }
      });

      this.hideBones = hideBones;
      this.model = inst;
      this.root.add(inst);

      if (gltf.animations && gltf.animations.length > 0) {
        const mixer = new AnimationMixer(inst);
        this.mixer = mixer;
        const pick = (re: RegExp) => gltf.animations.find((a) => re.test(a.name));
        const idleClip = pick(/^idle$/i) ?? pick(/idle/i) ?? gltf.animations[0];
        const walkClip = pick(/^walk$/i) ?? pick(/walk/i) ?? idleClip;
        const runClip = pick(/^run$/i) ?? pick(/run/i) ?? walkClip;
        const crouchClip = pick(/crouch/i);

        const mk = (clip?: (typeof gltf.animations)[number]) => {
          if (!clip) return undefined;
          const a = mixer.clipAction(clip);
          a.play();
          a.setEffectiveWeight(0);
          return a;
        };
        this.actions = {
          idle: mk(idleClip),
          walk: mk(walkClip),
          run: mk(runClip),
          crouch: mk(crouchClip),
        };
        this.actions.idle?.setEffectiveWeight(1);
      }
    } catch (err) {
      console.warn('[player] failed to load FP body model', soldier.modelUrl, err);
    }
  }

  private clearModel(): void {
    if (this.model) {
      this.root.remove(this.model);
      this.model = null;
    }
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.actions = {};
    this.hideBones = [];
  }

  update(dt: number, feet: Vector3, yaw: number, speed: number, crouched: boolean, sprinting: boolean, visible: boolean): void {
    this.root.visible = visible && !!this.model;
    if (!this.root.visible || !this.model) return;

    // Position slightly behind camera center so chest/legs align naturally when looking down
    const backX = Math.sin(yaw) * 0.16;
    const backZ = Math.cos(yaw) * 0.16;
    this.root.position.set(feet.x + backX, feet.y, feet.z + backZ);
    // Both operator.glb and soldier.glb face -Z at rotation.y = 0, matching player yaw!
    this.root.rotation.set(0, yaw, 0);

    // Blend locomotion weights smoothly
    const moving = speed > 0.25;
    const wRun = moving && sprinting ? 1 : 0;
    const wWalk = moving && !sprinting ? Math.min(1, speed / 2.6) : 0;
    const wCrouch = crouched && this.actions.crouch ? 0.85 : 0;
    const wIdle = Math.max(0, 1 - Math.max(wRun, wWalk, wCrouch));

    const damp = (act: AnimationAction | undefined, target: number) => {
      if (!act) return;
      const cur = act.getEffectiveWeight();
      act.setEffectiveWeight(cur + (target - cur) * Math.min(1, dt * 10));
    };
    damp(this.actions.idle, wIdle);
    damp(this.actions.walk, wWalk * (1 - wCrouch * 0.5));
    damp(this.actions.run, wRun);
    damp(this.actions.crouch, wCrouch);

    this.mixer?.update(dt);
    // Keep head/neck/arms collapsed AFTER mixer writes bone transforms so they never obstruct view
    for (const b of this.hideBones) b.scale.setScalar(0.0001);
  }

  dispose(): void {
    this.clearModel();
    this.root.removeFromParent();
  }
}
