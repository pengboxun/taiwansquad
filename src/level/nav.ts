/**
 * AI waypoint graph (owner: Level agent).
 *
 * CONTRACT — `getNavGraph()` (exported from src/level/index.ts):
 *   {
 *     nodes: Vector3[];            // FEET positions (y = floor height: 0,3,6,9,12; stair/fire-escape
 *                                  //   nodes sit on the slope/landing they belong to)
 *     edges: [number, number][];   // undirected, i < j, each pair once. Straight-line walkable
 *                                  //   (capsule r=0.35) when the doors on it are open.
 *     names: string[];             // names[i] = human-readable id of nodes[i] (e.g. 'hall2-w',
 *                                  //   'st3' = 4F stair landing, 'FE4-in', 'hostage-room')
 *     doorAt?: Record<number, string> // edge index → Door.id that sits on that edge
 *   }
 * Every room, doorway, stair landing, fire-escape landing and the roof are
 * covered, so any two rooms are connected. Edges that pass through a door are
 * listed in `doorAt` (closed doors must be opened with door.open('open') first,
 * locked ones ('B', 'C', 'FE4') need lockpick/breach). Use plain Dijkstra/A*
 * with Euclidean edge cost; snap an arbitrary position to the nearest node with
 * the same floor (|dy| < 1.2) and clear LOS.
 */
import { Vector3 } from 'three';

export interface NavGraph {
  nodes: Vector3[];
  edges: [number, number][];
  names: string[];
  doorAt: Record<number, string>;
}

type P = [number, number, number];

export class NavBuilder {
  private pos = new Map<string, Vector3>();
  private order: string[] = [];
  private links: [string, string][] = [];

  node(name: string, p: P): this {
    if (!this.pos.has(name)) {
      this.pos.set(name, new Vector3(p[0], p[1], p[2]));
      this.order.push(name);
    }
    return this;
  }

  link(a: string, b: string): this {
    this.links.push([a, b]);
    return this;
  }

  /** chain('a', [x,y,z], 'b', 'c', [x,y,z], …): names optionally followed by a position (new node). */
  chain(...args: (string | P)[]): this {
    let prev: string | null = null;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (typeof a !== 'string') continue;
      const next = args[i + 1];
      if (next && typeof next !== 'string') this.node(a, next);
      if (prev) this.link(prev, a);
      prev = a;
    }
    return this;
  }

  build(doorEdges: Record<string, [string, string]> = {}): NavGraph {
    const idx = new Map(this.order.map((n, i) => [n, i]));
    const seen = new Set<string>();
    const edges: [number, number][] = [];
    for (const [a, b] of this.links) {
      const i = idx.get(a), j = idx.get(b);
      if (i === undefined || j === undefined) {
        console.warn(`[level/nav] edge ${a}–${b} references an undefined node`);
        continue;
      }
      if (i === j) continue;
      const lo = Math.min(i, j), hi = Math.max(i, j);
      const key = `${lo}:${hi}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([lo, hi]);
    }
    const doorAt: Record<number, string> = {};
    for (const [door, [a, b]] of Object.entries(doorEdges)) {
      const i = idx.get(a), j = idx.get(b);
      if (i === undefined || j === undefined) continue;
      const lo = Math.min(i, j), hi = Math.max(i, j);
      const e = edges.findIndex(([x, y]) => x === lo && y === hi);
      if (e >= 0) doorAt[e] = door;
      else console.warn(`[level/nav] door ${door} edge ${a}–${b} not found`);
    }
    return { nodes: this.order.map((n) => this.pos.get(n)!), edges, names: [...this.order], doorAt };
  }
}

/** Dijkstra helper (handy for tests / AI): returns node indices from a to b, or [] if unreachable. */
export function navPath(g: NavGraph, from: number, to: number): number[] {
  const n = g.nodes.length;
  const adj: [number, number][][] = Array.from({ length: n }, () => []);
  for (const [a, b] of g.edges) {
    const d = g.nodes[a].distanceTo(g.nodes[b]);
    adj[a].push([b, d]);
    adj[b].push([a, d]);
  }
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  dist[from] = 0;
  for (;;) {
    let u = -1, best = Infinity;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < best) (best = dist[i]), (u = i);
    if (u < 0 || u === to) break;
    done[u] = 1;
    for (const [v, w] of adj[u]) if (dist[u] + w < dist[v]) (dist[v] = dist[u] + w), (prev[v] = u);
  }
  if (!isFinite(dist[to])) return [];
  const path: number[] = [];
  for (let u = to; u >= 0; u = prev[u]) path.unshift(u);
  return path;
}

/** Nearest node index to `p` on roughly the same floor (|dy| < 1.6). */
export function nearestNavNode(g: NavGraph, p: Vector3): number {
  let best = -1, bd = Infinity;
  g.nodes.forEach((n, i) => {
    const dy = Math.abs(n.y - p.y);
    const d = n.distanceToSquared(p) + (dy > 1.6 ? 1e4 : 0);
    if (d < bd) (bd = d), (best = i);
  });
  return best;
}
