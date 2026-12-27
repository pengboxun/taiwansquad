# Credits & Licenses

Every third-party asset added to this repo MUST be listed here (name, author, source URL, license).
Prefer CC0. CC-BY is OK with attribution below. No "editorial only" or unknown-license assets.

## Code (npm dependencies)
| Package | License |
|---|---|
| three | MIT |
| postprocessing (pmndrs) | Zlib |
| n8ao (N8python) | CC0-1.0 |
| @dimforge/rapier3d-compat | Apache-2.0 |
| three-mesh-bvh | MIT |
| @pmndrs/assets | CC0-1.0 |
| @fontsource/noto-sans-tc (Noto Sans TC, Google) | SIL OFL 1.1 |

## Environment / textures
| Asset | Source | License |
|---|---|---|
| `night` HDRI (Poly Haven "Dikhololo Night" by Greg Zaal, 512px EXR, via `@pmndrs/assets/hdri/night.exr`) — used only as low-intensity image-based lighting; the visible sky is procedural | https://polyhaven.com/a/dikhololo_night · https://github.com/pmndrs/assets | CC0 |
| Procedural night sky, skyline and Taipei 101 silhouette (src/core/Atmosphere.ts) | original | project license |
| All level textures (asphalt, concrete, tile, terrazzo, façade tiles, wood, signs, grilles) — generated at runtime on canvas (src/level/materials.ts) | original | project license |

## Models
The lane, props, the hostage (src/ai/Humanoid.ts) and the player's weapons (src/player/WeaponModels.ts) are
built procedurally from three.js primitives. `src/ai/Humanoid.ts` is also the fallback enemy figure used when
the operator model fails to load.

| Asset | Source | License |
|---|---|---|
| **Operator character** (in-game name; original listing title "FSB Operator") — `public/assets/characters/operator.glb`, used for all enemies | "FSB Operator" by SpatialNeglect, https://www.fab.com/listings/d68905bd-fc86-4fe9-9c5e-f3cb34334eb6 | Creative Commons Attribution 4.0 (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/ |
| Clothing / equipment parts inside the operator model | Sketchfab users ErhanMatur, Bzovius, SrGeneroso, shedmon, Albin and Mayess (edited and retextured by the listing's seller) | as supplied in the listing above (CC BY 4.0) |
| Base carbine ("AKS-74u") inside the operator model | N-GONE (Sketchfab) | as supplied in the listing above (CC BY 4.0) |
| **Soldier character** (`public/assets/characters/soldier.glb`) — used for playable Breacher & Overwatch operator 3D previews in the Briefing Loadout screen | Three.js examples (`mrdoob/three.js`, `examples/models/gltf/Soldier.glb`), Mixamo character & Idle/Walk/Run clips | https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Soldier.glb (Three.js examples / Mixamo) |
| Operator animations: Walk, Run, Crouch idle/walk, Idle (unarmed), Death, Hit reactions, Sitting (retargeted onto the operator skeleton) | **Universal Animation Library** (standard/free) by Quaternius, https://quaternius.com/ · mirror https://github.com/J-Ponzo/gltf-universal-animation-library | CC0 1.0 |

**Indication of changes (CC BY 4.0 §3(a)(1)(B)):** the operator model was converted from the original Blender
file to glTF, its meshes were decimated and merged (skinned parts merged by material, extra magazines and
loose pouches removed or merged), its textures were resized, packed into atlases and compressed (WebP),
the agency insignia patches were removed, the model was rescaled to 1.8 m and re-oriented, and new
animations (the CC0 clips above, plus the model's own rifle-ready idle) were applied; the rifle is carried
and aimed procedurally in game. The in-game enemies are a fictional, unaffiliated criminal crew.

## Audio
No third-party audio files in M1. All sound effects, ambience and voice barks are synthesised at runtime
with the Web Audio API (src/audio/*).

## Fonts
| Font | Source | License |
|---|---|---|
| Noto Sans TC | https://fonts.google.com/noto/specimen/Noto+Sans+TC | SIL OFL 1.1 |
