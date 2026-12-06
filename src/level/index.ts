/**
 * Public entry point of the level module (owner: Level agent).
 *
 *   getLevelData(): LevelData   — see types.ts
 *   getNavGraph(): { nodes: Vector3[]; edges: [number, number][]; names: string[]; doorAt: Record<number, string> }
 *       Waypoint graph for the AI. nodes = feet positions; edges = undirected,
 *       straight-line walkable. Covers every room, doorway, stair landing,
 *       fire-escape landing and the roof. doorAt[edgeIndex] = Door.id on that
 *       edge (open it first). Full contract in ./nav.ts.
 *   navPath(graph, from, to) / nearestNavNode(graph, pos) — small helpers.
 *   getDoor(id) — LevelDoor with canOpen(method) for prompts.
 */
export { LevelSystem, getLevelData, getNavGraph, getDoor } from './LevelSystem';
export { navPath, nearestNavNode, type NavGraph } from './nav';
