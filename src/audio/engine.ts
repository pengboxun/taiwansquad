/**
 * Web Audio core (owner: UI/Audio agent). No sample files: everything is
 * synthesized from noise buffers + oscillators, filtered, and sent through a
 * code-generated convolution reverb.
 *
 * Graph
 *   sfx ─┐
 *   amb ─┼─► world ─► duck(gain) ─► duckLP ─► master ─► limiter ─► out
 *   rev ─┘                                      ▲
 *   ring ───────────────────────────────────────┤   (flashbang tinnitus bypasses the duck)
 *   ui   ───────────────────────────────────────┘
 *   reverbSend ─► convolver ─► rev
 */
import type { Vector3 } from 'three';

export interface Vec { x: number; y: number; z: number }

export interface OutOpts {
  /** World position → HRTF panner. Omit for head-locked (player) sounds. */
  pos?: Vec;
  /** Reverb send 0..1 */
  wet?: number;
  /** Extra gain */
  gain?: number;
  /** Panner reference distance (m): bigger = audible further. */
  ref?: number;
  /** Lowpass cutoff (air absorption / occlusion), Hz. */
  lp?: number;
  /** Seconds after which the chain is disconnected. */
  life?: number;
  /** Route to bus (default sfx). */
  bus?: 'sfx' | 'amb' | 'ui' | 'ring';
}

export class AudioEngine {
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly world: GainNode;
  readonly duck: GainNode;
  readonly duckLP: BiquadFilterNode;
  readonly sfx: GainNode;
  readonly amb: GainNode;
  readonly ui: GainNode;
  readonly ring: GainNode;
  readonly reverbSend: GainNode;
  readonly convolver: ConvolverNode;
  readonly white: AudioBuffer;
  readonly pink: AudioBuffer;
  readonly brown: AudioBuffer;
  private shaper: Float32Array<ArrayBuffer>;

  constructor() {
    const AC: typeof AudioContext = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = (this.ctx = new AC({ latencyHint: 'interactive' }));

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.18;
    limiter.connect(ctx.destination);

    this.master = gain(ctx, 0.8, limiter);
    this.ui = gain(ctx, 0.7, this.master);
    this.ring = gain(ctx, 1, this.master);
    this.duckLP = ctx.createBiquadFilter();
    this.duckLP.type = 'lowpass';
    this.duckLP.frequency.value = 20000;
    this.duckLP.Q.value = 0.5;
    this.duckLP.connect(this.master);
    this.duck = gain(ctx, 1, this.duckLP);
    this.world = gain(ctx, 1, this.duck);
    this.sfx = gain(ctx, 0.9, this.world);
    this.amb = gain(ctx, 0.55, this.world);

    this.convolver = ctx.createConvolver();
    this.convolver.buffer = makeImpulse(ctx, 2.2, 2.6);
    const rev = gain(ctx, 0.55, this.world);
    this.convolver.connect(rev);
    this.reverbSend = gain(ctx, 1, this.convolver);

    this.white = makeNoise(ctx, 2, 'white');
    this.pink = makeNoise(ctx, 4, 'pink');
    this.brown = makeNoise(ctx, 6, 'brown');
    this.shaper = makeShaperCurve(2.5);
  }

  get now() {
    return this.ctx.currentTime;
  }

  get running() {
    return this.ctx.state === 'running';
  }

  setVolume(v: number) {
    const g = Math.pow(Math.min(1, Math.max(0, v)), 1.6);
    this.master.gain.setTargetAtTime(g, this.now, 0.03);
  }

