/**
 * In-game HUD: health, weapon/ammo/gear, stance/lean, objective, dynamic
 * crosshair, interact prompt, hit markers, directional damage, detection
 * markers (projected from 3D), alarm banner + execution countdown, toasts, FPS.
 */
import { Vector3 } from 'three';
import type { Game } from '../../core/Game';
import type { GameEvents } from '../../types';
import { readAwareness, readHud, type HudState } from '../adapters';
import { clamp, fmtTime, h } from '../dom';
import { GEAR_INFO, GEAR_ORDER, ICONS } from '../icons';
import { settings } from '../settings';

const DEFAULT_OBJECTIVE = '救出人質 Rescue the hostage';

interface Detect {
  el: HTMLElement;
  ring: SVGCircleElement;
  seen: boolean;
}

export class Hud {
  readonly el: HTMLElement;
  private game: Game;
  private offs: (() => void)[] = [];

  // elements
  private hpNum!: HTMLElement;
  private hpBar!: HTMLElement;
  private hpBlock!: HTMLElement;
  private soldierTag!: HTMLElement;
  private hostilesPill!: HTMLElement;
  private hostilesNum!: HTMLElement;
  private stanceIcon!: HTMLElement;
  private leanL!: HTMLElement;
  private leanR!: HTMLElement;
  private weaponName!: HTMLElement;
  private ammoNum!: HTMLElement;
  private reserveNum!: HTMLElement;
  private gearRow!: HTMLElement;
  private gearSlots = new Map<string, { el: HTMLElement; count: HTMLElement }>();
  private objective!: HTMLElement;
  private objText!: HTMLElement;
  private crosshair!: HTMLElement;
  private hitmarker!: HTMLElement;
  private dmgLayer!: HTMLElement;
  private detectLayer!: HTMLElement;
  private alarm!: HTMLElement;
  private alarmTime!: HTMLElement;
  private alarmSub!: HTMLElement;
  private prompt!: HTMLElement;
  private pick!: HTMLElement;
  private pickFill!: HTMLElement;
  private reloadTag!: HTMLElement;
  private toasts!: HTMLElement;
  private fps!: HTMLElement;
  private vignette!: HTMLElement;
  private flash!: HTMLElement;

  // state
  private recoil = 0;
  private spread = 0;
  private lastHit: { id: string; t: number } | null = null;
  private alarmActive = false;
  private secondsLeft = -1;
  private flashT = 0;
  private dmgT = 0;
  private detects = new Map<string, Detect>();
  private lastHud: HudState | null = null;
  private v = new Vector3();
  private now = 0;

  constructor(game: Game) {
    this.game = game;
    this.el = h('section', { class: 'screen', id: 'hud' });
    this.build();
  }

