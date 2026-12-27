/**
 * Sound recipes. Each takes the engine, an output node (from engine.out()),
 * and a start time. Built from layered noise bursts, pitched oscillators,
 * soft clipping and the convolution reverb — aiming for "recorded", not "8-bit".
 */
import { AudioEngine, rand, gain } from './engine';

type E = AudioEngine;

// ---------------------------------------------------------------- firearms

/** 5.56 carbine: supersonic crack + muzzle blast body + low thump + lane slapback. */
export function carbine(e: E, out: AudioNode, t: number, distant = false) {
  const drive = e.drive(out, distant ? 0.7 : 1.2);
  // supersonic crack (bright, very short)
  e.noise(drive, t, { dur: 0.03, gain: distant ? 0.5 : 1.1, type: 'highpass', freq: 2200, q: 0.5 });
  // muzzle blast body
  e.noise(drive, t, { dur: 0.16, gain: 1.0, type: 'lowpass', freq: 3200, freqEnd: 380, q: 0.9 });
  // chest thump
  e.tone(drive, t, { f: 120, fEnd: 42, dur: 0.14, gain: distant ? 0.5 : 0.95, sweep: 0.09 });
  // low rolling tail
  e.noise(out, t + 0.02, { dur: 0.9, gain: 0.22, type: 'lowpass', freq: 380, freqEnd: 120, buf: e.brown, attack: 0.02 });
  // discrete slapback off the lane walls
  e.noise(out, t + 0.085, { dur: 0.18, gain: 0.22, type: 'bandpass', freq: 900, q: 0.6 });
  e.noise(out, t + 0.2, { dur: 0.25, gain: 0.1, type: 'bandpass', freq: 650, q: 0.6 });
  if (!distant) {
    // bolt carrier cycling
    e.noise(out, t + 0.045, { dur: 0.012, gain: 0.12, type: 'bandpass', freq: 3600, q: 4 });
    e.noise(out, t + 0.07, { dur: 0.016, gain: 0.1, type: 'bandpass', freq: 2500, q: 4 });
  }
}

/** Unsuppressed pistol: sharper, less body than the carbine. */
export function pistol(e: E, out: AudioNode, t: number, distant = false) {
  const drive = e.drive(out, 1);
  e.noise(drive, t, { dur: 0.025, gain: 0.9, type: 'highpass', freq: 1800 });
  e.noise(drive, t, { dur: 0.1, gain: 0.8, type: 'lowpass', freq: 2600, freqEnd: 500 });
  e.tone(drive, t, { f: 160, fEnd: 60, dur: 0.08, gain: distant ? 0.4 : 0.7 });
  e.noise(out, t + 0.08, { dur: 0.16, gain: 0.15, type: 'bandpass', freq: 1000, q: 0.6 });
  if (!distant) e.noise(out, t + 0.03, { dur: 0.012, gain: 0.14, type: 'bandpass', freq: 3000, q: 4 });
}

/** Suppressed pistol: subsonic "thup" + loud mechanical slide clack + brass tink. */
export function suppressedPistol(e: E, out: AudioNode, t: number) {
  // gas escaping the can
  e.noise(out, t, { dur: 0.05, gain: 0.5, type: 'bandpass', freq: 850, q: 0.9 });
  e.noise(out, t, { dur: 0.018, gain: 0.14, type: 'highpass', freq: 3500 });
  // thump
  e.tone(out, t, { f: 170, fEnd: 62, dur: 0.07, gain: 0.6 });
  // slide back / forward (the dominant sound of a suppressed pistol)
  const slide = (dt: number, g: number, f: number) => {
    e.noise(out, t + dt, { dur: 0.014, gain: g, type: 'bandpass', freq: f, q: 3.5 });
    e.tone(out, t + dt, { f: f * 1.13, dur: 0.035, gain: g * 0.12, type: 'triangle' });
  };
  slide(0.008, 0.38, 2600);
  slide(0.048, 0.3, 3200);
  // casing hits the ground
  const c = t + rand(0.38, 0.5);
  for (const [dt, g] of [[0, 0.045], [0.11, 0.025], [0.18, 0.012]] as const) {
    e.tone(out, c + dt, { f: 5300 + rand(-200, 200), dur: 0.07, gain: g });
    e.tone(out, c + dt, { f: 7700 + rand(-300, 300), dur: 0.05, gain: g * 0.6 });
  }
}

