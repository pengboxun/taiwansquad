/**
 * Navigation graph + A* (owner: Gameplay agent).
 *
 * Source priority:
 *  1. `getNavGraph()` exported by src/level (or a `getNavGraph` method on the level system),
 *     imported defensively — it may not exist yet.
 *  2. Fallback graph built from LevelData: patrol route points (consecutive points linked),
 *     enemy spawns, doors, entries, hostage position; extra edges where LOS is clear and the
 *     height difference is small.
 *  3. Nothing: `findPath` returns a straight line to the target.
 */
import { Vector3 } from 'three';
import * as LevelModule from '../level';
import type { Game } from '../core/Game';

export interface NavGraphData {
  nodes: Vector3[];
  edges: [number, number][];
  /** Optional: edge index → Door.id sitting on that edge. */
  doorAt?: Record<number, string>;
}

type NavSource = 'level' | 'fallback' | 'none';

const UP_KNEE = 0.45;
const UP_CHEST = 1.3;
const _a = new Vector3();
const _b = new Vector3();

/** Try every known way of reaching the level agent's nav graph. Never throws. */
function fetchLevelNavGraph(game: Game): NavGraphData | null {
  try {
    const mod = LevelModule as unknown as Record<string, unknown>;
    let fn = mod['getNavGraph'] as (() => NavGraphData) | undefined;
    if (typeof fn !== 'function') {
      const sys = game.getSystem('level') as unknown as Record<string, unknown> | undefined;
      const m = sys?.['getNavGraph'];
      if (typeof m === 'function') fn = (m as () => NavGraphData).bind(sys);
    }
    if (typeof fn !== 'function') return null;
    const g = fn();
    if (!g || !Array.isArray(g.nodes) || g.nodes.length === 0) return null;
    return g;
  } catch {
    return null;
  }
}

export class Nav {
  nodes: Vector3[] = [];
  adj: { to: number; cost: number; door?: string }[][] = [];
  source: NavSource = 'none';

  constructor(private game: Game) {}

  /** (Re)build from the level. Call after level init and on restart (doors may have changed). */
  build(): this {
    const g = fetchLevelNavGraph(this.game);
    if (g) {
      this.setGraph(g.nodes.map((n) => n.clone()), g.edges, g.doorAt);
      this.source = 'level';
      return this;
    }
    const fb = this.buildFallback();
    if (fb.nodes.length > 1) {
      this.setGraph(fb.nodes, fb.edges);
      this.source = 'fallback';
    } else {
      this.setGraph([], []);
      this.source = 'none';
    }
    return this;
  }

