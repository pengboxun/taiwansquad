/**
 * UI system (owner: UI/Audio agent). Screens:
 *   menu      — title, Deploy / Settings / Controls, translucent over the live scene
 *   briefing  — floor plan + entry picker A–D (see screens/Briefing.ts)
 *   playing   — HUD (screens/Hud.ts)
 *   paused    — Resume / Restart / Briefing / Settings / Controls
 *   won|lost  — result + after-action report, Retry / Briefing
 *
 * State changes only via game.setState(); pointer lock is requested inside
 * click handlers (user gesture). Talks to other systems only through events
 * and the defensive adapters in ./adapters.ts.
 */
import '@fontsource/noto-sans-tc/300.css';
import '@fontsource/noto-sans-tc/500.css';
import './ui.css';
import type { Game } from '../core/Game';
import type { EntryId, GameState, LoseReason, System } from '../types';
import { readStats, type MissionStats } from './adapters';
import { bi, fmtTime, h } from './dom';
import { settings } from './settings';
import { Briefing } from './screens/Briefing';
import { Hud } from './screens/Hud';
import { buildControlsPanel, buildSettingsPanel } from './screens/Panels';

const LOSE_TEXT: Record<LoseReason, [string, string]> = {
  playerKilled: ['你已陣亡', 'You were killed in action'],
  hostageKilled: ['人質遇害', 'The hostage was killed'],
  executionTimer: ['人質遭處決', 'The hostage was executed — the countdown ran out'],
  aborted: ['任務中止', 'Mission aborted'],
};

type Sheet = 'none' | 'settings' | 'controls';

export class UISystem implements System {
  private game!: Game;
  private root!: HTMLElement;
  private menu!: HTMLElement;
  private pause!: HTMLElement;
  private end!: HTMLElement;
  private endBody!: HTMLElement;
  private sheetHost!: HTMLElement;
  private settingsPanel!: HTMLElement & { sync?: () => void };
  private controlsPanel!: HTMLElement;
  private briefing!: Briefing;
  private hud!: Hud;
  private sheet: Sheet = 'none';
  private entry: EntryId = settings.entry;
  private loseReason: LoseReason = 'aborted';
  private offs: (() => void)[] = [];
  /** Fallback stats if mission.getStats() is not available yet. */
  private local = { kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0, detected: 0, alarm: false };