export function dryFire(e: E, out: AudioNode, t: number) {
  e.noise(out, t, { dur: 0.01, gain: 0.2, type: 'bandpass', freq: 2800, q: 5 });
}

/** 12-gauge shotgun: booming chest-punching blast + pump rack clack. */
export function shotgun(e: E, out: AudioNode, t: number) {
  const drive = e.drive(out, 1.45);
  e.noise(drive, t, { dur: 0.045, gain: 1.25, type: 'highpass', freq: 1400, q: 0.5 });
  e.noise(drive, t, { dur: 0.26, gain: 1.2, type: 'lowpass', freq: 2600, freqEnd: 240, q: 0.7 });
  e.tone(drive, t, { f: 98, fEnd: 30, dur: 0.22, gain: 1.15, sweep: 0.14 });
  e.noise(out, t + 0.03, { dur: 1.15, gain: 0.3, type: 'lowpass', freq: 340, freqEnd: 95, buf: e.brown, attack: 0.02 });
  // pump rack chick-clack
  e.noise(out, t + 0.32, { dur: 0.03, gain: 0.22, type: 'bandpass', freq: 2100, q: 3 });
  e.noise(out, t + 0.44, { dur: 0.032, gain: 0.26, type: 'bandpass', freq: 2900, q: 3.5 });
}

/** Precision DMR 7.62/5.56 match: crisp sharp crack + authoritative low boom. */
export function dmr(e: E, out: AudioNode, t: number) {
  const drive = e.drive(out, 1.35);
  e.noise(drive, t, { dur: 0.035, gain: 1.2, type: 'highpass', freq: 2500, q: 0.6 });
  e.noise(drive, t, { dur: 0.19, gain: 1.05, type: 'lowpass', freq: 3400, freqEnd: 310, q: 0.85 });
  e.tone(drive, t, { f: 112, fEnd: 36, dur: 0.18, gain: 1.05, sweep: 0.11 });
  e.noise(out, t + 0.09, { dur: 0.25, gain: 0.26, type: 'bandpass', freq: 820, q: 0.6 });
}

/** Heavy .50 pistol: deep metallic cannon crack. */
export function heavyPistol(e: E, out: AudioNode, t: number) {
  const drive = e.drive(out, 1.3);
  e.noise(drive, t, { dur: 0.032, gain: 1.1, type: 'highpass', freq: 1900 });
  e.noise(drive, t, { dur: 0.17, gain: 1.05, type: 'lowpass', freq: 2900, freqEnd: 340 });
  e.tone(drive, t, { f: 135, fEnd: 44, dur: 0.15, gain: 1.0, sweep: 0.09 });
  e.noise(out, t + 0.04, { dur: 0.018, gain: 0.24, type: 'bandpass', freq: 3100, q: 3.5 });
}

/** Suppressed SMG: rapid airy mechanical thup. */
export function suppressedSmg(e: E, out: AudioNode, t: number) {
  e.noise(out, t, { dur: 0.038, gain: 0.42, type: 'bandpass', freq: 1100, q: 1.0 });
  e.tone(out, t, { f: 195, fEnd: 78, dur: 0.055, gain: 0.52 });
  e.noise(out, t + 0.012, { dur: 0.012, gain: 0.28, type: 'bandpass', freq: 3100, q: 4 });
}

