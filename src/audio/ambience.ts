/**
 * Night-time Taipei ambience bed:
 *  - distant city traffic rumble (brown noise, slow swell) + wet-tyre hiss
 *  - occasional scooter passing on the cross street (moving panner + doppler)
 *  - faint MRT rumble every minute or so (low swell + rail-joint clacks)
 *  - 60 Hz mains hum near neon signs (positional, short range)
 */
import { Color, Mesh, MeshStandardMaterial, Vector3, type Object3D } from 'three';
import { AudioEngine, gain, rand, setPannerPos } from './engine';

export class Ambience {
  private e: AudioEngine;
  private started = false;
  private nextScooter = 0;
  private nextTrain = 0;
  private hums: { panner: PannerNode; g: GainNode }[] = [];
  private bed!: GainNode;

  constructor(e: AudioEngine) {
    this.e = e;
  }

  start() {
    if (this.started) return;
    this.started = true;
    const { ctx } = this.e;
    const t = this.e.now;
    this.bed = gain(ctx, 0, this.e.amb);
    this.bed.gain.linearRampToValueAtTime(1, t + 3);

    // traffic rumble: brown noise → lowpass, slow random-ish swell from two detuned LFOs
    const rumble = loop(ctx, this.e.brown);
    const lp = this.e.filter(this.bed, 'lowpass', 170, 0.6);
    const rg = gain(ctx, 0.5, lp);
    rumble.connect(rg);
    rumble.start();
    lfo(ctx, 0.031, 0.17, rg.gain);
    lfo(ctx, 0.047, 0.11, rg.gain);

    // tyre hiss on wet asphalt, distant
    const hiss = loop(ctx, this.e.pink);
    const bp = this.e.filter(this.bed, 'bandpass', 900, 0.6);
    const hg = gain(ctx, 0.022, bp);
    hiss.connect(hg);
    hiss.start(0, 1.3);
    lfo(ctx, 0.06, 0.012, hg.gain);

    // very low city drone (HVAC, far traffic)
    const drone = ctx.createOscillator();
    drone.frequency.value = 47;
    const dg = gain(ctx, 0.025, this.e.filter(this.bed, 'lowpass', 120));
    drone.connect(dg);
    drone.start();

    this.nextScooter = t + rand(4, 10);
    this.nextTrain = t + rand(18, 35);
  }

