/**
 * Selectable Taiwan Squad (維安特勤隊) soldiers & customizable pre-mission loadouts.
 * Persisted to localStorage (`ts.loadout`) and applied by PlayerSystem on deploy/restart.
 */
import type { SoldierHandsTheme } from './WeaponModels';
import type { PrimaryWeaponId, SecondaryWeaponId } from './Weapons';

export type SoldierId = 'vanguard' | 'ghost' | 'breacher' | 'overwatch';

export interface SoldierDef {
  id: SoldierId;
  callsignZh: string;
  callsignEn: string;
  nameZh: string;
  roleZh: string;
  roleEn: string;
  perkZh: string;
  perkEn: string;
  /** Relative path under public/ for the 3D preview model. */
  modelUrl: string;
  /** Uniform tint applied in 3D preview (hex) and first-person body. */
  previewTint: number;
  accentColor: string;
  /** First-person arms, cuffs, gloves, camo pattern, and wrist watch matching the soldier model. */
  handsTheme: SoldierHandsTheme;
  /** Gameplay modifiers. */
  maxHp: number;
  speedMult: number;
  recoilMult: number;
  reloadMult: number;
  adsMult: number;
  stealthMult: number; // < 1 = quieter & harder to see
  lockpickTime: number; // seconds
  /** Signature default loadout. */
  defaultLoadout: {
    primary: PrimaryWeaponId;
    secondary: SecondaryWeaponId;
    flashbang: number;
    breachCharge: number;
    medkit: number;
  };
  /** UI stat bars (1..10). */
  stats: { armor: number; speed: number; stealth: number; handling: number };
}

export const SOLDIER_IDS: SoldierId[] = ['vanguard', 'ghost', 'breacher', 'overwatch'];

export const SOLDIERS: Record<SoldierId, SoldierDef> = {
  vanguard: {
    id: 'vanguard',
    callsignZh: '先鋒',
    callsignEn: 'VANGUARD',
    nameZh: '許承恩',
    roleZh: '突擊尖兵',
    roleEn: 'Pointman · Assault',
    perkZh: '換彈速度 +20% · 開鏡 +15% · 護甲 110',
    perkEn: '+20% reload speed · +15% ADS · 110 HP',
    modelUrl: 'assets/characters/operator.glb',
    previewTint: 0x9fb4cc,
    accentColor: '#5fa4e6',
    handsTheme: {
      pattern: 'swat',
      sleeveHex: 0x2c3746,
      cuffHex: 0x1d242e,
      gloveHex: 0x25282c,
      knuckleHex: 0x14171c,
      accentHex: 0x5fa4e6,
    },
    maxHp: 110,
    speedMult: 1.0,
    recoilMult: 0.95,
    reloadMult: 0.8,
    adsMult: 0.85,
    stealthMult: 1.0,
    lockpickTime: 3.8,
    defaultLoadout: { primary: 'carbine', secondary: 'pistol', flashbang: 2, breachCharge: 1, medkit: 1 },
    stats: { armor: 7, speed: 7, stealth: 6, handling: 9 },
  },
  ghost: {
    id: 'ghost',
    callsignZh: '幽靈',
    callsignEn: 'GHOST',
    nameZh: '陳志豪',
    roleZh: '潛行偵察',
    roleEn: 'Recon · Stealth',
    perkZh: '腳步與可見度 -22% · 快速開鎖 (2.6s) · 移速 +10%',
    perkEn: '-22% noise & visibility · Fast lockpick (2.6s) · +10% speed',
    modelUrl: 'assets/characters/operator.glb',
    previewTint: 0x76899e,
    accentColor: '#48c78e',
    handsTheme: {
      pattern: 'stealth',
      sleeveHex: 0x191e26,
      cuffHex: 0x12161c,
      gloveHex: 0x181a1d,
      knuckleHex: 0x0d1012,
      accentHex: 0x48c78e,
    },
    maxHp: 95,
    speedMult: 1.1,
    recoilMult: 1.0,
    reloadMult: 0.95,
    adsMult: 0.9,
    stealthMult: 0.78,
    lockpickTime: 2.6,
    defaultLoadout: { primary: 'smg', secondary: 'pistol', flashbang: 2, breachCharge: 1, medkit: 1 },
    stats: { armor: 5, speed: 9, stealth: 10, handling: 7 },
  },
  breacher: {
    id: 'breacher',
    callsignZh: '破城',
    callsignEn: 'BREACHER',
    nameZh: '林冠宇',
    roleZh: '重裝破門手',
    roleEn: 'Heavy · Breacher',
    perkZh: '重型防彈衣 (130 HP) · 後座力 -18% · 額外爆破配額',
    perkEn: 'Heavy armor (130 HP) · -18% recoil · Extra breach gear',
    modelUrl: 'assets/characters/soldier.glb',
    previewTint: 0xb8c4a4,
    accentColor: '#e08b3e',
    handsTheme: {
      pattern: 'camo',
      sleeveHex: 0x8f9974,
      cuffHex: 0x4a503a,
      gloveHex: 0x6b5842,
      knuckleHex: 0x2d261e,
      accentHex: 0xe08b3e,
    },
    maxHp: 130,
    speedMult: 0.95,
    recoilMult: 0.82,
    reloadMult: 1.0,
    adsMult: 1.0,
    stealthMult: 1.08,
    lockpickTime: 4.2,
    defaultLoadout: { primary: 'shotgun', secondary: 'pistol_heavy', flashbang: 1, breachCharge: 2, medkit: 1 },
    stats: { armor: 10, speed: 6, stealth: 4, handling: 8 },
  },
  overwatch: {
    id: 'overwatch',
    callsignZh: '鷹眼',
    callsignEn: 'OVERWATCH',
    nameZh: '蔡明軒',
    roleZh: '精準射手',
    roleEn: 'Marksman · Support',
    perkZh: '穩定射擊 (後座力 -25%) · 開鏡 +20% · 移速 +5%',
    perkEn: '-25% recoil · +20% ADS speed · +5% movement speed',
    modelUrl: 'assets/characters/soldier.glb',
    previewTint: 0x9aa8b4,
    accentColor: '#c9a24b',
    handsTheme: {
      pattern: 'urban',
      sleeveHex: 0x7e8a94,
      cuffHex: 0x3b4249,
      gloveHex: 0x4e463a,
      knuckleHex: 0x24211c,
      accentHex: 0xc9a24b,
    },
    maxHp: 100,
    speedMult: 1.05,
    recoilMult: 0.75,
    reloadMult: 0.92,
    adsMult: 0.8,
    stealthMult: 0.92,
    lockpickTime: 3.6,
    defaultLoadout: { primary: 'dmr', secondary: 'machine_pistol', flashbang: 1, breachCharge: 1, medkit: 2 },
    stats: { armor: 6, speed: 8, stealth: 7, handling: 10 },
  },
};

