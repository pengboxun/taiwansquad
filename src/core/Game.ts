import { PerspectiveCamera, Scene, Timer } from 'three';
import { Renderer } from './Renderer';
import { Physics } from './Physics';
import { Input } from './Input';
import { EventBus } from './Events';
import { Assets } from './Assets';
import { Atmosphere } from './Atmosphere';
import { GameWorld } from './World';
import { SYSTEM_ORDER, type GameEvents, type GameState, type QualityLevel, type System, type SystemKey } from '../types';

export const FIXED_DT = 1 / 60;
const MAX_SUBSTEPS = 5;

/** Allowed transitions. Anything else is rejected with a console warning. */
const TRANSITIONS: Record<GameState, GameState[]> = {
  menu: ['briefing', 'playing'],
  briefing: ['playing', 'menu'],
  playing: ['paused', 'won', 'lost', 'menu', 'briefing'],
  paused: ['playing', 'menu', 'briefing'],
  won: ['menu', 'briefing', 'playing'],
  lost: ['menu', 'briefing', 'playing'],
};

/**
 * The game root. One instance, created in main.ts, also exposed as
 * `window.game` for console debugging.
 *
 *  game.scene / game.camera     three.js scene + the single FPS camera (player owns its transform)
 *  game.renderer                Renderer (post chain, quality presets)
 *  game.physics                 Rapier wrapper (fixed 60 Hz step)
 *  game.input                   keyboard/mouse/pointer lock
 *  game.events                  typed event bus (see GameEvents in types.ts)
 *  game.assets                  GLTF/KTX2/texture loader
 *  game.atmosphere              sky, fog, moon, hemi, skyline, Taipei 101
 *  game.world                   shared registry: player, enemies, hostage, level, raycastLOS
 *  game.state / setState()      'menu' | 'briefing' | 'playing' | 'paused' | 'won' | 'lost'
 *  game.time                    seconds of 'playing' time since the last restart
 */
export class Game {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(72, 1, 0.05, 3000);
  readonly events = new EventBus<GameEvents>();
  readonly physics = new Physics();
  readonly world = new GameWorld();
  readonly timer = new Timer();
  renderer!: Renderer;
  input!: Input;
  assets!: Assets;
  atmosphere!: Atmosphere;
  readonly canvas: HTMLCanvasElement;

  state: GameState = 'menu';
  /** Seconds spent in 'playing' since last restart. */
  time = 0;
  /** Fixed-step interpolation factor (0..1) for smoothing visuals between physics steps. */
  alpha = 0;

  private systems: { key: SystemKey; sys: System }[] = [];
  private accumulator = 0;
  private running = false;
  private initialized = false;
  private raf = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.scene.name = 'Lane101';
    this.camera.name = 'playerCamera';
    this.camera.rotation.order = 'YXZ'; // yaw then pitch — FPS convention
    this.scene.add(this.camera); // so camera-attached objects (viewmodel, flashlight) render
  }

  /** Core init: renderer, input, assets, physics (async wasm), atmosphere. */
  async init(quality?: QualityLevel): Promise<void> {
    this.renderer = new Renderer(this.canvas, this.scene, this.camera, quality);
    this.input = new Input(this.canvas, this.events);
    this.assets = new Assets(this.renderer.renderer, this.events);
    this.atmosphere = new Atmosphere(this.scene);
    this.atmosphere.setShadowMapSize(this.renderer.preset.shadowMapSize);
    await Promise.all([this.physics.init(), this.atmosphere.initEnvironment(this.renderer.renderer, this.assets)]);

    window.addEventListener('resize', () => this.renderer.resize());
    this.events.on('pointerLockChanged', ({ locked }) => {
      if (!locked && this.state === 'playing') this.setState('paused');
    });
    this.timer.connect(document);
  }

  /** Register a system. Order of calls is irrelevant: systems run in SYSTEM_ORDER. */
  addSystem(key: SystemKey, sys: System): this {
    if (this.systems.some((s) => s.key === key)) throw new Error(`System "${key}" already registered`);
    this.systems.push({ key, sys });
    this.systems.sort((a, b) => SYSTEM_ORDER.indexOf(a.key) - SYSTEM_ORDER.indexOf(b.key));
    return this;
  }

  getSystem<T extends System = System>(key: SystemKey): T | undefined {
    return this.systems.find((s) => s.key === key)?.sys as T | undefined;
  }

  /** Awaits every system's init() in order, then starts the loop in 'menu'. */
  async start(): Promise<void> {
    if (!this.initialized) {
      for (const { key, sys } of this.systems) {
        try {
          await sys.init(this);
        } catch (err) {
          console.error(`[game] system "${key}" failed to init`, err);
          throw err;
        }
      }
      this.initialized = true;
    }
    // Compile shaders up front to avoid first-frame hitches.
    this.renderer.renderer.compile(this.scene, this.camera);
    this.running = true;
    this.timer.reset();
    this.loop(performance.now());
  }

  setState(next: GameState): boolean {
    const from = this.state;
    if (next === from) return true;
    if (!TRANSITIONS[from].includes(next)) {
      console.warn(`[game] illegal state transition ${from} → ${next}`);
      return false;
    }
    this.state = next;
    if (next !== 'playing' && this.input.locked && next !== 'paused') this.input.exitPointerLock();
    this.events.emit('stateChanged', { from, to: next });
    return true;
  }

  /** Convenience: reset play time and ask all systems to reset. Does not change state. */
  restart(opts: GameEvents['restartRequested'] = {}): void {
    this.time = 0;
    this.accumulator = 0;
    this.events.emit('restartRequested', opts);
  }

  setQuality(q: QualityLevel): void {
    this.renderer.setQuality(q);
    this.atmosphere.setShadowMapSize(this.renderer.preset.shadowMapSize);
    this.events.emit('qualityChanged', { quality: q });
  }

  private loop = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);
    this.timer.update(now);
    const rawDt = this.timer.getDelta();
    const dt = Math.min(rawDt, 0.1);

    if (this.state === 'playing') {
      this.time += dt;
      this.accumulator += dt;
      let steps = 0;
      while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
        for (const { sys } of this.systems) sys.fixedUpdate?.(FIXED_DT);
        this.physics.step();
        this.accumulator -= FIXED_DT;
        steps++;
      }
      if (steps === MAX_SUBSTEPS) this.accumulator = 0; // spiral-of-death guard
      this.alpha = this.accumulator / FIXED_DT;
    }

    for (const { sys } of this.systems) sys.update(dt);
    this.atmosphere.update(dt, this.camera);
    this.renderer.render(rawDt);
    this.input.endFrame();
  };

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  dispose(): void {
    this.stop();
    for (const { sys } of [...this.systems].reverse()) sys.dispose?.();
    this.systems = [];
    this.input.dispose();
    this.atmosphere.dispose();
    this.assets.dispose();
    this.physics.dispose();
    this.renderer.dispose();
    this.events.clear();
  }
}