  /**
   * Create an output chain for a one-shot. Returns the input node: connect
   * sources to it. Handles panning, air-absorption LP, reverb send, cleanup.
   */
  out(o: OutOpts = {}): GainNode {
    const ctx = this.ctx;
    const input = gain(ctx, o.gain ?? 1);
    let tail: AudioNode = input;
    const nodes: AudioNode[] = [input];
    if (o.lp && o.lp < 19000) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = o.lp;
      lp.Q.value = 0.4;
      tail.connect(lp);
      tail = lp;
      nodes.push(lp);
    }
    const bus = o.bus === 'amb' ? this.amb : o.bus === 'ui' ? this.ui : o.bus === 'ring' ? this.ring : this.sfx;
    if (o.pos) {
      const p = ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = o.ref ?? 2;
      p.rolloffFactor = 1;
      p.maxDistance = 400;
      setPannerPos(p, o.pos, this.now);
      tail.connect(p);
      p.connect(bus);
      nodes.push(p);
    } else {
      tail.connect(bus);
    }
    if (o.wet && o.wet > 0) {
      const s = gain(ctx, o.wet);
      tail.connect(s);
      s.connect(this.reverbSend);
      nodes.push(s);
    }
    window.setTimeout(() => nodes.forEach((n) => n.disconnect()), ((o.life ?? 3) + 0.5) * 1000);
    return input;
  }

  // --------------------------------------------------------------- primitives

  /** Filtered noise burst with exponential decay. */
  noise(
    dest: AudioNode,
    t: number,
    p: {
      dur: number;
      gain: number;
      type?: BiquadFilterType;
      freq?: number;
      freqEnd?: number;
      q?: number;
      attack?: number;
      buf?: AudioBuffer;
      shape?: 'exp' | 'lin';
      rate?: number;
    },
  ) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = p.buf ?? this.white;
    src.loop = true;
    src.playbackRate.value = p.rate ?? 1;
    const off = Math.random() * (src.buffer.duration - 0.1);
    let node: AudioNode = src;
    if (p.type) {
      const f = ctx.createBiquadFilter();
      f.type = p.type;
      f.frequency.setValueAtTime(p.freq ?? 1000, t);
      if (p.freqEnd) f.frequency.exponentialRampToValueAtTime(Math.max(20, p.freqEnd), t + p.dur);
      f.Q.value = p.q ?? 0.7;
      node.connect(f);
      node = f;
    }
    const g = ctx.createGain();
    env(g.gain, t, p.gain, p.attack ?? 0.001, p.dur, p.shape);
    node.connect(g);
    g.connect(dest);
    src.start(t, off);
    src.stop(t + (p.attack ?? 0.001) + p.dur + 0.05);
    return g;
  }

  /** Oscillator with pitch sweep + envelope. */
  tone(
    dest: AudioNode,
    t: number,
    p: { f: number; fEnd?: number; dur: number; gain: number; type?: OscillatorType; attack?: number; sweep?: number; shape?: 'exp' | 'lin'; detune?: number },
  ) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = p.type ?? 'sine';
    o.frequency.setValueAtTime(p.f, t);
    if (p.fEnd) o.frequency.exponentialRampToValueAtTime(Math.max(1, p.fEnd), t + (p.sweep ?? p.dur));
    if (p.detune) o.detune.value = p.detune;
    const g = ctx.createGain();
    env(g.gain, t, p.gain, p.attack ?? 0.002, p.dur, p.shape);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + (p.attack ?? 0.002) + p.dur + 0.05);
    return { osc: o, gain: g };
  }

  /** Soft-clip stage (adds grit/punch to gunshots and blasts). */
  drive(dest: AudioNode, amount = 1): AudioNode {
    const ws = this.ctx.createWaveShaper();
    ws.curve = amount === 1 ? this.shaper : makeShaperCurve(2.5 * amount);
    ws.oversample = '2x';
    ws.connect(dest);
    return ws;
  }

  filter(dest: AudioNode, type: BiquadFilterType, freq: number, q = 0.7): BiquadFilterNode {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.connect(dest);
    return f;
  }

  setListener(pos: Vector3, fwd: Vector3, up: Vector3) {
    const l = this.ctx.listener;
    const t = this.now;
    if (l.positionX) {
      l.positionX.setTargetAtTime(pos.x, t, 0.015);
      l.positionY.setTargetAtTime(pos.y, t, 0.015);
      l.positionZ.setTargetAtTime(pos.z, t, 0.015);
      l.forwardX.setTargetAtTime(fwd.x, t, 0.015);
      l.forwardY.setTargetAtTime(fwd.y, t, 0.015);
      l.forwardZ.setTargetAtTime(fwd.z, t, 0.015);
      l.upX.setTargetAtTime(up.x, t, 0.015);
      l.upY.setTargetAtTime(up.y, t, 0.015);
      l.upZ.setTargetAtTime(up.z, t, 0.015);
    } else {
      const legacy = l as unknown as { setPosition(x: number, y: number, z: number): void; setOrientation(...a: number[]): void };
      legacy.setPosition(pos.x, pos.y, pos.z);
      legacy.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
    }
  }
}

// ------------------------------------------------------------------ helpers

export function gain(ctx: BaseAudioContext, v: number, dest?: AudioNode): GainNode {
  const g = ctx.createGain();
  g.gain.value = v;
  if (dest) g.connect(dest);
  return g;
}

export function env(p: AudioParam, t: number, peak: number, attack: number, dur: number, shape: 'exp' | 'lin' = 'exp') {
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + attack);
  if (shape === 'lin') p.linearRampToValueAtTime(0, t + attack + dur);
  else {
    p.setTargetAtTime(0, t + attack, dur / 4.5);
  }
}

export function setPannerPos(p: PannerNode, v: Vec, t: number) {
  if (p.positionX) {
    p.positionX.setValueAtTime(v.x, t);
    p.positionY.setValueAtTime(v.y, t);
    p.positionZ.setValueAtTime(v.z, t);
  } else {
    (p as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(v.x, v.y, v.z);
  }
}

function makeNoise(ctx: BaseAudioContext, seconds: number, kind: 'white' | 'pink' | 'brown'): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === 'white') d[i] = w;
    else if (kind === 'pink') {
      // Paul Kellet's refined pink filter
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    } else {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
  }
  // crossfade the loop seam
  const fade = Math.min(2048, len >> 4);
  for (let i = 0; i < fade; i++) {
    const a = i / fade;
    d[len - fade + i] = d[len - fade + i] * (1 - a) + d[i] * a;
  }
  return buf;
}

/**
 * Stereo impulse response for a hard-surfaced Taipei lane / concrete stairwell:
 * a few discrete early reflections (walls 3–8 m apart) followed by a dense,
 * exponentially decaying, progressively darker diffuse tail.
 */
function makeImpulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / rate;
      // darker over time: one-pole lowpass whose coefficient falls with t
      const a = Math.max(0.08, 0.9 - t * 0.55);
      lp += a * ((Math.random() * 2 - 1) - lp);
      const pre = t < 0.012 ? t / 0.012 : 1;
      d[i] = lp * Math.pow(1 - t / seconds, decay) * pre * 0.6;
    }
    // early reflections
    const refl = [0.011, 0.019, 0.027, 0.041, 0.056, 0.073, 0.094];
    refl.forEach((rt, k) => {
      const i = Math.floor((rt + (ch ? 0.0017 * (k % 3) : 0)) * rate);
      if (i < len) d[i] += (ch === k % 2 ? 0.55 : 0.4) * Math.pow(0.78, k) * (k % 2 ? -1 : 1);
    });
  }
  return buf;
}

function makeShaperCurve(k: number): Float32Array<ArrayBuffer> {
  const n = 2048;
  const c = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return c;
}

export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
