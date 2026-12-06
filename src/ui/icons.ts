/** Inline line-art SVG icons (stroke = currentColor). 24×24 viewBox. */
const svg = (body: string, vb = '0 0 24 24') =>
  `<svg viewBox="${vb}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS: Record<string, string> = {
  flashbang: svg('<rect x="8" y="7" width="8" height="13" rx="2"/><path d="M10 7V4h4v3M14 4l3-1.5M12 11v5"/>'),
  breachCharge: svg('<rect x="4" y="8" width="16" height="8" rx="1"/><path d="M8 8v8M16 8v8M12 8V5l3-2"/><circle cx="12" cy="12" r="1.2"/>'),
  lockpick: svg('<path d="M4 20l9-9"/><path d="M13 11l2-1 1-2 3-1M13 11l1 2-1 2"/><circle cx="5" cy="19" r="1.5"/>'),
  optiwand: svg('<path d="M3 20h9a4 4 0 0 0 4-4V8"/><circle cx="16" cy="6" r="2.2"/><path d="M18 6h3"/>'),
  zipties: svg('<path d="M6 7a5 5 0 1 0 6 0"/><path d="M12 7a5 5 0 1 0 6 0"/><path d="M9 3v4M15 3v4"/>'),
  medkit: svg('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V4h6v3M12 10v7M8.5 13.5h7"/>'),
  stand: svg('<circle cx="12" cy="4" r="2"/><path d="M12 6v8M12 14l-3 7M12 14l3 7M12 8l-4 4M12 8l4 3"/>'),
  crouch: svg('<circle cx="11" cy="8" r="2"/><path d="M11 10l1 6M12 16l-4 1 1 4M12 16l4 0 0 5M11 12l-4 2M11 12l5-1"/>'),
  prone: svg('<circle cx="4" cy="15" r="2"/><path d="M6 16h10l6 2M9 16l3-3"/>'),
  hostage: svg('<circle cx="12" cy="7" r="3"/><path d="M6 21v-3a6 6 0 0 1 12 0v3"/>'),
  enemy: svg('<path d="M12 3l9 16H3z"/>'),
  leanL: svg('<path d="M15 5l-6 7 6 7"/>'),
  leanR: svg('<path d="M9 5l6 7-6 7"/>'),
};

export const GEAR_ORDER = ['flashbang', 'breachCharge', 'lockpick', 'optiwand', 'zipties', 'medkit'] as const;

export const GEAR_INFO: Record<string, { zh: string; en: string; key: string }> = {
  flashbang: { zh: '閃光彈', en: 'Flash', key: '3' },
  breachCharge: { zh: '破門炸藥', en: 'Breach', key: '4' },
  lockpick: { zh: '開鎖工具', en: 'Pick', key: '5' },
  optiwand: { zh: '門縫鏡', en: 'Wand', key: '' },
  zipties: { zh: '束帶', en: 'Ties', key: '' },
  medkit: { zh: '急救包', en: 'Med', key: '' },
};
