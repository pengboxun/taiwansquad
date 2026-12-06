import {
  ACESFilmicToneMapping,
  HalfFloatType,
  NoToneMapping,
  PCFShadowMap,
  SRGBColorSpace,
  WebGLRenderer,
  type PerspectiveCamera,
  type Scene,
} from 'three';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
  type Pass,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { QualityLevel } from '../types';

export interface QualityPreset {
  maxPixelRatio: number;
  shadowMapSize: number;
  ao: false | 'Performance' | 'Low' | 'Medium' | 'High';
  aoHalfRes: boolean;
  bloom: boolean;
  smaa: SMAAPreset;
  /** Lowest dynamic-resolution scale allowed (fraction of maxPixelRatio). */
  minScale: number;
}

export const QUALITY_PRESETS: Record<QualityLevel, QualityPreset> = {
  low: { maxPixelRatio: 1, shadowMapSize: 1024, ao: false, aoHalfRes: true, bloom: true, smaa: SMAAPreset.LOW, minScale: 0.5 },
  medium: { maxPixelRatio: 1.25, shadowMapSize: 2048, ao: 'Low', aoHalfRes: true, bloom: true, smaa: SMAAPreset.MEDIUM, minScale: 0.6 },
  high: { maxPixelRatio: 2, shadowMapSize: 4096, ao: 'Medium', aoHalfRes: false, bloom: true, smaa: SMAAPreset.HIGH, minScale: 0.65 },
};

/**
 * WebGL renderer + postprocessing chain:
 *   RenderPass → N8AO → [Bloom + ACES tone mapping] → [SMAA + Vignette]
 *
 * Tone mapping: the renderer is configured for ACES Filmic, but while the
 * composer is active tone mapping is done by ToneMappingEffect (renderer
 * toneMapping is set to NoToneMapping to avoid doing it twice).
 *
 * Bloom: threshold ≈ 1.0 in linear HDR. Things glow only if they are BRIGHTER
 * than white — use `emissive` + `emissiveIntensity` ≥ 2 for neon signs, lit
 * windows, muzzle flashes. Ordinary lit surfaces will not bloom.
 *
 * Shadows: PCF (soft; three r187 folded PCFSoft into PCF — tune light.shadow.radius). Lights that should cast shadows must set castShadow; keep
 * shadow-casting point/spot lights few (≤ 4) — each costs a full scene pass.
 *
 * Dynamic resolution: if the smoothed fps < 50 the internal resolution is
 * lowered in steps (down to preset.minScale); it recovers when fps > 58.
 */
export class Renderer {
  readonly renderer: WebGLRenderer;
  composer!: EffectComposer;
  quality: QualityLevel;
  preset: QualityPreset;
  /** Current dynamic resolution scale (0..1]. */
  scale = 1;
  dynamicResolution = true;
  /** Smoothed fps (for HUD/debug). */
  fps = 60;
  bloom: BloomEffect | null = null;
  ao: N8AOPostPass | null = null;
  vignette: VignetteEffect | null = null;
  toneMapping: ToneMappingEffect | null = null;

  private scene: Scene;
  private camera: PerspectiveCamera;
  private width = 1;
  private height = 1;
  private lowTime = 0;
  private highTime = 0;

  constructor(canvas: HTMLCanvasElement, scene: Scene, camera: PerspectiveCamera, quality?: QualityLevel) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: false, // SMAA in post; MSAA does not mix with N8AO
      stencil: false,
      depth: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    // r187 removed PCFSoftShadowMap; PCFShadowMap is now soft (uses shadow.radius / blurSamples).
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.info.autoReset = true;

    const saved = localStorage.getItem('ts.quality') as QualityLevel | null;
    this.quality = quality ?? (saved && saved in QUALITY_PRESETS ? saved : 'medium');
    this.preset = QUALITY_PRESETS[this.quality];
    this.resize();
    this.buildPipeline();
  }

  /** Switch preset at runtime (rebuilds the post chain). Persists to localStorage. */
  setQuality(q: QualityLevel): void {
    this.quality = q;
    this.preset = QUALITY_PRESETS[q];
    this.scale = 1;
    localStorage.setItem('ts.quality', q);
    this.applyPixelRatio();
    this.buildPipeline();
  }

  private buildPipeline(): void {
    this.composer?.dispose();
    const p = this.preset;
    const composer = new EffectComposer(this.renderer, { frameBufferType: HalfFloatType });
    composer.addPass(new RenderPass(this.scene, this.camera));

    this.ao = null;
    if (p.ao) {
      const ao = new N8AOPostPass(this.scene, this.camera, this.width, this.height);
      ao.setQualityMode(p.ao);
      ao.configuration.aoRadius = 1.6;
      ao.configuration.distanceFalloff = 0.6;
      ao.configuration.intensity = 2.2;
      ao.configuration.halfRes = p.aoHalfRes;
      ao.configuration.gammaCorrection = false;
      composer.addPass(ao);
      this.ao = ao;
    }

    this.toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    this.bloom = p.bloom
      ? new BloomEffect({ luminanceThreshold: 1.0, luminanceSmoothing: 0.25, mipmapBlur: true, intensity: 1.1, radius: 0.72, levels: 7 })
      : null;
    composer.addPass(new EffectPass(this.camera, ...(this.bloom ? [this.bloom] : []), this.toneMapping));

    this.vignette = new VignetteEffect({ offset: 0.32, darkness: 0.62 });
    composer.addPass(new EffectPass(this.camera, new SMAAEffect({ preset: p.smaa }), this.vignette));

    this.renderer.toneMapping = NoToneMapping;
    this.renderer.shadowMap.needsUpdate = true;
    this.composer = composer;
    this.composer.setSize(this.width, this.height);
  }

  /** Add a custom pass at the end of the chain (e.g. damage/flashbang overlay). */
  addPass(pass: Pass): void {
    this.composer.addPass(pass);
  }

  resize(): void {
    const canvas = this.renderer.domElement;
    const parent = canvas.parentElement;
    this.width = Math.max(1, parent?.clientWidth || window.innerWidth);
    this.height = Math.max(1, parent?.clientHeight || window.innerHeight);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.applyPixelRatio();
  }

  private applyPixelRatio(): void {
    const pr = Math.min(window.devicePixelRatio || 1, this.preset.maxPixelRatio) * this.scale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.width, this.height, false);
    this.composer?.setSize(this.width, this.height, false);
  }

  /** Render one frame. `dt` in seconds (used for fps tracking / dynamic res). */
  render(dt: number): void {
    this.composer.render(dt);
    this.trackFps(dt);
  }

  private trackFps(dt: number): void {
    if (dt <= 0 || dt > 0.2) return; // ignore tab-switch / load hitches
    const inst = 1 / dt;
    this.fps += (inst - this.fps) * Math.min(1, dt * 2);
    if (!this.dynamicResolution) return;
    if (this.fps < 50) {
      this.lowTime += dt;
      this.highTime = 0;
      if (this.lowTime > 1.5 && this.scale > this.preset.minScale) {
        this.scale = Math.max(this.preset.minScale, this.scale - 0.1);
        this.lowTime = 0;
        this.applyPixelRatio();
      }
    } else if (this.fps > 58) {
      this.highTime += dt;
      this.lowTime = 0;
      if (this.highTime > 4 && this.scale < 1) {
        this.scale = Math.min(1, this.scale + 0.1);
        this.highTime = 0;
        this.applyPixelRatio();
      }
    } else {
      this.lowTime = this.highTime = 0;
    }
  }

  dispose(): void {
    this.composer?.dispose();
    this.renderer.dispose();
  }
}