/** M134 Minigun: punchy high-RPM rotary cannon bark + electric drive whine. */
export function minigun(e: E, out: AudioNode, t: number) {
  const drive = e.drive(out, 1.3);
  e.noise(drive, t, { dur: 0.028, gain: 0.95, type: 'highpass', freq: 1600, q: 0.6 });
  e.noise(drive, t, { dur: 0.075, gain: 0.9, type: 'lowpass', freq: 2400, freqEnd: 280, q: 0.8 });
  e.tone(drive, t, { f: 105, fEnd: 46, dur: 0.065, gain: 0.85, sweep: 0.05 });
  // electric rotary motor whine
  e.tone(out, t, { f: 420, fEnd: 460, dur: 0.06, gain: 0.14, type: 'sawtooth' });
}

// ---------------------------------------------------------------- impacts

export function fleshHit(e: E, out: AudioNode, t: number, head = false) {
  e.noise(out, t, { dur: 0.07, gain: 0.5, type: 'lowpass', freq: 700, freqEnd: 200 });
  e.tone(out, t, { f: 95, fEnd: 50, dur: 0.06, gain: 0.35 });
  if (head) e.noise(out, t, { dur: 0.035, gain: 0.3, type: 'bandpass', freq: 1700, q: 3 });
}

/** UI hit-confirm tick (head-locked, very subtle). */
export function hitTick(e: E, out: AudioNode, t: number, kill = false) {
  e.tone(out, t, { f: kill ? 1500 : 2300, dur: 0.035, gain: 0.05, type: 'triangle' });
  if (kill) e.tone(out, t + 0.05, { f: 1100, dur: 0.07, gain: 0.04, type: 'triangle' });
}

export function concreteImpact(e: E, out: AudioNode, t: number) {
  e.noise(out, t, { dur: 0.04, gain: 0.45, type: 'bandpass', freq: rand(1800, 3000), q: 1.2 });
  e.noise(out, t, { dur: 0.09, gain: 0.18, type: 'lowpass', freq: 600 });
  for (let i = 0; i < 4; i++) e.noise(out, t + rand(0.03, 0.25), { dur: 0.008, gain: rand(0.02, 0.06), type: 'bandpass', freq: rand(3000, 6000), q: 4 });
  if (Math.random() < 0.25) {
    // ricochet whine
    e.tone(out, t + 0.01, { f: rand(2600, 3600), fEnd: rand(900, 1500), dur: 0.32, gain: 0.035, sweep: 0.3, shape: 'lin' });
  }
}

export function playerHurt(e: E, out: AudioNode, t: number, amount: number) {
  const g = Math.min(1, 0.4 + amount / 50);
  e.noise(out, t, { dur: 0.12, gain: 0.7 * g, type: 'lowpass', freq: 420, freqEnd: 120 });
  e.tone(out, t, { f: 72, fEnd: 38, dur: 0.18, gain: 0.6 * g });
  // breath catch
  e.noise(out, t + 0.06, { dur: 0.16, gain: 0.07 * g, type: 'bandpass', freq: 1300, q: 1.4, attack: 0.02 });
}

// ---------------------------------------------------------------- movement

export type Surface = 'concrete' | 'metal' | 'wood' | 'tile';

