/**
 * Briefing (state 'briefing'): two-tab pre-mission workspace:
 *   1. Mission & Entry: schematic floor plan + intel + entry picker A–D
 *   2. Soldier & Loadout: live 3D GitHub soldier turntable preview, 4 selectable
 *      operators, 4 primary & 3 secondary weapons, and customizable tactical gear.
 */
import { Box3, Vector3, type Mesh } from 'three';
import type { Game } from '../../core/Game';
import {
  defaultLoadoutFor,
  GEAR_BUDGET,
  loadSavedLoadout,
  saveLoadout,
  SOLDIER_IDS,
  SOLDIERS,
  type LoadoutConfig,
  type SoldierId,
} from '../../player/Loadout';
import { PRIMARY_WEAPONS, SECONDARY_WEAPONS, WEAPONS, type PrimaryWeaponId, type SecondaryWeaponId } from '../../player/Weapons';
import type { EntryId, EntryPoint, LevelData } from '../../types';
import { bi, h } from '../dom';
import { settings } from '../settings';
import { SoldierPreview } from './SoldierPreview';

/** Storey height (m) used by the level: 1F y0, 2F y3, 3F y6, 4F y9, roof y12. */
export const FLOOR_H = 3.0;
const FLOORS = [
  { id: '1F', zh: '一樓' },
  { id: '2F', zh: '二樓' },
  { id: '3F', zh: '三樓' },
  { id: '4F', zh: '四樓' },
  { id: 'RF', zh: '屋頂' },
] as const;
const HOSTAGE_FLOOR = 3; // 4F per intel

interface EntryInfo {
  zh: string;
  en: string;
  tagZh: string;
  tagEn: string;
  noteZh: string;
  noteEn: string;
  speed: number;
  stealth: number;
  risk: number;
}

export const ENTRY_INFO: Record<EntryId, EntryInfo> = {
  A: {
    zh: '便利商店後門', en: 'Store back room', tagZh: '快速 · 照明', tagEn: 'FAST · LIT',
    noteZh: '最快抵達樓梯間，但後巷燈光明亮，容易被發現。',
    noteEn: 'Quickest path to the stairwell. Brightly lit — easy to be spotted.',
    speed: 3, stealth: 1, risk: 2,
  },
  B: {
    zh: '鐵門', en: 'Iron gate', tagZh: '安靜 · 開鎖', tagEn: 'SILENT · LOCKPICK',
    noteZh: '開鎖安靜但耗時，開鎖期間暴露在巷內。',
    noteEn: 'Silent lockpick, but slow — you are exposed in the lane while picking.',
    speed: 1, stealth: 3, risk: 2,
  },
  C: {
    zh: '廚房門', en: 'Kitchen door', tagZh: '致命爆破 · 響亮', tagEn: 'LETHAL BREACH · LOUD',
    noteZh: '破門炸藥瞬間炸開門板並擊殺門後敵人，但必定觸發警報。',
    noteEn: 'Breach charge: blows open the door and kills hostiles behind it — guarantees the alarm.',
    speed: 3, stealth: 0, risk: 3,
  },
  D: {
    zh: '屋頂木板', en: 'Rooftop plank', tagZh: '由上而下 · 木板', tagEn: 'ROOFTOP · PLANK',
    noteZh: '從鄰棟屋頂走木板過去，由上而下直達人質樓層。屋頂有一名瞭望哨。',
    noteEn: 'Cross a plank from the next roof; top-down to the hostage floor. One lookout on the roof.',
    speed: 2, stealth: 2, risk: 3,
  },
};

const ENTRY_IDS: EntryId[] = ['A', 'B', 'C', 'D'];

export function entryFloor(e: Pick<EntryPoint, 'id' | 'pos'>): number {
  if (e.id === 'D') return 4;
  return Math.max(0, Math.min(4, Math.floor((e.pos.y + 0.5) / FLOOR_H)));
}

interface Shape {
  x: number; z: number; w: number; d: number; kind: 'wall' | 'slab' | 'solid';
}

type BriefTab = 'mission' | 'loadout';

export class Briefing {
  readonly el: HTMLElement;
  private game: Game;
  private selected: EntryId = settings.entry;
  private loadout: LoadoutConfig = loadSavedLoadout();
  private activeTab: BriefTab = 'mission';
  private floor = 0;

