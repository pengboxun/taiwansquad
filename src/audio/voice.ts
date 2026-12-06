/**
 * Enemy voice barks (M1): a glottal sawtooth + breath noise through three
 * gliding formant band-passes, chopped into 1–4 syllables. Reads as muffled
 * speech through walls without any samples. Replace with recorded barks later.
 */
import { AudioEngine, rand, pick } from './engine';

const VOWELS: Record<string, [number, number, number]> = {
  a: [750, 1150, 2500],
  e: [520, 1850, 2500],
  i: [300, 2250, 3000],
  o: [560, 880, 2400],
  u: [330, 900, 2300],
  ə: [500, 1400, 2450],
};

export type BarkKind = 'query' | 'mutter' | 'shout' | 'call' | 'plead' | 'groan' | 'death';

interface Spec {
  syll: [number, number];
  f0: [number, number];
  gain: number;
  len: [number, number];
  harsh: number;
  rise?: number; // pitch multiplier over the bark (question = rising)
  vowels: string[];
}

const SPECS: Record<BarkKind, Spec> = {
  query: { syll: [1, 2], f0: [115, 135], gain: 0.35, len: [0.12, 0.2], harsh: 0, rise: 1.35, vowels: ['ə', 'u', 'a'] },
  mutter: { syll: [2, 4], f0: [100, 120], gain: 0.22, len: [0.08, 0.14], harsh: 0, rise: 0.9, vowels: ['ə', 'e', 'o', 'i'] },
  shout: { syll: [2, 3], f0: [175, 215], gain: 0.75, len: [0.11, 0.2], harsh: 1, rise: 0.92, vowels: ['a', 'e', 'o', 'a'] },
  call: { syll: [2, 3], f0: [140, 165], gain: 0.5, len: [0.1, 0.18], harsh: 0.4, rise: 1.0, vowels: ['a', 'o', 'e'] },
  plead: { syll: [2, 4], f0: [150, 190], gain: 0.4, len: [0.1, 0.16], harsh: 0, rise: 1.1, vowels: ['i', 'a', 'e', 'u'] },
  groan: { syll: [1, 1], f0: [85, 100], gain: 0.35, len: [0.35, 0.55], harsh: 0.3, rise: 0.8, vowels: ['ə', 'u'] },
  death: { syll: [1, 1], f0: [110, 130], gain: 0.35, len: [0.18, 0.3], harsh: 0.5, rise: 0.6, vowels: ['ə', 'a'] },
};

export function bark(e: AudioEngine, out: AudioNode, t: number, kind: BarkKind, voiceSeed = Math.random()) {
  const ctx = e.ctx;
  const s = SPECS[kind];
  const n = Math.round(rand(s.syll[0], s.syll[1]));
  const base = s.f0[0] + (s.f0[1] - s.f0[0]) * voiceSeed;
  const formantShift = 0.92 + voiceSeed * 0.16; // per-speaker vocal tract

  const src = ctx.createOscillator();
  src.type = 'sawtooth';
  const vib = ctx.createOscillator();
  vib.frequency.value = rand(4.5, 6.5);
  const vibG = ctx.createGain();
  vibG.gain.value = base * 0.02;
  vib.connect(vibG);
  vibG.connect(src.frequency);

  const breath = ctx.createBufferSource();
  breath.buffer = e.pink;
  breath.loop = true;
  const breathG = ctx.createGain();
  breathG.gain.value = 0.18 + s.harsh * 0.25;

  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  const pre = ctx.createGain();
  pre.gain.value = 1;
  src.connect(pre);
  breath.connect(breathG);
  breathG.connect(pre);

  // optional drive for shouts, then the three formant resonators in parallel
  const shaped = ctx.createGain();
  if (s.harsh > 0.5) pre.connect(e.drive(shaped, 1.5));
  else pre.connect(shaped);
  const formants = [0, 1, 2].map((i) => {
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = [7, 11, 13][i];
    const g = ctx.createGain();
    g.gain.value = [1, 0.55, 0.3][i] * (i === 0 ? 1 : 1 + s.harsh * 0.5);
    shaped.connect(f);
    f.connect(g);
    g.connect(amp);
    return f;
  });
  // the "radio/phone through wall" band
  const band = e.filter(out, 'bandpass', 1100, 0.5);
  amp.connect(band);

  let tt = t;
  for (let k = 0; k < n; k++) {
    const len = rand(s.len[0], s.len[1]);
    const v = VOWELS[pick(s.vowels)];
    const prog = n > 1 ? k / (n - 1) : 1;
    const pitch = base * (1 + ((s.rise ?? 1) - 1) * prog) * rand(0.96, 1.05);
    src.frequency.setValueAtTime(pitch, tt);
    src.frequency.linearRampToValueAtTime(pitch * (k === n - 1 ? (s.rise ?? 1) : rand(0.95, 1.05)), tt + len);
    formants.forEach((f, i) => {
      f.frequency.setValueAtTime(v[i] * formantShift * rand(0.9, 1.08), tt);
      f.frequency.linearRampToValueAtTime(v[i] * formantShift * rand(0.95, 1.1), tt + len);
    });
    const peak = s.gain * (k === 0 && kind === 'shout' ? 1.15 : 1) * rand(0.85, 1);
    amp.gain.setValueAtTime(0.0001, tt);
    amp.gain.linearRampToValueAtTime(peak, tt + 0.018);
    amp.gain.setValueAtTime(peak * 0.85, tt + len * 0.7);
    amp.gain.linearRampToValueAtTime(0.0001, tt + len);
    tt += len + rand(0.02, 0.07);
  }
  const end = tt + 0.05;
  src.start(t);
  vib.start(t);
  breath.start(t, Math.random() * 3);
  src.stop(end);
  vib.stop(end);
  breath.stop(end);
  return end - t;
}