  private setGraph(nodes: Vector3[], edges: [number, number][], doorAt?: Record<number, string>) {
    this.nodes = nodes;
    this.adj = nodes.map(() => []);
    const seen = new Set<string>();
    edges.forEach(([a, b], ei) => {
      if (a === b || !nodes[a] || !nodes[b]) return;
      const k = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(k)) return;
      seen.add(k);
      const c = nodes[a].distanceTo(nodes[b]);
      const door = doorAt?.[ei];
      this.adj[a].push({ to: b, cost: c, door });
      this.adj[b].push({ to: a, cost: c, door });
    });
  }

  /** Extra cost for crossing a door edge; Infinity when it is closed and locked. */
  private doorCost(id: string | undefined): number {
    if (!id) return 0;
    const d = this.game.world.level?.doors.find((x) => x.id === id);
    if (!d || d.isOpen) return 0;
    return d.locked ? Infinity : 1.5;
  }

  private buildFallback(): NavGraphData {
    const level = this.game.world.level;
    const nodes: Vector3[] = [];
    const edges: [number, number][] = [];
    if (!level) return { nodes, edges };
    const add = (p: Vector3): number => {
      for (let i = 0; i < nodes.length; i++) if (nodes[i].distanceToSquared(p) < 0.25) return i;
      nodes.push(p.clone());
      return nodes.length - 1;
    };
    for (const route of Object.values(level.patrolRoutes)) {
      let prev = -1;
      for (const p of route) {
        const i = add(p);
        if (prev >= 0) edges.push([prev, i]);
        prev = i;
      }
    }
    for (const s of level.enemySpawns) add(s.pos);
    for (const d of level.doors) add(new Vector3(d.pos.x, groundYNear(level.enemySpawns.map((s) => s.pos), d.pos), d.pos.z));
    for (const e of level.entries) add(e.pos);
    add(level.hostagePos);
    for (const s of level.playerSpawns) add(s.pos);
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        if (Math.abs(a.y - b.y) > 0.6 || a.distanceTo(b) > 16) continue;
        if (this.clear(a, b)) edges.push([i, j]);
      }
    }
    return { nodes, edges };
  }

  /** LOS between two feet positions at knee + chest height. */
  clear(a: Vector3, b: Vector3): boolean {
    const w = this.game.world;
    _a.set(a.x, a.y + UP_KNEE, a.z);
    _b.set(b.x, b.y + UP_KNEE, b.z);
    if (!w.raycastLOS(_a, _b)) return false;
    _a.y = a.y + UP_CHEST;
    _b.y = b.y + UP_CHEST;
    return w.raycastLOS(_a, _b);
  }

  /** Nearest node, preferring ones reachable in a straight line. -1 if none. */
  nearest(p: Vector3, requireClear = true, maxDy = 1.6): number {
    if (!this.nodes.length) return -1;
    const order = this.nodes
      .map((n, i) => ({ i, d: n.distanceToSquared(p) + Math.abs(n.y - p.y) * 9 }))
      .filter((o) => Math.abs(this.nodes[o.i].y - p.y) <= maxDy)
      .sort((x, y) => x.d - y.d);
    if (!order.length) return -1;
    if (!requireClear) return order[0].i;
    for (let k = 0; k < Math.min(order.length, 10); k++) {
      if (this.clear(p, this.nodes[order[k].i])) return order[k].i;
    }
    return order[0].i;
  }

  /** A* over node indices. Returns node index list or null. */
  astar(start: number, goal: number): number[] | null {
    if (start < 0 || goal < 0) return null;
    if (start === goal) return [start];
    const n = this.nodes.length;
    const g = new Float64Array(n).fill(Infinity);
    const f = new Float64Array(n).fill(Infinity);
    const came = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const open: number[] = [start];
    g[start] = 0;
    f[start] = this.nodes[start].distanceTo(this.nodes[goal]);
    while (open.length) {
      let bi = 0;
      for (let k = 1; k < open.length; k++) if (f[open[k]] < f[open[bi]]) bi = k;
      const cur = open[bi];
      open[bi] = open[open.length - 1];
      open.pop();
      if (cur === goal) {
        const path = [cur];
        let c = cur;
        while (came[c] >= 0) path.push((c = came[c]));
        return path.reverse();
      }
      closed[cur] = 1;
      for (const { to, cost, door } of this.adj[cur]) {
        if (closed[to]) continue;
        const ng = g[cur] + cost + this.doorCost(door);
        if (ng === Infinity) continue;
        if (ng < g[to]) {
          if (g[to] === Infinity) open.push(to);
          came[to] = cur;
          g[to] = ng;
          f[to] = ng + this.nodes[to].distanceTo(this.nodes[goal]);
        }
      }
    }
    return null;
  }

  /**
   * Waypoints from `from` to `to` (excluding `from`, ending with `to`).
   * Straight line when clear on the same floor or when no graph/path exists.
   */
  findPath(from: Vector3, to: Vector3): Vector3[] {
    if (Math.abs(from.y - to.y) < 0.5 && this.clear(from, to)) return [to.clone()];
    const s = this.nearest(from);
    const e = this.nearest(to);
    const ids = this.astar(s, e);
    if (!ids) return [to.clone()];
    const pts = ids.map((i) => this.nodes[i].clone());
    // Drop a first node that lies behind us when the second one is directly reachable.
    if (pts.length > 1 && Math.abs(pts[1].y - from.y) < 0.4 && this.clear(from, pts[1])) pts.shift();
    // Already partway along the first segment (e.g. on a stair flight past its landing node)?
    // Then the first node is behind us: drop it, otherwise repaths make us oscillate.
    else if (pts.length > 1) {
      const seg = _a.subVectors(pts[1], pts[0]);
      const L2 = seg.lengthSq();
      if (L2 > 1e-4) {
        const t = _b.subVectors(from, pts[0]).dot(seg) / L2;
        if (t > 0.05 && t <= 1.05) {
          const lateral = _b.addScaledVector(seg, -t).length();
          if (lateral < 1.0) pts.shift();
        }
      }
    }
    pts.push(to.clone());
    return pts;
  }

  /** Random node within `radius` of `around` (same floor-ish), or null. */
  randomNodeNear(around: Vector3, radius: number, maxDy = 1.2): Vector3 | null {
    const cands = this.nodes.filter((n) => Math.abs(n.y - around.y) <= maxDy && n.distanceTo(around) <= radius);
    if (!cands.length) return null;
    return cands[Math.floor(Math.random() * cands.length)].clone();
  }
}

/** Pick the floor height closest below `p` from a set of known feet positions (fallback door nodes). */
function groundYNear(known: Vector3[], p: Vector3): number {
  let best = p.y - 1;
  let bestD = Infinity;
  for (const k of known) {
    const dy = p.y - k.y;
    if (dy >= -0.2 && dy < 2.2 && dy < bestD) {
      bestD = dy;
      best = k.y;
    }
  }
  return bestD === Infinity ? Math.max(0, p.y - 1) : best;
}
