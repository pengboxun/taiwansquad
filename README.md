# Taiwan Squad: Lane 101 · 台灣特勤：巷弄 101

A realistic-looking browser 3D first-person tactical hostage-rescue game, set at night in a back lane of
Xinyi District, Taipei, with Taipei 101 on the skyline. Choose one of four entries, clear the
building, and free the hostage before the executioner's countdown runs out.

Built with three.js r187, pmndrs/postprocessing + N8AO, Rapier (WASM) physics and Vite + TypeScript.

## How to play

You are a lone 維安特勤隊 operator. Pick an entry in the briefing, get to the 4th floor, free the
hostage and walk them back to the police van at the mouth of the lane.

- If any hostile raises the **alarm**, the whole crew converges on you (there is no timer), and
  a stray round can still kill the hostage. A one-shot kill with the silenced pistol alerts no one;
  headshots are instant kills.
- Enemies see better in light and when you are standing or sprinting. Crouch in the dark to stay hidden.
  Suppressed shots are quiet. Breach charges and flashbangs are not.
- The after-action report rates you **GHOST** (never seen), **PROFESSIONAL** (seen, no alarm) or **LOUD**.

## Run it locally

Needs Node 20+ (CI uses Node 22).

```bash
npm install
npm run dev       # dev server at http://localhost:5173
npm run build     # type-check (tsc --noEmit) + production build into dist/
npm run preview   # serve the built dist/ at http://localhost:4173
```

## Deploy

`vite.config.ts` uses `base: './'`, so `dist/` works from any sub-path or static host.
Pushing to `main` builds and deploys to GitHub Pages via `.github/workflows/deploy.yml`.
Enable it once under repo Settings → Pages → Source: "GitHub Actions".
Pointer lock needs a real user click. If you embed the game in an `<iframe>`, give it `allow="pointer-lock"`.

## Controls

| Input | Action |
|---|---|
| Mouse | Look. Click Deploy/Resume to capture the mouse. |
| W A S D / arrows | Move |
| Shift | Sprint (loud) |
| C / Left Ctrl | Crouch toggle (quiet, harder to see) |
| Q / E | Lean left / right |
| E | Open door · **hold** to pick a lock (4 s) · free the hostage |
| F | Plant / detonate a breach charge on a breachable door · free the hostage · otherwise throw the selected gear |
| Left mouse | Fire (the weapon tucks when you are pressed against a wall) |
| Right mouse | Aim down sights |
| R | Reload |
| 1 / 2 / wheel | Pistol (suppressed USP) / carbine |
| G | Cycle gear |
| 3 / 4 / 5 | Select flashbang / breach charge / lockpick |
| Esc / P | Pause (Esc releases the mouse) |
| F3 | Show FPS |

The in-game prompt always names its key, e.g. `[E] 開門 Open door` or `[Hold E] 撬鎖 Lockpick`.

## Entries
- **A** — convenience-store back room 便利商店後門
- **B** — lockable iron gate 鐵門 (lockpick: quiet, slow)
- **C** — breachable kitchen door 廚房門 (breach: loud, fast)
- **D** — rooftop plank 屋頂木板 (from the neighbouring roof)

## Docs & credits
- `docs/ARCHITECTURE.md`: systems, contracts, events and ownership
- `CREDITS.md`: every third-party asset and its license. In M1 that's the npm libraries, the Noto Sans TC
  font and one CC0 Poly Haven HDRI. Models, textures and audio are procedural/original.

## Quality
Low / Medium / High presets (Settings, persisted in localStorage `ts.quality`), plus automatic dynamic
resolution when the frame rate drops below 50 fps. Console: `game.setQuality('high')`.

## Status
M1 is a playable greybox. All four entries, the AI, the hostage escort, the execution timer, win/lose
and Retry work end to end (checked with headless Playwright runs against `vite preview`).

Known issues / next steps (M2):
- Characters, hostage and first-person hands are primitive-built mannequins. They need rigged, skinned
  models with real animation.
- The viewmodel and each character are 40–70 separate meshes, so draw calls are about 1.3k per frame
  including shadow passes. Merge or skin them.
- `dist/` ships every Noto Sans TC subset in 4 weights as woff + woff2 (≈22 MB on disk). Browsers
  only download the subsets they use, but trimming weights or subsetting would shrink the deploy.
- The weapon tucks when its muzzle is within ~0.85 m of a wall or door, so you can't fire. In tight
  doorways the tucked pose also covers the crosshair. It needs a smaller pose or a shorter probe.
