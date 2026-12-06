import { LoadingManager, SRGBColorSpace, TextureLoader, type Texture, type WebGLRenderer, type DataTexture } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { EventBus } from './Events';

export type ProgressFn = (loaded: number, total: number, url?: string) => void;

/**
 * Central loader. Paths are relative to the site root (public/), e.g.
 * `game.assets.gltf('assets/models/scooter.glb')` → public/assets/models/scooter.glb.
 * Do NOT start paths with '/' (breaks GitHub Pages sub-path; base is './').
 *
 * Supports Meshopt-compressed glTF and KTX2/Basis textures (Basis transcoder
 * is bundled automatically by Vite). Results are cached by URL (glTF: clone `gltf.scene` yourself
 * if you need several instances — use SkeletonUtils.clone for skinned meshes).
 * Progress is reported via `onProgress` callbacks and the `loadingProgress` event.
 */
export class Assets {
  readonly manager: LoadingManager;
  readonly gltfLoader: GLTFLoader;
  readonly ktx2Loader: KTX2Loader;
  readonly textureLoader: TextureLoader;
  readonly exrLoader: EXRLoader;
  private cache = new Map<string, Promise<unknown>>();
  private progressFns = new Set<ProgressFn>();

  constructor(renderer: WebGLRenderer, events: EventBus) {
    this.manager = new LoadingManager();
    this.manager.onProgress = (url, loaded, total) => {
      events.emit('loadingProgress', { loaded, total, url });
      this.progressFns.forEach((f) => f(loaded, total, url));
    };
    this.ktx2Loader = new KTX2Loader(this.manager).detectSupport(renderer) // transcoder bundled by Vite via import.meta.url;
    this.gltfLoader = new GLTFLoader(this.manager).setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(this.ktx2Loader);
    this.textureLoader = new TextureLoader(this.manager);
    this.exrLoader = new EXRLoader(this.manager);
  }

  /** Subscribe to progress; returns unsubscribe. */
  onProgress(fn: ProgressFn): () => void {
    this.progressFns.add(fn);
    return () => this.progressFns.delete(fn);
  }

  gltf(url: string): Promise<GLTF> {
    return this.cached(url, () => this.gltfLoader.loadAsync(url)) as Promise<GLTF>;
  }

  /** Colour textures default to sRGB; pass srgb=false for normal/roughness/data maps. */
  texture(url: string, srgb = true): Promise<Texture> {
    return this.cached(`${url}|${srgb}`, async () => {
      const t = url.endsWith('.ktx2') ? await this.ktx2Loader.loadAsync(url) : await this.textureLoader.loadAsync(url);
      if (srgb) t.colorSpace = SRGBColorSpace;
      return t;
    }) as Promise<Texture>;
  }

  exr(url: string): Promise<DataTexture> {
    return this.cached(url, () => this.exrLoader.loadAsync(url)) as Promise<DataTexture>;
  }

  private cached<T>(key: string, make: () => Promise<T>): Promise<T> {
    let p = this.cache.get(key) as Promise<T> | undefined;
    if (!p) {
      p = make();
      this.cache.set(key, p);
      p.catch(() => this.cache.delete(key));
    }
    return p;
  }

  dispose(): void {
    this.ktx2Loader.dispose();
    this.cache.clear();
  }
}
