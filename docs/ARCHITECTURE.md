# Architecture — Taiwan Squad: Lane 101

Single source of truth for contracts: **`src/types.ts`**. This doc explains it.

## Ownership

| Area | Owner | Files |
|---|---|---|
| Engine, rendering, atmosphere, contracts, build | Engine | `src/core/*`, `src/types.ts`, `src/main.ts`, `src/n8ao.d.ts`, `vite.config.ts`, `tsconfig.json`, `package.json`, `.github/`, `docs/ARCHITECTURE.md` |
| Level (lane geometry, colliders, doors, lights, spawns, routes) | Level agent | `src/level/**`, `public/assets/level/**` |
| Player, enemies/AI, hostage, mission flow | Gameplay agent | `src/player/**`, `src/ai/**`, `src/hostage/**`, `src/mission/**`, `public/assets/{weapons,characters}/**` |
| Menus, HUD, briefing, settings, audio | UI/Audio agent | `src/ui/**` (incl. `ui.css`), `src/audio/**`, `index.html` overlay markup (`#ui-root`), `public/assets/{ui,audio}/**` |

Shared: `README.md` (controls), `CREDITS.md` (append your rows). Need a contract change? Add **optional**
fields only, or ask Engine. Don't import another agent's internals — talk through `game.events` and `game.world`.

## Runtime overview

```
main.ts ─ new Game(canvas) ─ await game.init()          // renderer, input, assets, Rapier (async), atmosphere + HDRI
        ─ game.addSystem('level'|'player'|'ai'|'hostage'|'mission'|'ui'|'audio', new XSystem())
        ─ await game.start()                            // awaits each system.init(game) IN ORDER, then loop
```

Frame loop (`Game.loop`):
1. `dt = min(realDt, 0.1)`
2. if `state === 'playing'`: accumulate; per 1/60 s step → every `system.fixedUpdate?(1/60)` → `physics.step()` (max 5 steps/frame)
3. every system `update(dt)` (ALL states) in order **level → player → ai → hostage → mission → ui → audio**
4. `atmosphere.update` → `renderer.render` → `input.endFrame()` (clears edge keys + mouse deltas)

## System contract

```ts
interface System {
  init(game: Game): void | Promise<void>; // awaited sequentially in SYSTEM_ORDER
  update(dt: number): void;               // every frame, every state
  fixedUpdate?(dt: number): void;         // 60 Hz, only while 'playing', before physics.step()
  dispose?(): void;
}
```

## State machine

`menu → briefing → playing ⇄ paused → won | lost → menu | briefing | playing`
- Change only through `game.setState(next)` (illegal transitions are rejected + warned). Emits `stateChanged {from,to}`.
- Losing pointer lock while `playing` ⇒ core switches to `paused` automatically.
- Leaving play for `won/lost/menu/briefing` releases pointer lock.
- `game.restart(opts?)` resets `game.time` and emits `restartRequested` — every system resets its own state (level: close doors; AI: respawn; player: respawn at spawn; mission: reset timer). It does not change state; UI then calls `setState('playing')`.

## Events (`game.events`, typed, synchronous)

```ts
const off = game.events.on('noise', ({ pos, radius, source, kind }) => {...}); off();
game.events.emit('doorOpened', { id: 'B', method: 'lockpick' });
```

| Event | Payload | Emitted by → typical listeners |
|---|---|---|
| `noise` | `{pos, radius, source, kind?}` | player/level/gear → AI, audio |
| `shot` | `{from, dir, shooter, weapon?, suppressed?}` | player/AI → audio, UI (muzzle), AI (hearing via noise) |
| `hit` | `{target: HitTarget, damage, point, normal?, shooter?}` | weapon code → AI/hostage/player damage, UI hitmarker, audio |
| `enemyStateChanged` | `{id, state, prev?}` | AI → UI, audio |
| `alarmRaised` | `{by}` | AI → mission (start execution timer), audio |
| `executionTimer` | `{secondsLeft}` | mission → UI, audio |
| `hostageFreed` / `hostageKilled` | `{}` | hostage → mission, UI, audio |
| `playerDamaged` | `{hp, amount?, from?}` | player → UI, audio |
| `playerKilled` | `{}` | player → mission |
| `missionWon` / `missionLost` | `{}` / `{reason}` | mission → UI, audio |
| `gearUsed` | `{type: GearType, pos?}` | player → AI (flashbang), audio, UI |
| `doorOpened` | `{id, method}` | level door → AI, audio, mission |
| `objective` | `{text, id?, done?}` | mission → UI |
| `stateChanged` | `{from, to}` | core → everyone |
| `pointerLockChanged` | `{locked}` | core → UI |
| `loadingProgress` | `{loaded, total, url?}` | assets → UI |
| `qualityChanged` | `{quality}` | core → anyone caching quality |
| `restartRequested` | `{entry?, spawn?}` | UI (via `game.restart`) → all |
| `toast` | `{text, seconds?}` | anyone → UI |
| `interactPrompt` | `{text \| null}` | player → UI |
| `entrySelected` | `{entry}` | UI briefing → player (spawn), mission |