  private tabBtns!: Record<BriefTab, HTMLButtonElement>;
  private missionView!: HTMLElement;
  private loadoutView!: HTMLElement;
  private svg!: SVGSVGElement;
  private tabs: HTMLButtonElement[] = [];
  private cards = new Map<EntryId, HTMLElement>();
  private deployBtns: HTMLButtonElement[] = [];
  private hostilesEl!: HTMLElement;
  private loadoutSummaryEl!: HTMLElement;

  // Loadout UI refs
  private preview!: SoldierPreview;
  private previewWeaponTag!: HTMLElement;
  private previewedWeapon: PrimaryWeaponId | SecondaryWeaponId = this.loadout.primary;
  private soldierCards = new Map<SoldierId, HTMLButtonElement>();
  private primaryCards = new Map<PrimaryWeaponId, HTMLButtonElement>();
  private secondaryCards = new Map<SecondaryWeaponId, HTMLButtonElement>();
  private dossierName!: HTMLElement;
  private dossierRole!: HTMLElement;
  private dossierPerk!: HTMLElement;
  private dossierStats!: HTMLElement;
  private gearBudgetEl!: HTMLElement;
  private gearCountEls!: Record<'flashbang' | 'breachCharge' | 'medkit', HTMLElement>;

  private shapesByFloor: Shape[][] = [[], [], [], [], []];
  private bounds = { minX: -20, maxX: 20, minZ: -20, maxZ: 20 };
  private builtFor: LevelData | null = null;

  constructor(game: Game, private onDeploy: (entry: EntryId) => void, private onBack: () => void) {
    this.game = game;
    this.el = h('section', { class: 'screen', id: 'briefing' });
    this.preview = new SoldierPreview(game);
    this.build();
    window.addEventListener('resize', () => {
      if (this.el.classList.contains('visible')) {
        this.draw();
        this.preview.resize();
      }
    });
  }

  private build() {
    const tabMission = h('button', { class: 'brief-tab on', 'data-tab': 'mission' }, h('b', { text: '01' }), h('span', { text: '任務簡報 MISSION' })) as HTMLButtonElement;
    const tabLoadout = h('button', { class: 'brief-tab', 'data-tab': 'loadout' }, h('b', { text: '02' }), h('span', { text: '幹員與裝備 LOADOUT' })) as HTMLButtonElement;
    tabMission.addEventListener('click', () => this.setTab('mission'));
    tabLoadout.addEventListener('click', () => this.setTab('loadout'));
    this.tabBtns = { mission: tabMission, loadout: tabLoadout };

    const head = h(
      'header',
      { class: 'brief-head' },
      h('div', { class: 'brief-title' }, h('span', { class: 'kicker', text: '任務簡報 · MISSION BRIEFING' }), h('h1', { text: '巷弄突擊 · LANE 101' })),
      h('nav', { class: 'brief-tabs' }, tabMission, tabLoadout),
      h(
        'dl',
        { class: 'brief-meta' },
        h('div', null, h('dt', { text: '地點 LOCATION' }), h('dd', { text: '臺北市信義區 · 101巷' })),
        h('div', null, h('dt', { text: '時間 TIME' }), h('dd', { text: '02:40 · 夜 NIGHT' })),
      ),
    );

    this.missionView = this.buildMissionView();
    this.loadoutView = this.buildLoadoutView();
    this.el.append(head, this.missionView, this.loadoutView);
    this.setTab('mission');
    this.syncLoadoutUI();
  }

  private buildMissionView(): HTMLElement {
    // --- map column
    const tabs = h('nav', { class: 'floor-tabs' });
    FLOORS.forEach((f, i) => {
      const b = h('button', { class: 'floor-tab', 'data-floor': i }, h('b', { text: f.id }), h('span', { text: f.zh }), h('i', { class: 'badges' }));
      b.addEventListener('click', () => this.setFloor(i));
      tabs.append(b);
      this.tabs.push(b);
    });
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'plan');
    const legend = h(
      'div',
      { class: 'plan-legend' },
      h('span', { class: 'lg lg-entry' }, '入口 Entry'),
      h('span', { class: 'lg lg-hostage' }, '人質（情報）Hostage (intel)'),
      h('span', { class: 'lg lg-ins' }, '滲透點 Insertion'),
    );
    const mapCol = h('div', { class: 'panel map-panel' }, h('div', { class: 'panel-label' }, bi('平面圖', 'Floor plan', 'bi')), tabs, h('div', { class: 'plan-wrap' }, this.svg), legend);