  private build() {
    // top-left objective
    this.objText = h('span', { class: 'obj-text', text: DEFAULT_OBJECTIVE });
    this.objective = h('div', { class: 'hud-obj' }, h('span', { class: 'obj-k', text: '目標 OBJECTIVE' }), h('div', { class: 'obj-line' }, h('i', { class: 'obj-box' }), this.objText));

    // top-right hostiles remaining pill
    this.hostilesNum = h('b', { text: '—' });
    this.hostilesPill = h('div', { class: 'hud-hostiles-pill' }, h('span', { text: '敵方 HOSTILES' }), this.hostilesNum);

    // alarm
    this.alarmTime = h('div', { class: 'alarm-time', text: '--:--' });
    this.alarmSub = h('div', { class: 'alarm-sub', text: '人質處決倒數 · EXECUTION IN' });
    this.alarm = h(
      'div',
      { class: 'hud-alarm', hidden: true },
      h('div', { class: 'alarm-banner' }, h('i', { class: 'alarm-dot' }), h('span', { text: '警報 ALARM' }), h('i', { class: 'alarm-dot' })),
      this.alarmSub,
      this.alarmTime,
    );

    // crosshair
    this.crosshair = h('div', { class: 'xhair' }, h('i', { class: 'xl t' }), h('i', { class: 'xl b' }), h('i', { class: 'xl l' }), h('i', { class: 'xl r' }), h('i', { class: 'xdot' }));
    this.hitmarker = h('div', { class: 'hitmarker' }, h('i'), h('i'), h('i'), h('i'));

    this.dmgLayer = h('div', { class: 'dmg-layer' });
    this.detectLayer = h('div', { class: 'detect-layer' });
    this.prompt = h('div', { class: 'hud-prompt', hidden: true });
    this.pickFill = h('i', { class: 'pick-fill' });
    this.pick = h('div', { class: 'hud-pick', hidden: true }, h('span', { text: '開鎖中 PICKING LOCK' }), h('div', { class: 'pick-bar' }, this.pickFill));
    this.reloadTag = h('span', { class: 'reload-tag', hidden: true, text: '換彈 RELOADING' });
    this.toasts = h('div', { class: 'hud-toasts' });
    this.fps = h('div', { class: 'hud-fps', hidden: !settings.showFps });
    this.vignette = h('div', { class: 'hud-vignette' });
    this.flash = h('div', { class: 'hud-flash' });

    // bottom-left vitals
    this.hpNum = h('b', { class: 'hp-num', text: '100' });
    this.hpBar = h('div', { class: 'hp-bar' }, ...Array.from({ length: 20 }, () => h('i')));
    this.soldierTag = h('span', { class: 'hud-soldier-tag', text: '' });
    this.stanceIcon = h('span', { class: 'stance', html: ICONS.stand });
    this.leanL = h('span', { class: 'lean l', html: ICONS.leanL });
    this.leanR = h('span', { class: 'lean r', html: ICONS.leanR });
    this.hpBlock = h(
      'div',
      { class: 'hud-vitals glass' },
      h('div', { class: 'vit-top' }, h('span', { class: 'lbl' }, '生命 HEALTH', this.soldierTag), h('span', { class: 'posture' }, this.leanL, this.stanceIcon, this.leanR)),
      h('div', { class: 'vit-main' }, this.hpNum, this.hpBar),
    );

    // bottom-right weapon + gear
    this.weaponName = h('span', { class: 'wpn-name', text: '—' });
    this.ammoNum = h('b', { class: 'ammo', text: '--' });
    this.reserveNum = h('span', { class: 'reserve', text: '/ --' });
    this.gearRow = h('div', { class: 'gear-row' });
    for (const g of GEAR_ORDER) {
      const info = GEAR_INFO[g];
      const count = h('b', { class: 'gc', text: '0' });
      const el = h('div', { class: 'gear', title: `${info.zh} ${info.en}` }, h('span', { class: 'gi', html: ICONS[g] }), count, info.key ? h('kbd', { text: info.key }) : null);
      this.gearRow.append(el);
      this.gearSlots.set(g, { el, count });
    }
    const weapon = h(
      'div',
      { class: 'hud-weapon glass' },
      h('div', { class: 'wpn-top' }, this.weaponName),
      h('div', { class: 'wpn-ammo' }, this.reloadTag, this.ammoNum, this.reserveNum),
      this.gearRow,
    );

    this.el.append(
      this.vignette,
      this.flash,
      this.detectLayer,
      this.dmgLayer,
      this.crosshair,
      this.hitmarker,
      this.objective,
      this.hostilesPill,
      this.alarm,
      this.toasts,
      this.prompt,
      this.pick,
      this.hpBlock,
      weapon,
      this.fps,
    );
  }

  bind() {
    const ev = this.game.events;
    const on = <K extends keyof GameEvents>(k: K, fn: (p: GameEvents[K]) => void) => this.offs.push(ev.on(k, fn));

    on('objective', ({ text, done }) => this.setObjective(text, !!done));
    on('interactPrompt', ({ text }) => this.setPrompt(text));
    on('toast', ({ text, seconds }) => this.toast(text, seconds));
    on('alarmRaised', () => this.raiseAlarm());
    on('executionTimer', ({ secondsLeft }) => {
      // -1 = timer cancelled (executioner down): hide the countdown, keep the alarm state
      if (secondsLeft < 0) {
        this.secondsLeft = -1;
        this.alarm.classList.remove('critical');
        return;
      }
      if (!this.alarmActive) this.raiseAlarm();
      this.secondsLeft = secondsLeft;
    });
    on('hostageFreed', () => {
      if (this.alarmActive) {
        this.secondsLeft = -1;
        this.alarm.classList.add('saved');
        this.alarmSub.textContent = '人質已獲救 · HOSTAGE SECURED';
        this.alarmTime.textContent = '';
      }
      this.toast('人質已獲救 Hostage secured — 撤離 extract');
    });
    on('playerDamaged', (p) => this.onDamaged(p));
    on('hit', (p) => {
      if (p.shooter !== 'player' || p.target.kind !== 'enemy' || !(p.damage > 0)) return;
      this.lastHit = { id: p.target.id, t: this.now };
      let dead = false;
      try {
        dead = this.game.world.enemies.get(p.target.id)?.alive === false;
      } catch {
        /* ignore */
      }
      this.showHit(dead, p.target.part === 'head');
    });
    on('enemyStateChanged', ({ id, state }) => {
      if (state === 'dead' && this.lastHit && this.lastHit.id === id && this.now - this.lastHit.t < 0.6) this.showHit(true, false);
    });
    on('shot', ({ shooter, suppressed }) => {
      if (shooter === 'player') this.recoil = Math.min(1, this.recoil + (suppressed ? 0.35 : 0.55));
    });
    on('noise', ({ kind, pos }) => {
      if (kind !== 'flashbang') return;
      try {
        const p = this.game.world.player;
        if (!p) return;
        const eye = p.getEyePos(new Vector3());
        const d = eye.distanceTo(pos);
        if (d > 14) return;
        const clear = this.game.world.raycastLOS?.(eye, pos) ?? true;
        if (!clear && d > 3) return;
        const dir = this.v.copy(pos).sub(eye).normalize();
        const look = this.game.camera.getWorldDirection(new Vector3());
        const facing = clamp(dir.dot(look), 0, 1);
        this.flashT = clamp((1 - d / 14) * (0.5 + facing) * 4, 0.6, 4);
      } catch {
        /* ignore */
      }
    });
    on('restartRequested', () => this.reset());
    on('missionWon', () => this.clearAlarm());
    on('missionLost', () => this.clearAlarm());
    this.offs.push(settings.onChange(() => (this.fps.hidden = !settings.showFps)));
  }

