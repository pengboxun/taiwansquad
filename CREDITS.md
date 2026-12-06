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
No third-party models in M1. The lane, props, characters (src/ai/Humanoid.ts), hostage and weapons
(src/player/WeaponModels.ts) are built procedurally from three.js primitives.

## Audio
No third-party audio files in M1. All sound effects, ambience and voice barks are synthesised at runtime
with the Web Audio API (src/audio/*).

## Fonts
| Font | Source | License |
|---|---|---|
| Noto Sans TC | https://fonts.google.com/noto/specimen/Noto+Sans+TC | SIL OFL 1.1 |