  /** Find emissive (neon) meshes in the level and attach a short-range mains hum to up to 4 of them. */
  attachNeon(root: Object3D | null | undefined) {
    if (!root) return;
    for (const h of this.hums) {
      h.g.disconnect();
      h.panner.disconnect();
    }
    this.hums = [];
    const found: Vector3[] = [];
    const c = new Color();
    root.traverse((o) => {
      if (found.length >= 4) return;
      const m = o as Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const sm = mat as MeshStandardMaterial;
        if (sm && sm.emissive && (sm.emissiveIntensity ?? 0) >= 2) {
          c.copy(sm.emissive);
          const hsl = { h: 0, s: 0, l: 0 };
          c.getHSL(hsl);
          if (hsl.s > 0.35 || o.userData?.neon) {
            const p = new Vector3();
            m.getWorldPosition(p);
            found.push(p);
            break;
          }
        }
      }
    });
    const { ctx } = this.e;
    for (const p of found) {
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'exponential';
      panner.refDistance = 1.2;
      panner.rolloffFactor = 1.6;
      panner.maxDistance = 25;
      setPannerPos(panner, p, this.e.now);
      panner.connect(this.e.amb);
      // 60 Hz mains (Taiwan) → 120 Hz magnetostriction buzz with harmonics + ballast whine
      const g = gain(ctx, 0.06, panner);
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 120;
      const f = this.e.filter(g, 'bandpass', 240, 2.5);
      const f2 = this.e.filter(g, 'bandpass', 600, 4);
      const og = gain(ctx, 0.5);
      o.connect(og);
      og.connect(f);
      og.connect(f2);
      const whine = ctx.createOscillator();
      whine.frequency.value = rand(9800, 11000);
      const wg = gain(ctx, 0.004, g);
      whine.connect(wg);
      o.start();
      whine.start();
      lfo(ctx, rand(0.2, 0.5), 0.015, g.gain);
      this.hums.push({ panner, g });
    }
  }

  update(listener: Vector3) {
    if (!this.started) return;
    const t = this.e.now;
    if (t > this.nextScooter) {
      this.scooter(listener, t + 0.05);
      this.nextScooter = t + rand(14, 38);
    }
    if (t > this.nextTrain) {
      this.train(t + 0.05);
      this.nextTrain = t + rand(55, 110);
    }
  }

  /** Two-stroke-ish 125cc scooter passing along a cross street ~20–35 m away. */
  scooter(listener: Vector3, t: number) {
    const { ctx } = this.e;
    const dur = rand(5, 7.5);
    const side = Math.random() < 0.5 ? -1 : 1;
    const dist = rand(18, 32) * (Math.random() < 0.5 ? -1 : 1);
    const span = 70;
    const speed = span / dur; // m/s (~12–14 m/s ≈ 45–50 km/h)
    const rpm = rand(48, 62); // firing rate Hz
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 6;
    panner.rolloffFactor = 1.1;
    const g = gain(ctx, 0);
    const lp = this.e.filter(g, 'lowpass', 1400, 0.7); // occluded by buildings
    lp.connect(panner);
    panner.connect(this.e.amb);
    const send = gain(ctx, 0.35, this.e.reverbSend);
    lp.connect(send);

    const eng = ctx.createOscillator();
    eng.type = 'sawtooth';
    const eng2 = ctx.createOscillator();
    eng2.type = 'square';
    const e1 = this.e.filter(g, 'bandpass', 420, 1.4);
    const e2 = this.e.filter(g, 'bandpass', 1100, 2.2);
    const ed = this.e.drive(e1, 1.3);
    eng.connect(ed);
    eng.connect(e2);
    const e2g = gain(ctx, 0.25, ed);
    eng2.connect(e2g);
    // exhaust/intake noise
    const nz = loop(ctx, this.e.pink);
    const ng = gain(ctx, 0.25, this.e.filter(g, 'bandpass', 700, 0.8));
    nz.connect(ng);

    const steps = Math.ceil(dur / 0.05);
    const C = 343;
    for (let i = 0; i <= steps; i++) {
      const tt = t + (i / steps) * dur;
      const x = side * (-span / 2 + (i / steps) * span);
      const pos = { x: listener.x + x, y: listener.y, z: listener.z + dist };
      if (i === 0) setPannerPos(panner, pos, tt);
      else {
        panner.positionX?.linearRampToValueAtTime(pos.x, tt);
        panner.positionZ?.linearRampToValueAtTime(pos.z, tt);
      }
      // radial velocity → doppler
      const r = Math.hypot(x, dist);
      const vr = (side * speed * x) / Math.max(1, r); // >0 receding
      const dop = C / (C + vr);
      const throttle = 1 + 0.08 * Math.sin(i * 0.37);
      eng.frequency.linearRampToValueAtTime(rpm * dop * throttle, tt);
      eng2.frequency.linearRampToValueAtTime(rpm * 2 * dop * throttle, tt);
    }
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.45, t + 0.8);
    g.gain.setValueAtTime(0.45, t + dur - 0.8);
    g.gain.linearRampToValueAtTime(0, t + dur);
    for (const s of [eng, eng2]) {
      s.start(t);
      s.stop(t + dur + 0.1);
    }
    nz.start(t, Math.random());
    nz.stop(t + dur + 0.1);
    window.setTimeout(() => {
      g.disconnect();
      panner.disconnect();
      send.disconnect();
    }, (dur + 1.5) * 1000 + (t - this.e.now) * 1000);
  }

  /** Faint MRT: low rumble swell with periodic rail-joint clacks, far away. */
  train(t: number) {
    const { ctx } = this.e;
    const dur = rand(10, 14);
    const g = gain(ctx, 0, this.e.amb);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(1, t + dur * 0.4);
    g.gain.linearRampToValueAtTime(0, t + dur);
    const rumble = loop(ctx, this.e.brown);
    const rg = gain(ctx, 0.55, this.e.filter(g, 'lowpass', 95, 0.9));
    rumble.connect(rg);
    rumble.start(t, Math.random() * 3);
    rumble.stop(t + dur + 0.1);
    const clackOut = this.e.filter(g, 'lowpass', 260, 0.7);
    for (let tt = t + 1; tt < t + dur - 1; tt += rand(0.85, 1.0)) {
      this.e.noise(clackOut, tt, { dur: 0.06, gain: 0.18, type: 'lowpass', freq: 300 });
      this.e.noise(clackOut, tt + 0.13, { dur: 0.06, gain: 0.14, type: 'lowpass', freq: 300 });
    }
    // distant wheel squeal
    this.e.tone(this.e.filter(g, 'bandpass', 2300, 8), t + dur * 0.45, { f: 2300, fEnd: 2150, dur: 2.5, gain: 0.025, attack: 0.6, shape: 'lin' });
    window.setTimeout(() => g.disconnect(), (dur + 2) * 1000 + (t - this.e.now) * 1000);
  }
}

function loop(ctx: AudioContext, buf: AudioBuffer): AudioBufferSourceNode {
  const s = ctx.createBufferSource();
  s.buffer = buf;
  s.loop = true;
  return s;
}

/** Continuous LFO adding ±depth to a param. */
function lfo(ctx: AudioContext, hz: number, depth: number, param: AudioParam) {
  const o = ctx.createOscillator();
  o.frequency.value = hz;
  o.frequency.setValueAtTime(hz, ctx.currentTime);
  const g = gain(ctx, depth);
  o.connect(g);
  g.connect(param);
  o.start();
}