  init(game: Game): void {
    this.game = game;
    this.root = document.getElementById('ui-root') ?? document.body.appendChild(h('div', { id: 'ui-root' }));
    const boot = document.getElementById('boot');
    boot?.classList.add('done');
    window.setTimeout(() => boot?.remove(), 900);
    document.getElementById('overlay')?.remove();

    this.menu = this.buildMenu();
    this.pause = this.buildPause();
    this.end = h('section', { class: 'screen', id: 'end' });
    this.briefing = new Briefing(game, (e) => this.deploy(e), () => this.go('menu'));
    this.hud = new Hud(game);
    this.hud.bind();

    this.sheetHost = h('div', { class: 'sheet-host', hidden: true });
    this.settingsPanel = buildSettingsPanel(game, () => this.openSheet('none'));
    this.controlsPanel = buildControlsPanel(() => this.openSheet('none'));
    this.sheetHost.append(this.settingsPanel, this.controlsPanel);
    this.sheetHost.addEventListener('click', (e) => {
      if (e.target === this.sheetHost) this.openSheet('none');
    });

    this.root.append(this.hud.el, this.menu, this.briefing.el, this.pause, this.end, this.sheetHost);

    const ev = game.events;
    this.offs.push(
      ev.on('stateChanged', ({ to }) => this.render(to)),
      ev.on('missionLost', ({ reason }) => (this.loseReason = reason)),
      ev.on('restartRequested', ({ entry }) => {
        if (entry) this.entry = entry;
        this.local = { kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0, detected: 0, alarm: false };
      }),
      ev.on('entrySelected', ({ entry }) => (this.entry = entry)),
      ev.on('shot', ({ shooter }) => {
        if (shooter === 'player') this.local.shotsFired++;
      }),
      ev.on('hit', ({ shooter, target }) => {
        if (shooter === 'player' && target.kind === 'enemy') {
          this.local.shotsHit++;
          if (target.part === 'head') this.local.headshots++;
        }
      }),
      ev.on('enemyStateChanged', ({ state, prev }) => {
        if (state === 'dead') this.local.kills++;
        if ((state === 'alerted' || state === 'combat') && prev !== 'alerted' && prev !== 'combat') this.local.detected++;
      }),
      ev.on('alarmRaised', () => (this.local.alarm = true)),
    );

    window.addEventListener('keydown', this.onKey);
    // Hover/click blips for the audio system (decoupled via DOM events).
    this.root.addEventListener('pointerover', (e) => {
      const b = (e.target as HTMLElement).closest?.('button');
      if (b && !b.contains(e.relatedTarget as Node)) window.dispatchEvent(new CustomEvent('ts-ui', { detail: 'hover' }));
    });
    this.root.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest?.('button')) window.dispatchEvent(new CustomEvent('ts-ui', { detail: 'click' }));
    });

    this.render(game.state);
  }

  // ------------------------------------------------------------ screens
  private buildMenu(): HTMLElement {
    const btn = (zh: string, en: string, fn: () => void, cls = 'btn menu-btn', id?: string) => {
      const b = h('button', { class: cls, id }, bi(zh, en));
      b.addEventListener('click', fn);
      return b;
    };
    return h(
      'section',
      { class: 'screen', id: 'menu' },
      h(
        'div',
        { class: 'menu-col' },
        h(
          'div',
          { class: 'title-block' },
          h('span', { class: 'kicker', text: '臺北市警察局 · 維安特勤隊 — SPECIAL OPERATIONS' }),
          h('h1', { class: 'game-title', text: 'TAIWAN SQUAD' }),
          h('div', { class: 'game-sub' }, h('span', { text: '巷弄突擊' }), h('i'), h('span', { text: 'LANE 101' })),
        ),
        h(
          'nav',
          { class: 'menu-nav' },
          btn('部署', 'Deploy', () => this.go('briefing'), 'btn menu-btn primary', 'menu-deploy'),
          btn('設定', 'Settings', () => this.openSheet('settings')),
          btn('操作說明', 'Controls', () => this.openSheet('controls')),
        ),
        h('p', { class: 'menu-foot', text: 'v0.3 · 4 OPERATORS · 8 WEAPONS (M134 MINIGUN) · CUSTOM LOADOUTS' }),
      ),
    );
  }

  private buildPause(): HTMLElement {
    const btn = (zh: string, en: string, fn: () => void, cls = 'btn menu-btn') => {
      const b = h('button', { class: cls }, bi(zh, en));
      b.addEventListener('click', fn);
      return b;
    };
    return h(
      'section',
      { class: 'screen', id: 'pause' },
      h(
        'div',
        { class: 'pause-col panel' },
        h('span', { class: 'kicker', text: '行動暫停 · OPERATION PAUSED' }),
        h('h2', { class: 'pause-title', text: '暫停 PAUSED' }),
        h(
          'nav',
          { class: 'menu-nav' },
          btn('繼續', 'Resume', () => this.resume(), 'btn menu-btn primary'),
          btn('重新開始', 'Restart', () => this.deploy(this.entry)),
          btn('任務簡報', 'Briefing', () => this.go('briefing')),
          btn('設定', 'Settings', () => this.openSheet('settings')),
          btn('操作說明', 'Controls', () => this.openSheet('controls')),
        ),
      ),
    );
  }

  private renderEnd(won: boolean) {
    const raw = readStats(this.game) ?? {};
    const L = this.local;
    const s: MissionStats = {
      time: num(raw.time, this.game.time),
      kills: num(raw.kills, L.kills),
      headshots: num(raw.headshots, L.headshots),
      shotsFired: num(raw.shotsFired, L.shotsFired),
      shotsHit: num(raw.shotsHit, L.shotsHit),
      // mission reports detected as a boolean; the local counter gives the "N times" detail
      detected:
        typeof (raw.detected as unknown) === 'boolean'
          ? (raw.detected as unknown as boolean) ? Math.max(1, L.detected) : 0
          : num(raw.detected, L.detected),
      alarm: typeof raw.alarm === 'boolean' ? raw.alarm : L.alarm,
      entry: raw.entry ?? this.entry,
    };
    const acc = s.shotsFired > 0 ? Math.round((Math.min(s.shotsHit, s.shotsFired) / s.shotsFired) * 100) : null;
    const rating = s.alarm ? ['喧鬧', 'LOUD', 'loud'] : s.detected > 0 ? ['專業', 'PROFESSIONAL', 'pro'] : ['幽靈', 'GHOST', 'ghost'];
    const ratingNote = s.alarm ? '警報已觸發 Alarm raised' : s.detected > 0 ? `被發現 ${s.detected} 次・未觸發警報 Spotted, no alarm` : '全程未被發現 Never detected';

    const stat = (zh: string, en: string, v: string) => h('div', { class: 'stat' }, h('span', { class: 'k' }, `${zh} `, h('span', { class: 'en', text: en })), h('b', { text: v }));
    const [rz, re] = won ? ['任務成功', 'MISSION SUCCESS'] : ['任務失敗', 'MISSION FAILED'];
    const reason = won ? ['人質已安全撤離', 'Hostage extracted safely'] : LOSE_TEXT[this.loseReason] ?? LOSE_TEXT.aborted;

    const retry = h('button', { class: 'btn primary' }, bi('重試', 'Retry'));
    retry.addEventListener('click', () => this.deploy(this.entry));
    const brief = h('button', { class: 'btn ghost' }, bi('任務簡報', 'Briefing'));
    brief.addEventListener('click', () => this.go('briefing'));
    const menu = h('button', { class: 'btn ghost' }, bi('主選單', 'Menu'));
    menu.addEventListener('click', () => this.go('menu'));

    this.endBody = h(
      'div',
      { class: `end-col panel ${won ? 'won' : 'lost'}` },
      h('span', { class: 'kicker', text: `行動報告 · AFTER-ACTION REPORT · ENTRY ${s.entry ?? '—'}` }),
      h('h1', { class: 'end-title' }, h('span', { class: 'zh', text: rz }), h('span', { class: 'en', text: re })),
      h('p', { class: 'end-reason' }, h('span', { text: reason[0] }), h('span', { class: 'en', text: reason[1] })),
      h(
        'div',
        { class: 'aar' },
        stat('時間', 'TIME', fmtTime(s.time)),
        stat('命中率', 'ACCURACY', acc === null ? '—' : `${acc}%`),
        stat('擊倒', 'KILLS', String(s.kills)),
        stat('爆頭', 'HEADSHOTS', String(s.headshots)),
        stat('射擊', 'SHOTS', `${s.shotsHit}/${s.shotsFired}`),
        stat('警報', 'ALARM', s.alarm ? '是 YES' : '否 NO'),
      ),
      h(
        'div',
        { class: `rating r-${rating[2]}` },
        h('span', { class: 'k', text: '隱密評等 STEALTH RATING' }),
        h('b', null, h('span', { text: rating[0] }), h('span', { class: 'en', text: rating[1] })),
        h('span', { class: 'note', text: ratingNote }),
      ),
      h('div', { class: 'end-actions' }, menu, brief, retry),
    );
    this.end.replaceChildren(this.endBody);
  }

  // ------------------------------------------------------------ flow
  private go(next: GameState) {
    this.openSheet('none');
    this.game.setState(next);
  }

  /** Called from a click handler: restart with entry, lock pointer, play. */
  private deploy(entry: EntryId) {
    this.entry = entry;
    this.openSheet('none');
    const game = this.game;
    // Pointer lock MUST be requested synchronously inside the user gesture.
    const lock = this.safeLock();
    try {
      game.events.emit('entrySelected', { entry });
      game.restart({ entry });
    } catch (err) {
      console.error('[ui] restart failed', err);
    }
    game.setState('playing');
    lock.then((ok) => {
      // Lock refused (Esc cooldown, iframe without allow-pointer-lock…): park in pause so the
      // player isn't stuck "playing" without mouse look; Resume retries inside a click.
      if (!ok && game.state === 'playing' && !game.input.locked && !isHeadless()) game.setState('paused');
    });
  }

  private resume() {
    this.openSheet('none');
    const lock = this.safeLock();
    this.game.setState('playing');
    lock.then((ok) => {
      if (!ok && this.game.state === 'playing' && !this.game.input.locked && !isHeadless()) {
        // Browser refused (e.g. re-lock cooldown after Esc). Back to pause; user clicks again.
        this.game.setState('paused');
      }
    });
  }

  /**
   * Request pointer lock from inside the current user gesture, but NEVER let
   * the UI depend on it: the call is fire-and-forget, raced against a 1.5 s
   * timeout, and skipped entirely under automation (headless Chromium can
   * hang the click on requestPointerLock). Callers switch state immediately.
   */
  private safeLock(): Promise<boolean> {
    if (isHeadless()) return Promise.resolve(false);
    try {
      const req = this.game.input.requestPointerLock().catch(() => false);
      const timeout = new Promise<boolean>((r) => window.setTimeout(() => r(false), 1500));
      return Promise.race([req, timeout]);
    } catch {
      return Promise.resolve(false);
    }
  }

  private openSheet(s: Sheet) {
    this.sheet = s;
    this.sheetHost.hidden = s === 'none';
    this.settingsPanel.hidden = s !== 'settings';
    this.controlsPanel.hidden = s !== 'controls';
    if (s === 'settings') this.settingsPanel.sync?.();
  }

  private render(state: GameState) {
    const show = (el: HTMLElement, on: boolean) => {
      el.classList.toggle('visible', on);
      el.inert = !on;
    };
    show(this.menu, state === 'menu');
    show(this.briefing.el, state === 'briefing');
    show(this.pause, state === 'paused');
    show(this.end, state === 'won' || state === 'lost');
    this.hud.el.classList.toggle('visible', state === 'playing' || state === 'paused');
    this.hud.el.classList.toggle('dim', state === 'paused');
    this.root.dataset.state = state;
    if (state === 'briefing') this.briefing.show();
    else this.briefing.hide();
    if (state === 'won' || state === 'lost') this.renderEnd(state === 'won');
    if (state === 'playing') this.openSheet('none');
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.code === 'F3') {
      e.preventDefault();
      settings.setShowFps(!settings.showFps);
      return;
    }
    if (e.code === 'Escape' && this.sheet !== 'none') {
      this.openSheet('none');
      return;
    }
    if (e.code === 'Enter' && this.game.state === 'briefing' && this.sheet === 'none') {
      this.deploy(this.entry);
    }
  };

  update(dt: number): void {
    const game = this.game;
    try {
      if (game.state === 'playing' && game.input.pressed('KeyP')) {
        game.setState('paused');
        game.input.exitPointerLock();
      }
    } catch {
      /* input not ready */
    }
    if (game.state === 'playing' || game.state === 'paused') this.hud.update(dt);
  }

  dispose(): void {
    this.offs.forEach((o) => o());
    this.hud.dispose();
    window.removeEventListener('keydown', this.onKey);
    this.root.replaceChildren();
  }
}

function num(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function isHeadless(): boolean {
  return /HeadlessChrome/.test(navigator.userAgent) || (navigator as Navigator & { webdriver?: boolean }).webdriver === true;
}