  reset() {
    this.clearAlarm();
    this.setObjective(DEFAULT_OBJECTIVE, false);
    this.setPrompt(null);
    this.toasts.replaceChildren();
    this.dmgLayer.replaceChildren();
    for (const d of this.detects.values()) d.el.remove();
    this.detects.clear();
    this.flashT = 0;
    this.dmgT = 0;
    this.recoil = 0;
  }

  private clearAlarm() {
    this.alarmActive = false;
    this.secondsLeft = -1;
    this.alarm.hidden = true;
    this.alarm.classList.remove('saved', 'critical');
    this.el.classList.remove('alarm-on');
    this.alarmSub.textContent = '人質處決倒數 · EXECUTION IN';
  }

  private raiseAlarm() {
    if (this.alarmActive) return;
    this.alarmActive = true;
    this.alarm.hidden = false;
    this.el.classList.add('alarm-on');
    this.alarm.classList.remove('saved');
    this.alarm.classList.remove('enter');
    void this.alarm.offsetWidth;
    this.alarm.classList.add('enter');
  }

  setObjective(text: string, done: boolean) {
    this.objText.textContent = text;
    this.objective.classList.toggle('done', done);
    this.objective.classList.remove('flash');
    void this.objective.offsetWidth;
    this.objective.classList.add('flash');
  }