export interface LoadoutConfig {
  soldier: SoldierId;
  primary: PrimaryWeaponId;
  secondary: SecondaryWeaponId;
  flashbang: number;
  breachCharge: number;
  medkit: number;
}

export const GEAR_BUDGET = 4;

export function defaultLoadoutFor(soldier: SoldierId): LoadoutConfig {
  const s = SOLDIERS[soldier] ?? SOLDIERS.vanguard;
  return {
    soldier: s.id,
    primary: s.defaultLoadout.primary,
    secondary: s.defaultLoadout.secondary,
    flashbang: s.defaultLoadout.flashbang,
    breachCharge: s.defaultLoadout.breachCharge,
    medkit: s.defaultLoadout.medkit,
  };
}

export function sanitizeLoadout(raw: Partial<LoadoutConfig> | null | undefined): LoadoutConfig {
  const soldier: SoldierId = raw?.soldier && raw.soldier in SOLDIERS ? raw.soldier : 'vanguard';
  const base = defaultLoadoutFor(soldier);
  const primary: PrimaryWeaponId =
    raw?.primary === 'carbine' || raw?.primary === 'smg' || raw?.primary === 'shotgun' || raw?.primary === 'dmr' || raw?.primary === 'minigun'
      ? raw.primary
      : base.primary;
  const secondary: SecondaryWeaponId =
    raw?.secondary === 'pistol' || raw?.secondary === 'pistol_heavy' || raw?.secondary === 'machine_pistol'
      ? raw.secondary
      : base.secondary;
  let flashbang = clampInt(raw?.flashbang, 0, 3, base.flashbang);
  let breachCharge = clampInt(raw?.breachCharge, 0, 3, base.breachCharge);
  let medkit = clampInt(raw?.medkit, 0, 2, base.medkit);
  // Enforce tactical gear budget (4 slots total)
  while (flashbang + breachCharge + medkit > GEAR_BUDGET) {
    if (flashbang > 0) flashbang--;
    else if (breachCharge > 0) breachCharge--;
    else if (medkit > 0) medkit--;
  }
  return { soldier, primary, secondary, flashbang, breachCharge, medkit };
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.round(v)));
}

const STORAGE_KEY = 'ts.loadout';

export function loadSavedLoadout(): LoadoutConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultLoadoutFor('vanguard');
    return sanitizeLoadout(JSON.parse(raw) as Partial<LoadoutConfig>);
  } catch {
    return defaultLoadoutFor('vanguard');
  }
}

export function saveLoadout(cfg: LoadoutConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* ignore storage errors */
  }
}