export function footstep(e: E, out: AudioNode, t: number, surface: Surface, loud = 1) {
  const g = loud * rand(0.8, 1.1);
  const fr = rand(0.85, 1.15);
  switch (surface) {
    case 'metal': {
      e.noise(out, t, { dur: 0.03, gain: 0.25 * g, type: 'bandpass', freq: 1500 * fr, q: 2 });
      // inharmonic plate partials
      for (const [f, a] of [[410, 0.06], [1130, 0.04], [2380, 0.025], [3570, 0.012]] as const)
        e.tone(out, t, { f: f * fr, dur: 0.22, gain: a * g, type: 'sine' });
      e.tone(out, t, { f: 85, fEnd: 50, dur: 0.06, gain: 0.25 * g });
      break;
    }
    case 'wood': {
      e.noise(out, t, { dur: 0.05, gain: 0.3 * g, type: 'bandpass', freq: 520 * fr, q: 1.6 });
      e.tone(out, t, { f: 150 * fr, fEnd: 90, dur: 0.07, gain: 0.18 * g });
      if (Math.random() < 0.3) e.tone(out, t + 0.04, { f: rand(300, 420), fEnd: rand(250, 300), dur: 0.12, gain: 0.02 * g, type: 'sawtooth' });
      break;
    }
    case 'tile': {
      e.noise(out, t, { dur: 0.025, gain: 0.28 * g, type: 'bandpass', freq: 2600 * fr, q: 1.4 });
      e.tone(out, t, { f: 110, fEnd: 70, dur: 0.04, gain: 0.15 * g });
      break;
    }
    default: {
      // concrete/asphalt: heel thud + gritty scuff
      e.noise(out, t, { dur: 0.035, gain: 0.32 * g, type: 'bandpass', freq: 1100 * fr, q: 1.1 });
      e.tone(out, t, { f: 95 * fr, fEnd: 55, dur: 0.05, gain: 0.2 * g });
      e.noise(out, t + 0.025, { dur: 0.06, gain: 0.05 * g, type: 'highpass', freq: 3800 * fr, attack: 0.01 });
    }
  }
}

// ---------------------------------------------------------------- doors / gear

/** Hinge creak: stick-slip friction modelled as a jittery sawtooth through resonant filters. */
export function doorCreak(e: E, out: AudioNode, t: number, dur = rand(0.9, 1.4)) {
  const ctx = e.ctx;
  // latch
  e.noise(out, t, { dur: 0.012, gain: 0.35, type: 'bandpass', freq: 2600, q: 3 });
  e.tone(out, t, { f: 1900, dur: 0.03, gain: 0.03, type: 'triangle' });
  const o = ctx.createOscillator();
  o.type = 'sawtooth';
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  const f0 = rand(55, 80), f1 = f0 * rand(1.6, 2.4);
  let tt = t + 0.08;
  while (tt < t + dur) {
    const k = (tt - t) / dur;
    o.frequency.setValueAtTime((f0 + (f1 - f0) * Math.sin(k * Math.PI * 0.8)) * rand(0.9, 1.12), tt);
    amp.gain.setValueAtTime(Math.random() < 0.18 ? 0.01 : rand(0.4, 1) * Math.sin(Math.PI * k) * 0.5, tt);
    tt += rand(0.012, 0.03);
  }
  amp.gain.setValueAtTime(0, t + dur);
  const f1n = e.filter(out, 'bandpass', 1050, 9);
  const f2n = e.filter(out, 'bandpass', 2300, 11);
  const f3n = e.filter(out, 'bandpass', 640, 6);
  o.connect(amp);
  amp.connect(f1n);
  amp.connect(f2n);
  amp.connect(f3n);
  o.start(t);
  o.stop(t + dur + 0.05);
  // door swing air + bump at the end
  e.noise(out, t + 0.05, { dur: dur * 0.8, gain: 0.03, type: 'lowpass', freq: 400, attack: 0.2, shape: 'lin' });
}

export function lockpickTicks(e: E, out: AudioNode, t: number, dur = 1.8) {
  let tt = t;
  while (tt < t + dur) {
    e.noise(out, tt, { dur: 0.005, gain: rand(0.05, 0.13), type: 'bandpass', freq: rand(4200, 6500), q: 8 });
    if (Math.random() < 0.25) e.noise(out, tt + 0.01, { dur: 0.06, gain: 0.015, type: 'highpass', freq: 5000, attack: 0.01 });
    tt += rand(0.06, 0.22);
  }
}