Rules: payload `Vector3`s are fresh copies (listeners may keep them). Use `'player'`, enemy ids (`'e1'`…), `'hostage'`, door ids as `source`/`shooter`/`by`.

## LevelData (Level agent → everyone)

Produced in `LevelSystem.init`; read via `getLevelData()` (from `src/level`) or `game.world.level`.

```ts
interface LevelData {
  root: Object3D;
  playerSpawns: { name: string; pos: Vector3; yaw: number }[];   // the lane (+ one per entry)
  entries: { id: 'A'|'B'|'C'|'D'; label: string; pos: Vector3; spawn: string; doorId?: string }[];
  doors: Door[];            // { id, mesh, locked, breachable, isOpen, pos, open(method): boolean }
  patrolRoutes: Record<string, Vector3[]>;
  enemySpawns: { id: string; pos: Vector3; yaw?: number; route?: string; role: 'patrol'|'guard'|'lookout'|'sleeper'|'executioner' }[];
  hostagePos: Vector3;
  extractionZone: Box3;
  navMeshSource: Mesh[];    // walkable geometry
  losBlockers: Mesh[];      // opaque sight blockers (doors included — they rotate away when open)
  lights: Light[];
}
```
Entries: **A** store back room · **B** lockable iron gate (lockpick/key) · **C** breachable kitchen door · **D** rooftop plank.
`Door.open(method)` returns false if not allowed; on success the level animates the door, removes/disables its collider, emits `doorOpened` and a `noise` (`open` ≈ 4 m, `lockpick` ≈ 2 m, `kick` ≈ 15 m, `breach` ≈ 30 m).

## World registry (`game.world`)

```ts
interface World {
  player: PlayerHandle | null;            // set by player.init
  enemies: Map<string, EnemyHandle>;      // filled by ai.init
  hostage: HostageHandle | null;          // set by hostage.init
  level: LevelData | null;                // set by level.init
  raycastLOS(from, to): boolean;          // TRUE = clear line of sight (BVH over losBlockers)
  raycastBlockers(from, to): {point, distance, object} | null;
  setLosBlockers(meshes), addLosBlocker(mesh), removeLosBlocker(mesh);
}
PlayerHandle  { pos (feet), hp, maxHp, crouched, alive, getEyePos(out?), getLookDir?(out?), noiseLevel?, visibility? }
EnemyHandle   { id, role, state, pos (feet), hp, alive, object, getHeadPos(out?) }
HostageHandle { pos, state: 'captive'|'freed'|'following'|'extracted'|'dead', object }
```
`raycastLOS` checks ONLY `losBlockers` (static world + doors), not characters. For bullets use `game.physics.raycast` (hits every collider; colliders carry a `ColliderTag` → map to `HitTarget`).

## Core services

- **Physics** (`game.physics`, Rapier compat, 1 unit = 1 m, gravity −9.81):
  `addTrimesh(mesh, tag?)`, `addBox(mesh, tag?)`, `addBoxAt(center, halfExtents, quat?, tag?)`, `addSensorBox(...)`,
  `removeCollider(c)`, `raycast(origin, dir, maxDist, {exclude?, filter?}) → {point, normal, distance, collider, tag}`,
  `createCharacter(feet, {radius, height, stepHeight, maxSlopeDeg, snapToGround, tag}) → PhysicsCharacter`
  (`move(delta)`, `teleport(feet)`, `setHeight(h)`, `grounded`, `position` = feet), raw access `physics.R` / `physics.world`.
