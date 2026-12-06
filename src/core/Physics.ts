import { Box3, BufferGeometry, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import type * as RAPIERNS from '@dimforge/rapier3d-compat';
import type { ColliderTag } from '../types';

export type RAPIER = typeof RAPIERNS;
export type Collider = RAPIERNS.Collider;
export type RigidBody = RAPIERNS.RigidBody;

export interface RaycastHit {
  point: Vector3;
  normal: Vector3;
  distance: number;
  collider: Collider;
  tag: ColliderTag | undefined;
}

export interface RaycastOptions {
  /** Ignore this collider (e.g. the shooter's own capsule). */
  exclude?: Collider;
  /** Return false to skip a collider. */
  filter?: (tag: ColliderTag | undefined, c: Collider) => boolean;
  /** Treat sensors as hits. Default false. */
  includeSensors?: boolean;
}

export interface CharacterOptions {
  radius?: number; // default 0.35
  height?: number; // total standing height incl. caps, default 1.8
  stepHeight?: number; // default 0.35
  maxSlopeDeg?: number; // default 50
  snapToGround?: number; // default 0.3
  tag?: ColliderTag;
}

/**
 * A kinematic capsule driven by Rapier's KinematicCharacterController.
 * `position` is the FEET position (bottom of capsule). Call `move()` from
 * fixedUpdate with a desired displacement (include gravity yourself).
 */
export class PhysicsCharacter {
  readonly position = new Vector3();
  grounded = false;
  radius: number;
  height: number;
  private tmp = new Vector3();

  constructor(
    private physics: Physics,
    readonly body: RigidBody,
    readonly collider: Collider,
    readonly controller: RAPIERNS.KinematicCharacterController,
    radius: number,
    height: number,
    feet: Vector3,
  ) {
    this.radius = radius;
    this.height = height;
    this.position.copy(feet);
  }

  /** Move by `delta` (metres this step). Returns the displacement actually applied. */
  move(delta: Vector3, out = new Vector3()): Vector3 {
    this.controller.computeColliderMovement(this.collider, delta, this.physics.R.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    out.set(m.x, m.y, m.z);
    this.position.add(out);
    this.syncBody();
    return out;
  }

  teleport(feet: Vector3): void {
    this.position.copy(feet);
    const c = this.centerOf(this.tmp);
    this.body.setTranslation(c, true);
    this.body.setNextKinematicTranslation(c);
  }

  /** Change capsule height (e.g. crouch 1.1, stand 1.8). Keeps feet planted. Caller should check headroom with `physics.raycast` before standing up. */
  setHeight(h: number): void {
    this.height = Math.max(h, this.radius * 2 + 0.01);
    this.collider.setHalfHeight(this.height / 2 - this.radius);
    this.teleport(this.position);
  }

  private centerOf(out: Vector3) {
    return out.set(this.position.x, this.position.y + this.height / 2, this.position.z);
  }

  private syncBody() {
    this.body.setNextKinematicTranslation(this.centerOf(this.tmp));
  }

  dispose(): void {
    this.physics.world.removeCharacterController(this.controller);
    this.physics.world.removeRigidBody(this.body);
  }
}

/**
 * Rapier wrapper. Rapier is loaded with a dynamic import (own chunk) and the
 * async compat init — call `await physics.init()` once (Game does this).
 *
 * Static colliders: `addTrimesh(mesh)` for arbitrary static geometry (walls,
 * stairs, floors), `addBox(mesh)` for box-like props (cheaper, uses the mesh's
 * local bounding box × world transform), `addBoxAt(center, halfExtents, quat)`.
 * Tag colliders (ColliderTag) so raycasts can be mapped back to entities.
 */
export class Physics {
  R!: RAPIER;
  world!: RAPIERNS.World;
  readonly gravity = new Vector3(0, -9.81, 0);
  private tags = new Map<number, ColliderTag>();
  private ready = false;

  async init(): Promise<void> {
    if (this.ready) return;
    const mod = await import('@dimforge/rapier3d-compat');
    const R = ((mod as unknown as { default?: RAPIER }).default ?? mod) as RAPIER;
    await R.init();
    this.R = R;
    this.world = new R.World({ x: this.gravity.x, y: this.gravity.y, z: this.gravity.z });
    this.world.timestep = 1 / 60;
    this.ready = true;
  }

  get isReady(): boolean {
    return this.ready;
  }

  step(): void {
    this.world.step();
  }

  // ---- tags ---------------------------------------------------------------
  tag(c: Collider, tag: ColliderTag): Collider {
    this.tags.set(c.handle, tag);
    return c;
  }
  getTag(c: Collider): ColliderTag | undefined {
    return this.tags.get(c.handle);
  }

  removeCollider(c: Collider): void {
    this.tags.delete(c.handle);
    this.world.removeCollider(c, true);
  }

  // ---- static colliders ---------------------------------------------------
  /** Static triangle mesh from a THREE mesh, baked in world space (uses mesh.matrixWorld). */
  addTrimesh(mesh: Mesh, tag: ColliderTag = { kind: 'world' }): Collider {
    mesh.updateWorldMatrix(true, false);
    const geo = mesh.geometry as BufferGeometry;
    const pos = geo.getAttribute('position');
    const verts = new Float32Array(pos.count * 3);
    const v = new Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      verts[i * 3] = v.x;
      verts[i * 3 + 1] = v.y;
      verts[i * 3 + 2] = v.z;
    }
    let indices: Uint32Array;
    if (geo.index) indices = Uint32Array.from(geo.index.array as ArrayLike<number>);
    else indices = Uint32Array.from({ length: pos.count }, (_, i) => i);
    const desc = this.R.ColliderDesc.trimesh(verts, indices);
    return this.tag(this.world.createCollider(desc), tag);
  }

  /** Static box fitted to the mesh's LOCAL bounding box, placed with its world position/rotation/scale. */
  addBox(obj: Mesh | Object3D, tag: ColliderTag = { kind: 'world' }): Collider {
    obj.updateWorldMatrix(true, false);
    const box = new Box3();
    if ((obj as Mesh).isMesh) {
      const g = (obj as Mesh).geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      box.copy(g.boundingBox!);
    } else {
      box.setFromObject(obj); // fallback: world AABB
      const he = box.getSize(new Vector3()).multiplyScalar(0.5);
      return this.addBoxAt(box.getCenter(new Vector3()), he, undefined, tag);
    }
    const p = new Vector3(), q = new Quaternion(), s = new Vector3();
    obj.matrixWorld.decompose(p, q, s);
    const he = box.getSize(new Vector3()).multiplyScalar(0.5).multiply(s);
    const center = box.getCenter(new Vector3()).multiply(s).applyQuaternion(q).add(p);
    return this.addBoxAt(center, he.set(Math.abs(he.x), Math.abs(he.y), Math.abs(he.z)), q, tag);
  }

  addBoxAt(center: Vector3, halfExtents: Vector3, rotation?: Quaternion, tag: ColliderTag = { kind: 'world' }): Collider {
    const desc = this.R.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z).setTranslation(center.x, center.y, center.z);
    if (rotation) desc.setRotation({ x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w });
    return this.tag(this.world.createCollider(desc), tag);
  }

  /** Non-blocking trigger volume (axis-aligned). Use `world.intersectionsWithShape` or your own Box3 checks. */
  addSensorBox(center: Vector3, halfExtents: Vector3, tag: ColliderTag): Collider {
    const desc = this.R.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z).setTranslation(center.x, center.y, center.z).setSensor(true);
    return this.tag(this.world.createCollider(desc), tag);
  }

  // ---- queries -------------------------------------------------------------
  /** Physics raycast (hits ALL colliders incl. characters). `dir` need not be normalised. */
  raycast(origin: Vector3, dir: Vector3, maxDist: number, opts: RaycastOptions = {}): RaycastHit | null {
    const d = dir.clone().normalize();
    const ray = new this.R.Ray(origin, d);
    const flags = opts.includeSensors ? undefined : this.R.QueryFilterFlags.EXCLUDE_SENSORS;
    const pred = opts.filter ? (c: Collider) => opts.filter!(this.getTag(c), c) : undefined;
    const hit = this.world.castRayAndGetNormal(ray, maxDist, true, flags, undefined, opts.exclude, undefined, pred);
    if (!hit) return null;
    return {
      point: origin.clone().addScaledVector(d, hit.timeOfImpact),
      normal: new Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      distance: hit.timeOfImpact,
      collider: hit.collider,
      tag: this.getTag(hit.collider),
    };
  }

  // ---- characters -----------------------------------------------------------
  /** Kinematic capsule + character controller. `feet` = ground contact point. */
  createCharacter(feet: Vector3, opts: CharacterOptions = {}): PhysicsCharacter {
    const radius = opts.radius ?? 0.35;
    const height = opts.height ?? 1.8;
    const R = this.R;
    const body = this.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(feet.x, feet.y + height / 2, feet.z));
    const collider = this.world.createCollider(R.ColliderDesc.capsule(height / 2 - radius, radius), body);
    if (opts.tag) this.tag(collider, opts.tag);
    const ctrl = this.world.createCharacterController(0.02);
    ctrl.setUp({ x: 0, y: 1, z: 0 });
    ctrl.setSlideEnabled(true);
    ctrl.enableAutostep(opts.stepHeight ?? 0.35, 0.15, false);
    ctrl.enableSnapToGround(opts.snapToGround ?? 0.3);
    ctrl.setMaxSlopeClimbAngle(((opts.maxSlopeDeg ?? 50) * Math.PI) / 180);
    ctrl.setMinSlopeSlideAngle((60 * Math.PI) / 180);
    ctrl.setApplyImpulsesToDynamicBodies(true);
    return new PhysicsCharacter(this, body, collider, ctrl, radius, height, feet);
  }

  dispose(): void {
    this.world?.free();
    this.tags.clear();
    this.ready = false;
  }
}