export function unlockClunk(e: E, out: AudioNode, t: number) {
  e.noise(out, t, { dur: 0.03, gain: 0.32, type: 'bandpass', freq: 1300, q: 2 });
  e.tone(out, t, { f: 240, fEnd: 160, dur: 0.06, gain: 0.12, type: 'triangle' });
  e.noise(out, t + 0.04, { dur: 0.015, gain: 0.12, type: 'bandpass', freq: 3200, q: 4 });
}

/** Breach charge: crack, pressure-wave boom, splintering debris. */
export function explosion(e: E, out: AudioNode, t: number, size = 1) {
  const drive = e.drive(out, 1.6);
  e.noise(drive, t, { dur: 0.04, gain: 1.4 * size, type: 'highpass', freq: 700 });
  e.noise(drive, t, { dur: 1.2, gain: 1.3 * size, type: 'lowpass', freq: 2600, freqEnd: 110, q: 0.8 });
  e.tone(drive, t, { f: 62, fEnd: 26, dur: 1.0, gain: 1.3 * size, sweep: 0.6 });
  e.noise(out, t + 0.05, { dur: 2.2, gain: 0.35 * size, type: 'lowpass', freq: 220, buf: e.brown, attack: 0.05 });
  // splinters + falling debris
  for (let i = 0; i < 34; i++) {
    const dt = Math.pow(Math.random(), 1.6) * 1.8;
    e.noise(out, t + 0.03 + dt, { dur: rand(0.006, 0.03), gain: rand(0.03, 0.14) * (1 - dt / 2), type: 'bandpass', freq: rand(900, 5200), q: rand(1.5, 5) });
  }
}

export function doorKick(e: E, out: AudioNode, t: number) {
  e.tone(out, t, { f: 95, fEnd: 48, dur: 0.14, gain: 0.85 });
  e.noise(out, t, { dur: 0.09, gain: 0.6, type: 'bandpass', freq: 800, q: 1 });
  e.noise(out, t + 0.02, { dur: 0.05, gain: 0.3, type: 'bandpass', freq: 2400, q: 2 }); // frame splinter
  e.noise(out, t + 0.35, { dur: 0.08, gain: 0.35, type: 'lowpass', freq: 600 }); // door hits wall
}

export function flashBang(e: E, out: AudioNode, t: number) {
  const drive = e.drive(out, 2);
  e.noise(drive, t, { dur: 0.06, gain: 1.6, type: 'highpass', freq: 500 });
  e.noise(drive, t, { dur: 0.45, gain: 1.1, type: 'lowpass', freq: 5000, freqEnd: 300 });
  e.tone(drive, t, { f: 80, fEnd: 35, dur: 0.4, gain: 1.0 });
  e.noise(out, t + 0.05, { dur: 1.4, gain: 0.25, type: 'lowpass', freq: 300, buf: e.brown });
}

export function pinPull(e: E, out: AudioNode, t: number) {
  e.tone(out, t, { f: 4100, dur: 0.12, gain: 0.04 });
  e.tone(out, t, { f: 6250, dur: 0.08, gain: 0.025 });
  e.noise(out, t, { dur: 0.02, gain: 0.08, type: 'bandpass', freq: 3500, q: 3 });
  // spoon flies off
  e.tone(out, t + 0.28, { f: 3300, fEnd: 2900, dur: 0.18, gain: 0.03, type: 'triangle' });
  e.noise(out, t + 0.22, { dur: 0.18, gain: 0.05, type: 'bandpass', freq: 900, q: 0.8, attack: 0.06 }); // throw swish
}

export function chargePlace(e: E, out: AudioNode, t: number) {
  // adhesive / velcro tear
  let tt = t;
  for (let i = 0; i < 18; i++) {
    e.noise(out, tt, { dur: 0.012, gain: rand(0.04, 0.09), type: 'bandpass', freq: rand(1800, 3500), q: 2 });
    tt += rand(0.012, 0.025);
  }
  // arming beeps
  e.tone(out, t + 0.55, { f: 2050, dur: 0.06, gain: 0.05, type: 'square', shape: 'lin' });
  e.tone(out, t + 0.7, { f: 2050, dur: 0.06, gain: 0.05, type: 'square', shape: 'lin' });
}

