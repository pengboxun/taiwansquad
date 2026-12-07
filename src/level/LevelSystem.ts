/**
 * Level system (owner: Level agent) — "Lane 101", a 4-storey 公寓 walk-up with a
 * 頂樓加蓋 roof shack on a lane off 吳興街, Xinyi District, at night.
 * Layout, coordinates and routes: see layout.ts header + docs in nav.ts.
 *
 * Public API (src/level/index.ts):
 *   - LevelSystem (registered as 'level')
 *   - getLevelData(): LevelData
 *   - getNavGraph(): NavGraph   (waypoint graph for the AI — contract in nav.ts)
 *   - getDoor(id): LevelDoor | undefined (adds canOpen(method) for UI prompts)
 */
import { MathUtils, PointLight, SpotLight, Vector3 } from 'three';
import type { Game } from '../core/Game';
import type { LevelData, System } from '../types';
import type { LevelDoor } from './doors';
import { buildLane } from './layout';
import { setMaxAnisotropy } from './materials';
import type { NavGraph } from './nav';

let current: LevelData | null = null;
let currentNav: NavGraph | null = null;
let currentDoors: LevelDoor[] = [];

/** Throws if called before the level system's init() finished. */
export function getLevelData(): LevelData {
  if (!current) throw new Error('getLevelData() called before LevelSystem.init()');
  return current;
}

/**
 * AI waypoint graph. Nodes are feet positions covering every room, doorway,
 * stair/fire-escape landing and the roof; edges are undirected walkable
 * straight lines. `doorAt[edgeIndex]` names the Door on that edge.
 * Throws if called before LevelSystem.init().
 */
export function getNavGraph(): NavGraph {
  if (!currentNav) throw new Error('getNavGraph() called before LevelSystem.init()');
  return currentNav;
}

/** Door by id ('B', 'C', 'A1', '4-bed', …). The returned object also has `canOpen(method)`. */
export function getDoor(id: string): LevelDoor | undefined {
  return currentDoors.find((d) => d.id === id);
}


/**
 * Light pool. Three.js evaluates EVERY visible light for EVERY lit pixel, so the level's ~15 point
 * lights cost far more than they look. Instead, the level's point lights stay in the scene graph as
 * invisible "virtual" lights (the level's flicker code keeps animating them), and a small fixed pool of
 * real lights is handed to whichever virtual lights matter most for the camera. The light count never
 * changes, so there are no shader recompiles.
 */
const POOL_SIZE = 6;
const FADE_SECONDS = 0.25;

class LightPool {
  private virtual: PointLight[] = [];
  private world: Vector3[] = [];
  private pool: PointLight[] = [];
  private slot: (number | null)[] = [];
  private fade: number[] = [];
  private frame = 0;
  private cam = new Vector3();

  constructor(private game: Game, lights: LevelData['lights']) {
    this.virtual = lights.filter((l): l is PointLight => l instanceof PointLight);
    for (const v of this.virtual) {
      v.visible = false;
      v.updateWorldMatrix(true, false);
      this.world.push(v.getWorldPosition(new Vector3()));
    }
    for (let i = 0; i < Math.min(POOL_SIZE, this.virtual.length); i++) {
      const p = new PointLight(0xffffff, 0, 10, 2);
      p.name = 'pooledLight';
      this.game.scene.add(p);
      this.pool.push(p);
      this.slot.push(null);
      this.fade.push(0);
    }
  }

  private score(i: number): number {
    const v = this.virtual[i];
    const d = this.cam.distanceTo(this.world[i]);
    const range = v.distance || 10;
    if (d > range + 25) return 0;
    return (v.intensity * range) / ((d + 4) * (d + 4));
  }