- **Input** (`game.input`): `down(action)`, `justPressed(action)`, `justReleased(action)`, `isDown(code)`, `pressed(code)`,
  `moveAxes()`, `mouseDX/mouseDY` (px this frame), `wheel`, `sensitivity`, `locked`, `requestPointerLock()` (user gesture only),
  `exitPointerLock()`. Bindings in `DEFAULT_BINDINGS` (Input.ts). Edges/deltas are per rendered frame → read them in `update()`.
- **Assets** (`game.assets`): `gltf(url)`, `texture(url, srgb=true)`, `exr(url)`, `onProgress(fn)`. Meshopt + KTX2 ready.
  URLs are relative, no leading slash: `'assets/models/x.glb'` → `public/assets/models/x.glb`.
- **Renderer** (`game.renderer`): presets `low|medium|high` (`game.setQuality(q)`), `fps`, `scale` (dynamic res),
  `bloom`, `ao`, `vignette` effects exposed for tweaks (e.g. damage vignette), `addPass(pass)`.
- **Atmosphere** (`game.atmosphere`): `moon` (DirectionalLight, shadows follow camera), `hemi`, `fog` (FogExp2),
  `sky`, `taipei101`, `setLandmark(yaw, distance)`, `setShadowRadius(r)`.

## Look-dev rules (keep it realistic, not "Roblox")

- Physically-based materials (`MeshStandardMaterial`/`MeshPhysicalMaterial`), real-world scale, roughness variation, wet asphalt roughness ≈ 0.3–0.5.
- Bloom threshold is HDR 1.0: neon/emissive signs use `emissiveIntensity` 3–8. Normal surfaces won't bloom.
- Lights in physical units-ish: street lamp `PointLight(…, 20–40, 15–20, 2)`, warm sodium `#ffb46b`, neon colours saturated.
- Shadow casters: moon + at most ~3 local lights with `castShadow` (512–1024 maps). Everything static: `castShadow = receiveShadow = true`.
- Don't add anything to `scene.fog`/`scene.environment`/`scene.background` — Atmosphere owns them.
- `camera` is a child of `scene`: attach viewmodels/flashlight to `game.camera`.

## Enemy figure (glTF operator)

Every enemy uses `public/assets/characters/operator.glb` (credits: `CREDITS.md`), loaded once by `AISystem.init`
(`loadOperatorTemplate` in `src/ai/Operator.ts`) and cloned per enemy with `SkeletonUtils.clone`
(geometry/materials shared; 3 body tint variants, goggles toggled per enemy). If the file is missing or broken the
loader returns `null` and `Enemy` falls back to the primitive `Humanoid` figure, so the game never breaks.

- Asset: 65-bone Mixamo-named skeleton, faces −Z, feet at y = 0, 1.80 m, 3 skinned meshes (`op_body`, `op_head`,
  `op_goggles`) + rigid `Rifle` node (child `muzzle`) ≈ 11.5k tris, 4 draw calls, Meshopt + WebP, ≈ 1.8 MB.
- Clips: `Idle` (rifle low-ready) `Walk` `Run` `CrouchIdle` `CrouchWalk` `IdleUnarmed` `CrouchUnarmed` `Sleep` `Death`
  and additive `Hit`/`HitHead`. All clip times are driven manually: the locomotion clips share one gait phase advanced
  by the measured ground speed, clip weights are damped by `EnemyState`, speed and crouch (Σ weights = 1).
- Arms are not animated for the rifle: two-bone IK solves both arms to the rifle grips every frame; the rifle is placed
  low-ready (chest-relative), shouldered (root-relative, pitched at the aim target) or on the floor/dropped.
- Hit volumes (`{kind:'enemy', id, part}`) are re-fitted to the head / chest / arm bones every animated frame.
  `getHeadPos` returns the head bone centre; `muzzleWorld` the `muzzle` node.
- LOD: enemies farther than 40 m **and** outside the view frustum skip mixer + IK; farther than 28 m they stop
  casting shadows; dead bodies freeze once the death clip ends.
