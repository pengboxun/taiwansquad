import { BufferGeometry, Mesh, Raycaster, Vector3, type Object3D } from 'three';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import type { EnemyHandle, HostageHandle, LevelData, PlayerHandle, World } from '../types';

// Patch three once: every Mesh raycast uses the BVH when geometry.boundsTree exists.
BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
Mesh.prototype.raycast = acceleratedRaycast;

/** Shared registry + line-of-sight queries. Accessible as `game.world`. */
export class GameWorld implements World {
  player: PlayerHandle | null = null;
  enemies = new Map<string, EnemyHandle>();
  hostage: HostageHandle | null = null;
  level: LevelData | null = null;

  private blockers: Mesh[] = [];
  private raycaster = new Raycaster();
  private dir = new Vector3();

  constructor() {
    this.raycaster.firstHitOnly = true;
  }

  setLosBlockers(meshes: Mesh[]): void {
    this.blockers = [];
    meshes.forEach((m) => this.addLosBlocker(m));
  }

  addLosBlocker(mesh: Mesh): void {
    if (this.blockers.includes(mesh)) return;
    const g = mesh.geometry as BufferGeometry;
    if (!g.boundsTree) g.computeBoundsTree();
    mesh.updateWorldMatrix(true, false);
    this.blockers.push(mesh);
  }

  removeLosBlocker(mesh: Mesh): void {
    const i = this.blockers.indexOf(mesh);
    if (i >= 0) this.blockers.splice(i, 1);
  }

  get losBlockers(): readonly Mesh[] {
    return this.blockers;
  }

  raycastLOS(from: Vector3, to: Vector3): boolean {
    return this.raycastBlockers(from, to) === null;
  }

  raycastBlockers(from: Vector3, to: Vector3): { point: Vector3; distance: number; object: Object3D } | null {
    this.dir.subVectors(to, from);
    const dist = this.dir.length();
    if (dist < 1e-4) return null;
    this.dir.divideScalar(dist);
    this.raycaster.set(from, this.dir);
    this.raycaster.near = 0;
    this.raycaster.far = dist - 1e-3;
    let best: { point: Vector3; distance: number; object: Object3D } | null = null;
    for (const m of this.blockers) {
      if (!m.visible) continue;
      const hits = this.raycaster.intersectObject(m, false);
      const h = hits[0];
      if (h && (!best || h.distance < best.distance)) {
        best = { point: h.point, distance: h.distance, object: h.object };
        this.raycaster.far = h.distance;
      }
    }
    return best;
  }

  reset(): void {
    this.player = null;
    this.enemies.clear();
    this.hostage = null;
  }
}
