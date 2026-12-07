/**
 * Briefing (state 'briefing'): schematic floor plan built from
 * game.world.level (plan-cut of losBlockers/navMeshSource per storey),
 * entry picker A–D with trade-offs, intel, deploy.
 */
import { Box3, Vector3, type Mesh } from 'three';
import type { Game } from '../../core/Game';
import type { EntryId, EntryPoint, LevelData } from '../../types';
import { bi, h } from '../dom';
import { ICONS } from '../icons';
import { settings } from '../settings';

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
    zh: '廚房門', en: 'Kitchen door', tagZh: '大聲 · 破門', tagEn: 'LOUD · BREACH',
    noteZh: '破門炸藥瞬間進入並震暈門後敵人，但必定觸發警報。',
    noteEn: 'Breach charge: instant entry, stuns anyone behind the door — guarantees the alarm.',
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

export class Briefing {
  readonly el: HTMLElement;
  private game: Game;
  private selected: EntryId = settings.entry;
  private floor = 0;
  private svg!: SVGSVGElement;
  private tabs: HTMLButtonElement[] = [];
  private cards = new Map<EntryId, HTMLElement>();
  private deployBtn!: HTMLButtonElement;
  private hostilesEl!: HTMLElement;
  private shapesByFloor: Shape[][] = [[], [], [], [], []];
  private bounds = { minX: -20, maxX: 20, minZ: -20, maxZ: 20 };
  private builtFor: LevelData | null = null;

  constructor(game: Game, private onDeploy: (entry: EntryId) => void, private onBack: () => void) {
    this.game = game;
    this.el = h('section', { class: 'screen', id: 'briefing' });
    this.build();
    window.addEventListener('resize', () => {
      if (this.el.classList.contains('visible')) this.draw();
    });
  }

  private build() {
    const head = h(
      'header',
      { class: 'brief-head' },
      h('div', { class: 'brief-title' }, h('span', { class: 'kicker', text: '任務簡報 · MISSION BRIEFING' }), h('h1', { text: '巷弄突擊 · LANE 101' })),
      h(
        'dl',
        { class: 'brief-meta' },
        h('div', null, h('dt', { text: '地點 LOCATION' }), h('dd', { text: '臺北市信義區 · 101巷' })),
        h('div', null, h('dt', { text: '時間 TIME' }), h('dd', { text: '02:40 · 夜 NIGHT' })),
        h('div', null, h('dt', { text: '天候 WX' }), h('dd', { text: '19°C · 濕 WET' })),
      ),
    );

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
        h('div', null, h('span', { class: 'k', text: '目標 OBJECTIVE' }), h('span', { class: 'v', text: '救出人質並撤離' }), h('span', { class: 'v en', text: 'Rescue the hostage and extract' })),
        h('div', null, h('span', { class: 'k', text: '敵方 HOSTILES' }), this.hostilesEl, h('span', { class: 'v en', text: 'armed · est.' })),
        h('div', null, h('span', { class: 'k', text: '人質 HOSTAGE' }), h('b', { class: 'big', text: '4F' }), h('span', { class: 'v en', text: 'last known' })),
      ),
      h('p', { class: 'warn' }, h('b', { text: '警告 ' }), '一旦觸發警報，全體敵人會圍攻你，人質也可能被流彈擊中。', h('br'), h('span', { class: 'en', text: 'If the alarm is raised, the whole crew converges on you and a stray round can kill the hostage. No timer.' })),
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

    this.deployBtn = h('button', { class: 'btn primary deploy', id: 'deploy-btn' }) as HTMLButtonElement;
    this.deployBtn.addEventListener('click', () => this.deploy());
    const back = h('button', { class: 'btn ghost' }, bi('返回', 'Back'));
    back.addEventListener('click', () => this.onBack());
    const actions = h('div', { class: 'brief-actions' }, back, this.deployBtn);

    const right = h('div', { class: 'brief-right' }, intel, entries, actions);
    this.el.append(head, h('div', { class: 'brief-body' }, mapCol, right));
  }

  /** Called when the screen is shown. */
  show() {
    const lvl = this.game.world.level;
    if (lvl && lvl !== this.builtFor) this.computePlan(lvl);
    const n = lvl?.enemySpawns?.length ?? 0;
    this.hostilesEl.textContent = `~${n >= 5 ? n : 7}`;
    this.select(this.selected, true);
  }

  private deploy() {
    this.onDeploy(this.selected);
  }

  select(id: EntryId, jumpFloor = false) {
    this.selected = id;
    settings.setEntry(id);
    this.game.events.emit('entrySelected', { entry: id });
    for (const [k, c] of this.cards) c.classList.toggle('on', k === id);
    this.deployBtn.replaceChildren(h('span', { class: 'zh', text: `部署 · 入口 ${id}` }), h('span', { class: 'en', text: `Deploy — Entry ${id}` }));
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
    // Draw in screen pixels so labels/markers keep a constant size; fit the plan inside.
    const box = svg.getBoundingClientRect();
    const PW = Math.max(200, box.width || 800), PH = Math.max(200, box.height || 500);
    const W = maxX - minX, D = maxZ - minZ;
    const k = Math.min(PW / W, PH / D); // px per metre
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

    // grid (1 m minor / 5 m major)
    const defs = el('defs', {});
    const pat = el('pattern', { id: 'grid1', x: ox, y: oz, width: k, height: k, patternUnits: 'userSpaceOnUse' }, defs);
    el('path', { d: `M ${k} 0 L 0 0 0 ${k}`, class: 'g-minor' }, pat);
    const pat5 = el('pattern', { id: 'grid5', x: ox, y: oz, width: k * 5, height: k * 5, patternUnits: 'userSpaceOnUse' }, defs);
    el('rect', { width: k * 5, height: k * 5, fill: 'url(#grid1)' }, pat5);
    el('path', { d: `M ${k * 5} 0 L 0 0 0 ${k * 5}`, class: 'g-major' }, pat5);
    el('rect', { width: PW, height: PH, fill: 'url(#grid5)' });

    // geometry of this floor (+ ghost of floor below)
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

    // insertion points (lane) on 1F
    if (this.floor === 0 && lvl) {
      for (const s of lvl.playerSpawns ?? []) {
        if (!s.name.startsWith('lane')) continue;
        const g = el('g', { transform: `translate(${X(s.pos.x)} ${Z(s.pos.z)}) rotate(${(-s.yaw * 180) / Math.PI})`, class: 'p-ins' });
        el('path', { d: 'M0 -9 L6 6 L0 2 L-6 6 Z' }, g);
      }
    }

    // hostage (intel) on 4F
    if (this.floor === HOSTAGE_FLOOR && lvl?.hostagePos) {
      const hx = X(lvl.hostagePos.x), hz = Z(lvl.hostagePos.z);
      el('circle', { cx: hx, cy: hz, r: 3.5 * k, class: 'p-uncert' });
      el('circle', { cx: hx, cy: hz, r: 7, class: 'p-hostage' });
      const t = el('text', { x: hx + 12, y: hz - 10, class: 'p-label hostage' });
      t.textContent = '人質 HOSTAGE (intel)';
    }

    // entries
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

    // north arrow + scale bar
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