    // --- right column
    const intel = h('div', { class: 'panel intel' });
    this.hostilesEl = h('b', { class: 'big', text: '~7' });
    intel.append(
      h('div', { class: 'panel-label' }, bi('情報', 'Intel', 'bi')),
      h(
        'div',
        { class: 'intel-grid' },
        h('div', null, h('span', { class: 'k', text: '目標 OBJECTIVE' }), h('span', { class: 'v', text: '救出人質並撤離' }), h('span', { class: 'v en', text: 'Rescue & extract' })),
        h('div', null, h('span', { class: 'k', text: '敵方 HOSTILES' }), this.hostilesEl, h('span', { class: 'v en', text: 'armed · est.' })),
        h('div', null, h('span', { class: 'k', text: '人質 HOSTAGE' }), h('b', { class: 'big', text: '4F' }), h('span', { class: 'v en', text: 'last known' })),
      ),
      h('p', { class: 'warn' }, h('b', { text: '警告 ' }), '觸發警報後敵方將全面圍攻，流彈也可能傷及人質。', h('br'), h('span', { class: 'en', text: 'If the alarm is raised, hostiles converge on you and stray fire can kill the hostage.' })),
    );

    const entries = h('div', { class: 'panel entries' }, h('div', { class: 'panel-label' }, bi('選擇入口', 'Choose entry', 'bi')));
    for (const id of ENTRY_IDS) {
      const info = ENTRY_INFO[id];
      const meter = (zh: string, en: string, v: number, danger = false) =>
        h('div', { class: 'meter' + (danger ? ' danger' : '') }, h('span', { text: `${zh} ${en}` }), h('i', null, ...[0, 1, 2].map((i) => h('u', { class: i < v ? 'on' : '' }))));
      const card = h(
        'button',
        { class: 'entry-card', 'data-entry': id },
        h('span', { class: 'entry-id', text: id }),
        h(
          'span',
          { class: 'entry-body' },
          h('span', { class: 'entry-name' }, h('b', { text: info.zh }), h('span', { text: info.en })),
          h('span', { class: 'entry-tag', text: `${info.tagZh} · ${info.tagEn}` }),
          h('span', { class: 'entry-note', text: info.noteEn }),
        ),
        h('span', { class: 'entry-meters' }, meter('速', 'SPD', info.speed), meter('隱', 'STL', info.stealth), meter('險', 'RSK', info.risk, true)),
      );
      card.title = info.noteZh;
      card.addEventListener('click', () => this.select(id, true));
      card.addEventListener('dblclick', () => this.deploy());
      entries.append(card);
      this.cards.set(id, card);
    }

    // Quick loadout bar linking to tab 2
    this.loadoutSummaryEl = h('button', { class: 'panel loadout-summary-bar' });
    this.loadoutSummaryEl.addEventListener('click', () => this.setTab('loadout'));

    const deployBtn = h('button', { class: 'btn primary deploy', id: 'deploy-btn' }) as HTMLButtonElement;
    deployBtn.addEventListener('click', () => this.deploy());
    this.deployBtns.push(deployBtn);
    const back = h('button', { class: 'btn ghost' }, bi('返回', 'Back'));
    back.addEventListener('click', () => this.onBack());
    const actions = h('div', { class: 'brief-actions' }, back, deployBtn);

