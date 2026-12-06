/**
 * Entry point (owner: Engine). Wires core + all systems.
 * Other agents: you should not need to edit this file — replace the
 * contents of your System class instead. If you add a NEW system, ask
 * Engine to add a SystemKey (types.ts) and register it here.
 */
import '@fontsource/noto-sans-tc/400.css';
import '@fontsource/noto-sans-tc/700.css';
import { Game } from './core/Game';
import { LevelSystem } from './level';
import { PlayerSystem } from './player/PlayerSystem';
import { AISystem } from './ai/AISystem';
import { HostageSystem } from './hostage/HostageSystem';
import { MissionSystem } from './mission/MissionSystem';
import { UISystem } from './ui/UISystem';
import { AudioSystem } from './audio/AudioSystem';

async function boot() {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const game = new Game(canvas);
  (window as unknown as { game: Game }).game = game; // console debugging

  const loading = document.getElementById('loading');
  game.events.on('loadingProgress', ({ loaded, total }) => {
    if (loading) loading.textContent = `Loading ${Math.round((loaded / Math.max(1, total)) * 100)}%`;
  });

  await game.init();

  game
    .addSystem('level', new LevelSystem())
    .addSystem('player', new PlayerSystem())
    .addSystem('ai', new AISystem())
    .addSystem('hostage', new HostageSystem())
    .addSystem('mission', new MissionSystem())
    .addSystem('ui', new UISystem())
    .addSystem('audio', new AudioSystem());

  await game.start();
}

boot().catch((err) => {
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = `Failed to start: ${err instanceof Error ? err.message : String(err)}`;
});