  update(dt: number): void {
    if (!this.pool.length) return;
    this.cam.copy(this.game.camera.position);
    // Re-pick every few frames, with hysteresis so lights don't swap back and forth.
    if (this.frame++ % 6 === 0) {
      const scores = this.virtual.map((_, i) => this.score(i));
      const order = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
      const want = new Set(order.slice(0, this.pool.length));
      const have = new Set(this.slot.filter((x): x is number => x !== null));
      for (let k = 0; k < this.pool.length; k++) {
        const cur = this.slot[k];
        if (cur !== null && (want.has(cur) || scores[cur] * 1.4 >= scores[order[this.pool.length - 1]])) continue;
        const next = order.find((i) => want.has(i) && !have.has(i));
        if (next === undefined) continue;
        if (cur !== null) have.delete(cur);
        this.slot[k] = next;
        have.add(next);
        this.fade[k] = 0;
      }
    }
    for (let k = 0; k < this.pool.length; k++) {
      const i = this.slot[k];
      const p = this.pool[k];
      if (i === null) {
        p.intensity = 0;
        continue;
      }
      const v = this.virtual[i];
      this.fade[k] = Math.min(1, this.fade[k] + dt / FADE_SECONDS);
      p.position.copy(this.world[i]);
      p.color.copy(v.color);
      p.distance = v.distance;
      p.decay = v.decay;
      p.intensity = v.intensity * this.fade[k];
    }
  }
}

export class LevelSystem implements System {
  private game!: Game;
  private tick: ((t: number, dt: number) => void) | null = null;
  private t = 0;
  private offRestart: (() => void) | null = null;
  /** Static local shadow casters (moon is camera-following and stays per-frame). */
  private shadowSpots: SpotLight[] = [];
  private frame = 0;
  private lightPool: LightPool | null = null;
  private offQuality: (() => void) | null = null;

  async init(game: Game): Promise<void> {
    this.game = game;
    // Low quality: 4x anisotropic filtering is plenty and saves texture bandwidth.
    const maxAniso = game.renderer.renderer.capabilities.getMaxAnisotropy();
    setMaxAnisotropy(game.renderer.quality === 'low' ? Math.min(4, maxAniso) : maxAniso);
    const built = await buildLane(game);
    const data = built.data;
    game.scene.add(data.root);
    data.root.updateMatrixWorld(true);

    // Taipei 101 straight down the lane (north), framed between the lane walls
    // above the low building that closes the lane. Seen from the 'lane-south' spawn.
    game.atmosphere.setLandmark(MathUtils.degToRad(-1.2), 760);

    current = data;
    currentNav = built.nav;
    currentDoors = built.doors;
    this.tick = built.tick;
    game.world.level = data;
    game.world.setLosBlockers(data.losBlockers);

    // Perf: the local spot shadows are static lights; only characters/doors move inside them.
    // Refresh them on alternating frames instead of every frame (~1/3 of all draw calls).
    this.shadowSpots = data.lights.filter((l): l is SpotLight => l instanceof SpotLight && l.castShadow);
    for (const l of this.shadowSpots) l.shadow.autoUpdate = false;
    // Low quality: no local spot shadows (each one is a whole extra pass over the scene).
    const applyQuality = () => {
      const on = game.renderer.quality !== 'low';
      for (const l of this.shadowSpots) l.castShadow = on;
    };
    applyQuality();
    this.offQuality = game.events.on('qualityChanged', applyQuality);
    this.lightPool = new LightPool(game, data.lights);

    this.offRestart = game.events.on('restartRequested', () => {
      for (const d of built.doors) d.reset();
    });
  }

  update(dt: number): void {
    this.t += dt;
    this.tick?.(this.t, dt);
    this.lightPool?.update(dt);
    this.frame++;
    this.shadowSpots.forEach((l, i) => {
      if ((this.frame + i) % 2 === 0) l.shadow.needsUpdate = true;
    });
  }

  dispose(): void {
    this.offRestart?.();
    this.offQuality?.();
    current?.root.removeFromParent();
    current = null;
    currentNav = null;
    currentDoors = [];
  }
}