    const right = h('div', { class: 'brief-right' }, intel, entries, this.loadoutSummaryEl, actions);
    return h('div', { class: 'brief-body' }, mapCol, right);
  }

  private buildLoadoutView(): HTMLElement {
    // --- Left: 3D Soldier Turntable + Dossier
    this.dossierName = h('h2', { class: 'dossier-name' });
    this.dossierRole = h('span', { class: 'dossier-role' });
    this.dossierPerk = h('p', { class: 'dossier-perk' });
    this.dossierStats = h('div', { class: 'dossier-stats' });
    this.previewWeaponTag = h('span', { class: 'preview-wpn-tag' });

    const previewCol = h(
      'div',
      { class: 'panel soldier-preview-panel' },
      h('div', { class: 'panel-label' }, bi('幹員與武器檢視', 'Operator & weapon preview', 'bi'), h('span', { class: 'preview-hint', text: '拖曳旋轉 · DRAG TO ORBIT' })),
      h('div', { class: 'soldier-stage' }, this.preview.canvas, this.previewWeaponTag),
      h(
        'div',
        { class: 'soldier-dossier' },
        h('div', { class: 'dossier-head' }, this.dossierName, this.dossierRole),
        this.dossierPerk,
        this.dossierStats,
      ),
    );

    // --- Right: Soldier picker, Primary, Secondary, Tactical Gear
    const soldierGrid = h('div', { class: 'lo-grid lo-grid-4' });
    for (const id of SOLDIER_IDS) {
      const s = SOLDIERS[id];
      const btn = h(
        'button',
        { class: 'lo-card soldier-card', 'data-soldier': id },
        h('span', { class: 'lo-badge', style: `background:${s.accentColor}` }),
        h('b', { text: `${s.callsignZh} ${s.callsignEn}` }),
        h('span', { class: 'lo-sub', text: `${s.nameZh} · ${s.roleZh}` }),
        h('span', { class: 'lo-tag', text: `HP ${s.maxHp}` }),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => this.pickSoldier(id));
      soldierGrid.append(btn);
      this.soldierCards.set(id, btn);
    }
    const soldierPanel = h('div', { class: 'panel lo-section' }, h('div', { class: 'panel-label' }, bi('選擇幹員', 'Select operator', 'bi')), soldierGrid);

    // Primary weapons
    const primaryGrid = h('div', { class: 'lo-grid lo-grid-2' });
    for (const id of PRIMARY_WEAPONS) {
      const w = WEAPONS[id];
      const btn = h(
        'button',
        { class: 'lo-card wpn-card', 'data-primary': id },
        h('div', { class: 'wpn-card-top' }, h('b', { text: w.label }), h('span', { class: 'lo-tag', text: w.suppressed ? 'SILENCED' : `${w.magSize} RND` })),
        h('span', { class: 'lo-sub', text: `${w.enName} · ${w.tag}` }),
        this.miniWeaponBars(w.stats),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        this.previewedWeapon = id;
        this.updateLoadout({ primary: id });
        this.preview.setWeapon(id);
      });
      primaryGrid.append(btn);
      this.primaryCards.set(id, btn);
    }
    const primaryPanel = h('div', { class: 'panel lo-section' }, h('div', { class: 'panel-label' }, bi('主武器 [2]', 'Primary weapon [2]', 'bi')), primaryGrid);

    // Secondary weapons
    const secondaryGrid = h('div', { class: 'lo-grid lo-grid-3' });
    for (const id of SECONDARY_WEAPONS) {
      const w = WEAPONS[id];
      const btn = h(
        'button',
        { class: 'lo-card wpn-card', 'data-secondary': id },
        h('div', { class: 'wpn-card-top' }, h('b', { text: w.label }), h('span', { class: 'lo-tag', text: w.suppressed ? 'SILENCED' : `${w.magSize} RND` })),
        h('span', { class: 'lo-sub', text: w.enName }),
        this.miniWeaponBars(w.stats),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        this.previewedWeapon = id;
        this.updateLoadout({ secondary: id });
        this.preview.setWeapon(id);
      });
      secondaryGrid.append(btn);
      this.secondaryCards.set(id, btn);
    }
    const secondaryPanel = h('div', { class: 'panel lo-section' }, h('div', { class: 'panel-label' }, bi('副武器 [1]', 'Secondary weapon [1]', 'bi')), secondaryGrid);

    // Tactical Gear budget customizer
    this.gearBudgetEl = h('span', { class: 'gear-budget' });
    const resetPresetBtn = h('button', { class: 'btn-mini', text: '重設預設 Reset Preset' });
    resetPresetBtn.addEventListener('click', () => {
      this.loadout = defaultLoadoutFor(this.loadout.soldier);
      this.commitLoadout();
    });
    const gearRows = h('div', { class: 'gear-custom-grid' });
    this.gearCountEls = {} as Record<'flashbang' | 'breachCharge' | 'medkit', HTMLElement>;
    const gearSpecs: { key: 'flashbang' | 'breachCharge' | 'medkit'; zh: string; en: string; max: number }[] = [
      { key: 'flashbang', zh: '閃光彈', en: 'Flashbang [3]', max: 3 },
      { key: 'breachCharge', zh: '破門炸藥', en: 'Breach Charge [4]', max: 3 },
      { key: 'medkit', zh: '急救包', en: 'Medkit [6 / H]', max: 2 },
    ];
    for (const g of gearSpecs) {
      const val = h('b', { class: 'gear-val', text: '0' });
      this.gearCountEls[g.key] = val;
      const minus = h('button', { class: 'step-btn', text: '−' });
      const plus = h('button', { class: 'step-btn', text: '+' });
      minus.addEventListener('click', () => this.adjustGear(g.key, -1, g.max));
      plus.addEventListener('click', () => this.adjustGear(g.key, +1, g.max));
      gearRows.append(
        h(
          'div',
          { class: 'gear-custom-item' },
          h('div', { class: 'gc-meta' }, h('b', { text: g.zh }), h('span', { text: g.en })),
          h('div', { class: 'gc-ctrl' }, minus, val, plus),
        ),
      );
    }
    const gearPanel = h(
      'div',
      { class: 'panel lo-section' },
      h('div', { class: 'panel-label' }, bi('戰術裝備', 'Tactical gear', 'bi'), this.gearBudgetEl, resetPresetBtn),
      gearRows,
    );

    const deployBtn = h('button', { class: 'btn primary deploy' }) as HTMLButtonElement;
    deployBtn.addEventListener('click', () => this.deploy());
    this.deployBtns.push(deployBtn);
    const toMap = h('button', { class: 'btn ghost' }, bi('返回簡報', 'Mission Map'));
    toMap.addEventListener('click', () => this.setTab('mission'));
    const actions = h('div', { class: 'brief-actions' }, toMap, deployBtn);

    const right = h('div', { class: 'brief-right lo-right' }, soldierPanel, primaryPanel, secondaryPanel, gearPanel, actions);
    return h('div', { class: 'brief-body loadout-body' }, previewCol, right);
  }

  private miniWeaponBars(stats: { dmg: number; rof: number; acc: number; stealth: number }): HTMLElement {
    const bar = (lbl: string, v: number) =>
      h('div', { class: 'wbar' }, h('span', { text: lbl }), h('i', null, h('u', { style: `width:${v * 10}%` })));
    return h('div', { class: 'wpn-bars' }, bar('DMG', stats.dmg), bar('ACC', stats.acc), bar('STL', stats.stealth));
  }

  private setTab(tab: BriefTab) {
    this.activeTab = tab;
    this.tabBtns.mission.classList.toggle('on', tab === 'mission');
    this.tabBtns.loadout.classList.toggle('on', tab === 'loadout');
    this.missionView.hidden = tab !== 'mission';
    this.loadoutView.hidden = tab !== 'loadout';
    if (tab === 'loadout') {
      this.preview.start();
      this.preview.resize();
      void this.preview.setSoldier(SOLDIERS[this.loadout.soldier]);
      this.preview.setWeapon(this.previewedWeapon);
    } else {
      this.preview.stop();
      this.draw();
    }
  }

  private pickSoldier(id: SoldierId) {
    this.loadout = defaultLoadoutFor(id);
    this.previewedWeapon = this.loadout.primary;
    this.commitLoadout();
    void this.preview.setSoldier(SOLDIERS[id]);
    this.preview.setWeapon(this.previewedWeapon);
  }

  private updateLoadout(patch: Partial<LoadoutConfig>) {
    this.loadout = { ...this.loadout, ...patch };
    this.commitLoadout();
  }

  private adjustGear(key: 'flashbang' | 'breachCharge' | 'medkit', delta: number, max: number) {
    const cur = this.loadout[key];
    const used = this.loadout.flashbang + this.loadout.breachCharge + this.loadout.medkit;
    if (delta > 0 && (cur >= max || used >= GEAR_BUDGET)) return;
    if (delta < 0 && cur <= 0) return;
    this.loadout = { ...this.loadout, [key]: cur + delta };
    this.commitLoadout();
  }

  private commitLoadout() {
    saveLoadout(this.loadout);
    this.game.events.emit('loadoutChanged', { ...this.loadout });
    this.syncLoadoutUI();
  }

  private syncLoadoutUI() {
    const s = SOLDIERS[this.loadout.soldier];
    const p = WEAPONS[this.loadout.primary];
    const sec = WEAPONS[this.loadout.secondary];
    const shown = WEAPONS[this.previewedWeapon] ?? p;
    this.previewWeaponTag.textContent = `${shown.label} · ${shown.enName}`;

    for (const [id, el] of this.soldierCards) el.classList.toggle('on', id === this.loadout.soldier);
    for (const [id, el] of this.primaryCards) el.classList.toggle('on', id === this.loadout.primary);
    for (const [id, el] of this.secondaryCards) el.classList.toggle('on', id === this.loadout.secondary);

    this.dossierName.textContent = `${s.callsignZh} ${s.callsignEn} · ${s.nameZh}`;
    this.dossierRole.textContent = `${s.roleZh} · ${s.roleEn}`;
    this.dossierPerk.replaceChildren(h('span', { text: s.perkZh }), h('br'), h('span', { class: 'en', text: s.perkEn }));
    const statRow = (zh: string, en: string, v: number) =>
      h('div', { class: 'dstat' }, h('span', { text: `${zh} ${en}` }), h('i', null, h('u', { style: `width:${v * 10}%;background:${s.accentColor}` })), h('b', { text: String(v) }));
    this.dossierStats.replaceChildren(
      statRow('護甲', 'ARMOR', s.stats.armor),
      statRow('機動', 'SPEED', s.stats.speed),
      statRow('隱密', 'STEALTH', s.stats.stealth),
      statRow('操控', 'HANDLING', s.stats.handling),
    );

    const used = this.loadout.flashbang + this.loadout.breachCharge + this.loadout.medkit;
    this.gearBudgetEl.textContent = `配額 SLOTS ${used}/${GEAR_BUDGET} (+開鎖器 Lockpick)`;
    this.gearCountEls.flashbang.textContent = String(this.loadout.flashbang);
    this.gearCountEls.breachCharge.textContent = String(this.loadout.breachCharge);
    this.gearCountEls.medkit.textContent = String(this.loadout.medkit);

    // Summary bar on Mission tab
    this.loadoutSummaryEl.replaceChildren(
      h('span', { class: 'ls-k', text: '目前配置 ACTIVE LOADOUT' }),
      h('span', { class: 'ls-v', text: `${s.callsignZh} ${s.callsignEn}  ·  ${p.enName}  +  ${sec.enName}` }),
      h('span', { class: 'ls-cta', text: '自訂裝備 CUSTOMIZE →' }),
    );
  }

  /** Called when the screen is shown. */
  show() {
    const lvl = this.game.world.level;
    if (lvl && lvl !== this.builtFor) this.computePlan(lvl);
    const n = lvl?.enemySpawns?.length ?? 0;
    this.hostilesEl.textContent = `~${n >= 5 ? n : 7}`;
    this.syncLoadoutUI();
    this.select(this.selected, true);
    if (this.activeTab === 'loadout') {
      this.preview.start();
      void this.preview.setSoldier(SOLDIERS[this.loadout.soldier]);
      this.preview.setWeapon(this.previewedWeapon);
    }
  }

  /** Called when leaving the briefing screen. */
  hide() {
    this.preview.stop();
  }

  private deploy() {
    this.preview.stop();
    this.onDeploy(this.selected);
  }

  select(id: EntryId, jumpFloor = false) {
    this.selected = id;
    settings.setEntry(id);
    this.game.events.emit('entrySelected', { entry: id });
    for (const [k, c] of this.cards) c.classList.toggle('on', k === id);
    for (const btn of this.deployBtns) {
      btn.replaceChildren(h('span', { class: 'zh', text: `部署 · 入口 ${id}` }), h('span', { class: 'en', text: `Deploy — Entry ${id}` }));
    }
    if (jumpFloor) {
      const e = this.entry(id);
      this.floor = e ? entryFloor(e) : id === 'D' ? 4 : 0;
    }
    this.draw();
  }

  private setFloor(i: number) {
    this.floor = i;
    this.draw();
  }

  private entry(id: EntryId): EntryPoint | undefined {
    return this.game.world.level?.entries?.find((e) => e.id === id);
  }

  // ---------------------------------------------------------------- plan
  private computePlan(lvl: LevelData) {
    this.builtFor = lvl;
    this.shapesByFloor = [[], [], [], [], []];
    const pts: Vector3[] = [];
    try {
      for (const e of lvl.entries ?? []) pts.push(e.pos);
      for (const s of lvl.playerSpawns ?? []) pts.push(s.pos);
      for (const s of lvl.enemySpawns ?? []) pts.push(s.pos);
      for (const d of lvl.doors ?? []) pts.push(d.pos);
      if (lvl.hostagePos) pts.push(lvl.hostagePos);
    } catch {
      /* partial level data */
    }
    const box = new Box3();
    const seen = new Set<Mesh>();
    const meshes = [...(lvl.losBlockers ?? []), ...(lvl.navMeshSource ?? [])];
    const boxes: Box3[] = [];
    for (const m of meshes) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      try {
        m.updateWorldMatrix(true, false);
        box.setFromObject(m);
        if (box.isEmpty()) continue;
        const w = box.max.x - box.min.x;
        const d = box.max.z - box.min.z;
        if (w > 60 || d > 60) continue; // ground planes etc.
        boxes.push(box.clone());
      } catch {
        /* ignore */
      }
    }
    for (const b of boxes) {
      const w = b.max.x - b.min.x, d = b.max.z - b.min.z, ht = b.max.y - b.min.y;
      for (let f = 0; f < 5; f++) {
        const base = f * FLOOR_H;
        const cutLo = base + 0.3, cutHi = base + 2.0;
        let kind: Shape['kind'] | null = null;
        if (ht < 0.45 && b.max.y > base - 0.35 && b.max.y < base + 0.35) kind = 'slab';
        else if (b.max.y > cutLo && b.min.y < cutHi) kind = Math.min(w, d) < 0.6 ? 'wall' : 'solid';
        if (kind) this.shapesByFloor[f].push({ x: b.min.x, z: b.min.z, w, d, kind });
      }
      pts.push(b.min, b.max);
    }
    if (pts.length) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
      const pad = 4;
      this.bounds = { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
    }
    // floor badges
    this.tabs.forEach((t, i) => {
      const badges = t.querySelector('.badges')!;
      const ids = (lvl.entries ?? []).filter((e) => entryFloor(e) === i).map((e) => e.id);
      badges.textContent = [...ids, i === HOSTAGE_FLOOR ? '◆' : ''].filter(Boolean).join(' ');
    });
  }

  private draw() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = this.svg;
    const { minX, maxX, minZ, maxZ } = this.bounds;
    const box = svg.getBoundingClientRect();
    const PW = Math.max(200, box.width || 800), PH = Math.max(200, box.height || 500);
    const W = maxX - minX, D = maxZ - minZ;
    const k = Math.min(PW / W, PH / D);
    const ox = (PW - W * k) / 2, oz = (PH - D * k) / 2;
    svg.setAttribute('viewBox', `0 0 ${PW} ${PH}`);
    svg.replaceChildren();
    const el = (tag: string, attrs: Record<string, string | number>, parent: Element = svg) => {
      const e = document.createElementNS(NS, tag);
      for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, String(v));
      parent.append(e);
      return e;
    };
    const X = (x: number) => ox + (x - minX) * k;
    const Z = (z: number) => oz + (z - minZ) * k;

    const defs = el('defs', {});
    const pat = el('pattern', { id: 'grid1', x: ox, y: oz, width: k, height: k, patternUnits: 'userSpaceOnUse' }, defs);
    el('path', { d: `M ${k} 0 L 0 0 0 ${k}`, class: 'g-minor' }, pat);
    const pat5 = el('pattern', { id: 'grid5', x: ox, y: oz, width: k * 5, height: k * 5, patternUnits: 'userSpaceOnUse' }, defs);
    el('rect', { width: k * 5, height: k * 5, fill: 'url(#grid1)' }, pat5);
    el('path', { d: `M ${k * 5} 0 L 0 0 0 ${k * 5}`, class: 'g-major' }, pat5);
    el('rect', { width: PW, height: PH, fill: 'url(#grid5)' });

    const ghost = this.floor > 0 ? this.shapesByFloor[this.floor - 1] : [];
    for (const s of ghost) if (s.kind !== 'slab') el('rect', { x: X(s.x), y: Z(s.z), width: s.w * k, height: s.d * k, class: 'p-ghost' });
    const shapes = this.shapesByFloor[this.floor] ?? [];
    for (const s of shapes.filter((s) => s.kind === 'slab')) el('rect', { x: X(s.x), y: Z(s.z), width: s.w * k, height: s.d * k, class: 'p-slab' });
    for (const s of shapes.filter((s) => s.kind !== 'slab'))
      el('rect', { x: X(s.x), y: Z(s.z), width: Math.max(s.w * k, 2), height: Math.max(s.d * k, 2), class: s.kind === 'wall' ? 'p-wall' : 'p-solid' });

    const lvl = this.game.world.level;
    if (shapes.length < 3) {
      const t = el('text', { x: PW - 14, y: PH - 14, class: 'p-note', 'text-anchor': 'end' });
      t.textContent = '平面圖未確認 · PLAN UNCONFIRMED';
    }

    if (this.floor === 0 && lvl) {
      for (const s of lvl.playerSpawns ?? []) {
        if (!s.name.startsWith('lane')) continue;
        const g = el('g', { transform: `translate(${X(s.pos.x)} ${Z(s.pos.z)}) rotate(${(-s.yaw * 180) / Math.PI})`, class: 'p-ins' });
        el('path', { d: 'M0 -9 L6 6 L0 2 L-6 6 Z' }, g);
      }
    }

    if (this.floor === HOSTAGE_FLOOR && lvl?.hostagePos) {
      const hx = X(lvl.hostagePos.x), hz = Z(lvl.hostagePos.z);
      el('circle', { cx: hx, cy: hz, r: 3.5 * k, class: 'p-uncert' });
      el('circle', { cx: hx, cy: hz, r: 7, class: 'p-hostage' });
      const t = el('text', { x: hx + 12, y: hz - 10, class: 'p-label hostage' });
      t.textContent = '人質 HOSTAGE (intel)';
    }

    for (const e of lvl?.entries ?? []) {
      const f = entryFloor(e);
      const on = e.id === this.selected;
      const g = el('g', { transform: `translate(${X(e.pos.x)} ${Z(e.pos.z)})`, class: `p-entry${on ? ' on' : ''}${f !== this.floor ? ' off' : ''}`, 'data-entry': e.id });
      if (on && f === this.floor) el('circle', { r: 20, class: 'p-pulse' }, g);
      el('circle', { r: 11 }, g);
      const t = el('text', { y: 4.5, 'text-anchor': 'middle' }, g);
      t.textContent = e.id;
      if (f === this.floor) {
        const info = ENTRY_INFO[e.id];
        if (on) {
          const lab = el('text', { x: 0, y: -28, class: 'p-label', 'text-anchor': 'middle' }, g);
          lab.textContent = `${info.zh} ${info.en}`;
          const tag = el('text', { x: 0, y: 32, class: 'p-sub', 'text-anchor': 'middle' }, g);
          tag.textContent = info.tagEn;
        }
      } else {
        const lab = el('text', { x: 15, y: 4, class: 'p-sub' }, g);
        lab.textContent = FLOORS[f].id;
      }
      g.addEventListener('click', () => this.select(e.id, false));
    }

    const na = el('g', { transform: `translate(${PW - 28} 34)`, class: 'p-north' });
    el('path', { d: 'M0 -14 L6 6 L0 2 L-6 6 Z' }, na);
    const nt = el('text', { y: 20, 'text-anchor': 'middle' }, na);
    nt.textContent = 'N';
    const sb = el('g', { transform: `translate(18 ${PH - 16})`, class: 'p-scale' });
    el('path', { d: `M0 -4 V0 H${5 * k} V-4` }, sb);
    const st = el('text', { x: 5 * k + 6, y: 0 }, sb);
    st.textContent = '5 m';
    const ft = el('text', { x: 18, y: 32, class: 'p-floor' });
    ft.textContent = `${FLOORS[this.floor].id} ${FLOORS[this.floor].zh}`;

    this.tabs.forEach((t, i) => t.classList.toggle('on', i === this.floor));
  }
}