export function zipTie(e: E, out: AudioNode, t: number) {
  let tt = t;
  const n = 14;
  for (let i = 0; i < n; i++) {
    e.noise(out, tt, { dur: 0.006, gain: 0.08, type: 'bandpass', freq: 3400 + i * 60, q: 6 });
    tt += 0.022 - i * 0.0006;
  }
}

export function medkit(e: E, out: AudioNode, t: number) {
  chargePlace(e, out, t);
  e.noise(out, t + 0.45, { dur: 0.3, gain: 0.04, type: 'bandpass', freq: 5000, q: 1, attack: 0.05 }); // wrapper
}

export function optiwand(e: E, out: AudioNode, t: number) {
  e.tone(out, t, { f: 820, fEnd: 1240, dur: 0.32, gain: 0.018, type: 'sawtooth', shape: 'lin' });
  e.noise(out, t, { dur: 0.05, gain: 0.04, type: 'bandpass', freq: 2200, q: 3 });
}

// ---------------------------------------------------------------- tinnitus

/** High sine ringing (flashbang). Caller handles the world duck. */
export function ringing(e: E, out: AudioNode, t: number, dur = 4, strength = 1) {
  for (const [f, a] of [[3720, 0.07], [3731, 0.05], [7450, 0.012]] as const) {
    const o = e.ctx.createOscillator();
    o.frequency.value = f;
    const g = gain(e.ctx, 0);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(a * strength, t + 0.04);
    g.gain.setValueAtTime(a * strength, t + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
}

// ---------------------------------------------------------------- heart / ticks

export function heartbeat(e: E, out: AudioNode, t: number, g = 1) {
  e.tone(out, t, { f: 58, fEnd: 44, dur: 0.14, gain: 0.5 * g });
  e.noise(out, t, { dur: 0.06, gain: 0.12 * g, type: 'lowpass', freq: 160, buf: e.brown });
  e.tone(out, t + 0.16, { f: 50, fEnd: 40, dur: 0.12, gain: 0.32 * g });
}

export function clockTick(e: E, out: AudioNode, t: number, g = 1) {
  e.noise(out, t, { dur: 0.008, gain: 0.12 * g, type: 'bandpass', freq: 3000, q: 6 });
  e.tone(out, t, { f: 1650, dur: 0.03, gain: 0.03 * g, type: 'triangle' });
}

// ---------------------------------------------------------------- radio / ui

export function radioSquelch(e: E, out: AudioNode, t: number) {
  e.noise(out, t, { dur: 0.02, gain: 0.12, type: 'bandpass', freq: 2200, q: 2 });
  e.noise(out, t + 0.02, { dur: 0.12, gain: 0.05, type: 'bandpass', freq: 1800, q: 1.2, shape: 'lin' });
  e.noise(out, t + 0.32, { dur: 0.015, gain: 0.08, type: 'bandpass', freq: 2600, q: 3 });
}

export function uiHover(e: E, out: AudioNode, t: number) {
  e.tone(out, t, { f: 2900, dur: 0.012, gain: 0.012, type: 'triangle' });
}

export function uiClick(e: E, out: AudioNode, t: number) {
  e.noise(out, t, { dur: 0.012, gain: 0.07, type: 'bandpass', freq: 2300, q: 3 });
  e.tone(out, t, { f: 820, dur: 0.03, gain: 0.025, type: 'triangle' });
}

export function lossSting(e: E, out: AudioNode, t: number) {
  e.tone(out, t, { f: 55, fEnd: 40, dur: 3.5, gain: 0.25, attack: 0.3 });
  e.noise(out, t, { dur: 3, gain: 0.1, type: 'lowpass', freq: 160, buf: e.brown, attack: 0.4 });
}