  setPrompt(text: string | null) {
    if (!text) {
      this.prompt.hidden = true;
      return;
    }
    this.prompt.hidden = false;
    // "[E] 開門 Open door  ·  [F] 安裝炸藥 Plant breach" → one key badge per action.
    // No "[key]" prefix → no badge (status text such as "上鎖 Locked").
    const parts: (HTMLElement | string)[] = [];
    text.split(/\s+·\s+/).forEach((seg, i) => {
      if (i > 0) parts.push(h('span', { class: 'sep', text: '·' }));
      const m = /^\s*\[([^\]]+)\]\s*(.*)$/.exec(seg);
      if (m && m[1] !== '—') parts.push(h('kbd', { text: m[1] }));
      parts.push(h('span', { text: m ? m[2] : seg }));
    });
    this.prompt.replaceChildren(...parts);
  }

  toast(text: string, seconds = 3) {
    const t = h('div', { class: 'toast' }, text);
    this.toasts.append(t);
    while (this.toasts.children.length > 4) this.toasts.firstElementChild?.remove();
    window.setTimeout(() => {
      t.classList.add('out');
      window.setTimeout(() => t.remove(), 400);
    }, seconds * 1000);
  }

  private showHit(kill: boolean, head: boolean) {
    const m = this.hitmarker;
    m.classList.remove('show', 'kill', 'head');
    void m.offsetWidth;
    m.classList.add('show');
    if (kill) m.classList.add('kill');
    else if (head) m.classList.add('head');
  }

  private onDamaged({ amount, from }: GameEvents['playerDamaged']) {
    this.dmgT = Math.min(1, this.dmgT + Math.max(0.35, (amount ?? 20) / 40));
    if (!from) return;
    try {
      const cam = this.game.camera;
      cam.updateMatrixWorld();
      const local = this.v.copy(from).applyMatrix4(cam.matrixWorldInverse);
      const ang = Math.atan2(local.x, -local.z); // 0 = ahead, + = right
      const w = h('div', { class: 'dmg-wedge' });
      w.style.setProperty('--a', `${(ang * 180) / Math.PI}deg`);
      this.dmgLayer.append(w);
      while (this.dmgLayer.children.length > 6) this.dmgLayer.firstElementChild?.remove();
      window.setTimeout(() => w.remove(), 1800);
    } catch {
      /* ignore */
    }
  }

  update(dt: number) {
    this.now += dt;
    const game = this.game;
    const st = readHud(game);
    this.renderVitals(st);
    this.renderWeapon(st);
    if (st.soldierLabel && this.soldierTag.textContent !== st.soldierLabel) this.soldierTag.textContent = st.soldierLabel;
    const totalEnemies = game.world.enemies.size;
    if (totalEnemies > 0) {
      let alive = 0;
      for (const e of game.world.enemies.values()) if (e.alive) alive++;
      const txt = `${alive}/${totalEnemies}`;
      if (this.hostilesNum.textContent !== txt) this.hostilesNum.textContent = txt;
    }

    // crosshair
    let moving = 0, sprint = false, aim = false;
    try {
      const ax = game.input.moveAxes();
      moving = Math.min(1, Math.hypot(ax.x, ax.z));
      sprint = game.input.down('sprint') && moving > 0;
      aim = game.input.down('aim');
    } catch {
      /* ignore */
    }
    const crouch = st.stance === 'crouch' || st.stance === 'prone';
    if (st.stance === 'sprint') sprint = true;
    if (st.live) aim = st.ads;
    const target = 5 + moving * 7 + (sprint ? 10 : 0) - (crouch ? 2 : 0) + this.recoil * 14 - (aim ? 3 : 0);
    this.spread += (target - this.spread) * Math.min(1, dt * 14);
    this.recoil = Math.max(0, this.recoil - dt * 4);
    this.crosshair.style.setProperty('--gap', `${this.spread.toFixed(1)}px`);
    this.crosshair.classList.toggle('aim', aim);
    this.crosshair.hidden = st.ads;
    this.crosshair.classList.toggle('sprint', sprint);

    // alarm countdown (interpolated between mission ticks)
    if (this.alarmActive && this.secondsLeft >= 0) {
      if (game.state === 'playing') this.secondsLeft = Math.max(0, this.secondsLeft - dt);
      this.alarmTime.textContent = fmtTime(Math.ceil(this.secondsLeft));
      this.alarm.classList.toggle('critical', this.secondsLeft <= 15);
    }
    // countdown box only while a timer runs (or to show "hostage secured")
    const showBox = this.alarmActive && (this.secondsLeft >= 0 || this.alarm.classList.contains('saved'));
    if (this.alarm.hidden === showBox) this.alarm.hidden = !showBox;

    // vignette: low health + damage flash
    const hpFrac = st.maxHp > 0 ? st.hp / st.maxHp : 1;
    this.dmgT = Math.max(0, this.dmgT - dt * 1.4);
    const low = hpFrac < 0.35 ? (0.35 - hpFrac) / 0.35 : 0;
    this.vignette.style.opacity = String(clamp(this.dmgT * 0.9 + low * (0.45 + 0.15 * Math.sin(this.now * 5)), 0, 1));

    // flashbang white-out
    if (this.flashT > 0) this.flashT = Math.max(0, this.flashT - dt);
    this.flash.style.opacity = String(clamp(Math.max(this.flashT / 1.5, st.flashed), 0, 1));

    // lockpick progress
    const lp = st.lockpick;
    this.pick.hidden = lp === null;
    if (lp !== null) this.pickFill.style.transform = `scaleX(${clamp(lp, 0, 1).toFixed(3)})`;
    this.reloadTag.hidden = !st.reloading;

    this.renderDetection();

    if (!this.fps.hidden) {
      const r = game.renderer;
      const f = r?.fps ?? 0;
      this.fps.textContent = `${f.toFixed(0)} FPS · ${(1000 / Math.max(1, f)).toFixed(1)} ms · ${r?.quality ?? '?'} · ${Math.round((r?.scale ?? 1) * 100)}%`;
    }
  }

  private renderVitals(st: HudState) {
    const prev = this.lastHud;
    if (!prev || prev.hp !== st.hp || prev.maxHp !== st.maxHp) {
      const frac = st.maxHp > 0 ? clamp(st.hp / st.maxHp, 0, 1) : 0;
      this.hpNum.textContent = String(Math.max(0, Math.round(st.hp)));
      const on = Math.ceil(frac * 20);
      Array.from(this.hpBar.children).forEach((c, i) => c.classList.toggle('on', i < on));
      this.hpBlock.classList.toggle('low', frac < 0.35);
    }
    if (!prev || prev.stance !== st.stance) {
      this.stanceIcon.classList.toggle('sprint', st.stance === 'sprint');
      const icon = st.stance === 'crouch' ? ICONS.crouch : st.stance === 'prone' ? ICONS.prone : ICONS.stand;
      this.stanceIcon.innerHTML = icon;
      this.stanceIcon.title = st.stance;
    }
    this.leanL.classList.toggle('on', st.lean < -0.1);
    this.leanR.classList.toggle('on', st.lean > 0.1);
  }

  private renderWeapon(st: HudState) {
    const prev = this.lastHud;
    if (!prev || prev.weapon !== st.weapon) this.weaponName.textContent = st.weapon;
    if (!prev || prev.ammo !== st.ammo || prev.reserve !== st.reserve) {
      this.ammoNum.textContent = st.ammo === null ? '--' : String(st.ammo).padStart(2, '0');
      this.reserveNum.textContent = `/ ${st.reserve === null ? '--' : st.reserve}`;
      this.ammoNum.classList.toggle('low', st.ammo !== null && st.ammo <= 5);
      this.ammoNum.classList.toggle('empty', st.ammo === 0);
    }
    for (const [g, slot] of this.gearSlots) {
      const n = st.gear?.[g as keyof HudState['gear']] ?? 0;
      slot.count.textContent = String(n);
      slot.el.classList.toggle('empty', !n);
      slot.el.classList.toggle('sel', st.selectedGear === g);
    }
    this.lastHud = { ...st };
  }

  private renderDetection() {
    const game = this.game;
    const cam = game.camera;
    const W = window.innerWidth, H = window.innerHeight;
    const list = game.state === 'playing' || game.state === 'paused' ? readAwareness(game) : [];
    for (const d of this.detects.values()) d.seen = false;
    cam.updateMatrixWorld();
    for (const a of list) {
      if (!(a.value > 0.01)) continue;
      let d = this.detects.get(a.id);
      if (!d) {
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 32 32');
        const bg = document.createElementNS(NS, 'circle');
        bg.setAttribute('cx', '16'); bg.setAttribute('cy', '16'); bg.setAttribute('r', '12'); bg.setAttribute('class', 'd-bg');
        const ring = document.createElementNS(NS, 'circle');
        ring.setAttribute('cx', '16'); ring.setAttribute('cy', '16'); ring.setAttribute('r', '12'); ring.setAttribute('class', 'd-ring');
        ring.setAttribute('pathLength', '100');
        const mark = document.createElementNS(NS, 'path');
        mark.setAttribute('d', 'M16 9v9M16 21.5v1.5');
        mark.setAttribute('class', 'd-mark');
        svg.append(bg, ring, mark);
        const el = h('div', { class: 'detect' });
        el.append(svg);
        this.detectLayer.append(el);
        d = { el, ring, seen: true };
        this.detects.set(a.id, d);
      }
      d.seen = true;
      const v = this.v.set(a.pos.x, a.pos.y + 0.45, a.pos.z);
      const local = v.clone().applyMatrix4(cam.matrixWorldInverse);
      v.project(cam);
      const onScreen = local.z < 0 && Math.abs(v.x) < 0.92 && Math.abs(v.y) < 0.88;
      let x: number, y: number, rot = 0;
      if (onScreen) {
        x = (v.x * 0.5 + 0.5) * W;
        y = (-v.y * 0.5 + 0.5) * H;
      } else {
        const ang = Math.atan2(local.x, -local.z);
        const rx = W * 0.36, ry = H * 0.36;
        x = W / 2 + Math.sin(ang) * rx;
        y = H / 2 - Math.cos(ang) * ry;
        rot = (ang * 180) / Math.PI;
      }
      const alert = a.value >= 0.99 || a.state === 'alerted' || a.state === 'combat';
      d.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
      d.el.style.setProperty('--rot', `${rot}deg`);
      d.el.classList.toggle('edge', !onScreen);
      d.el.classList.toggle('alert', alert);
      d.ring.style.strokeDasharray = `${(clamp(a.value, 0, 1) * 100).toFixed(1)} 100`;
    }
    for (const [id, d] of this.detects) {
      if (!d.seen) {
        d.el.remove();
        this.detects.delete(id);
      }
    }
  }

  dispose() {
    this.offs.forEach((o) => o());
    this.offs = [];
  }
}
