/**
 * Persisted user settings (localStorage, every access wrapped in try/catch so
 * private-mode / disabled storage never breaks the game).
 *
 *   ts.sensitivity  mouse radians/pixel (also read by core Input on boot)
 *   ts.volume       master volume 0..1 (AudioSystem subscribes)
 *   ts.showFps      '1' | '0'
 *   ts.entry        last chosen entry A–D
 *   ts.quality      owned by core Renderer.setQuality — we only read it
 */
import type { EntryId, QualityLevel } from '../types';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* storage unavailable: keep in memory only */
  }
}

export const SENS_MIN = 0.0005;
export const SENS_MAX = 0.006;
export const SENS_DEFAULT = 0.0022;

type Listener = () => void;

class SettingsStore {
  volume: number;
  showFps: boolean;
  entry: EntryId;
  private listeners = new Set<Listener>();

  constructor() {
    const v = Number(read('ts.volume'));
    this.volume = read('ts.volume') !== null && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.8;
    this.showFps = read('ts.showFps') === '1';
    const e = read('ts.entry');
    this.entry = e === 'A' || e === 'B' || e === 'C' || e === 'D' ? e : 'B';
  }

  get quality(): QualityLevel {
    const q = read('ts.quality');
    return q === 'low' || q === 'high' || q === 'medium' ? q : 'medium';
  }

  setVolume(v: number) {
    this.volume = Math.min(1, Math.max(0, v));
    write('ts.volume', String(this.volume));
    this.notify();
  }
  setShowFps(b: boolean) {
    this.showFps = b;
    write('ts.showFps', b ? '1' : '0');
    this.notify();
  }
  setEntry(e: EntryId) {
    this.entry = e;
    write('ts.entry', e);
  }
  saveSensitivity(s: number) {
    write('ts.sensitivity', String(s));
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private notify() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch (err) {
        console.error('[settings] listener threw', err);
      }
    }
  }
}

/** Singleton shared by UI and audio. */
export const settings = new SettingsStore();
