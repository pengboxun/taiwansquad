/** Settings + Controls panels (modal sheets shared by the main menu and pause menu). */
import type { Game } from '../../core/Game';
import type { QualityLevel } from '../../types';
import { bi, h } from '../dom';
import { settings, SENS_DEFAULT, SENS_MAX, SENS_MIN } from '../settings';

export function buildSettingsPanel(game: Game, onBack: () => void): HTMLElement {
  const panel = h('section', { class: 'panel sheet', id: 'settings-panel' });
  panel.append(h('header', { class: 'sheet-head' }, bi('設定', 'Settings', 'bi h2')));

  // Quality
  const qRow = h('div', { class: 'seg' });
  const levels: [QualityLevel, string, string][] = [
    ['low', '低', 'Low'],
    ['medium', '中', 'Med'],
    ['high', '高', 'High'],
  ];
  const qBtns = levels.map(([q, zh, en]) => {
    const b = h('button', { class: 'seg-btn', 'data-q': q }, bi(zh, en));
    b.addEventListener('click', () => {
      try {
        game.setQuality(q);
      } catch (err) {
        console.error('[ui] setQuality failed', err);
      }
      sync();
    });
    qRow.append(b);
    return b;
  });

  // Sensitivity
  const sens = h('input', { type: 'range', min: 0, max: 100, step: 1, class: 'slider', id: 'opt-sens' }) as HTMLInputElement;
  const sensVal = h('span', { class: 'val' });
  const toSlider = (s: number) => Math.round(((s - SENS_MIN) / (SENS_MAX - SENS_MIN)) * 100);
  const fromSlider = (v: number) => SENS_MIN + (v / 100) * (SENS_MAX - SENS_MIN);
  sens.addEventListener('input', () => {
    const s = fromSlider(Number(sens.value));
    try {
      game.input.sensitivity = s;
    } catch {
      /* input not ready */
    }
    settings.saveSensitivity(s);
    sync();
  });

  // Volume
  const vol = h('input', { type: 'range', min: 0, max: 100, step: 1, class: 'slider', id: 'opt-vol' }) as HTMLInputElement;
  const volVal = h('span', { class: 'val' });
  vol.addEventListener('input', () => {
    settings.setVolume(Number(vol.value) / 100);
    sync();
  });

  // FPS
  const fps = h('input', { type: 'checkbox', class: 'check', id: 'opt-fps' }) as HTMLInputElement;
  fps.addEventListener('change', () => settings.setShowFps(fps.checked));

  const row = (zh: string, en: string, ...ctl: HTMLElement[]) =>
    h('div', { class: 'opt-row' }, bi(zh, en, 'bi opt-label'), h('div', { class: 'opt-ctl' }, ...ctl));

  panel.append(
    row('畫質', 'Graphics quality', qRow),
    row('滑鼠靈敏度', 'Mouse sensitivity', sens, sensVal),
    row('主音量', 'Master volume', vol, volVal),
    row('顯示 FPS', 'Show FPS (F3)', fps),
  );

  const back = h('button', { class: 'btn ghost' }, bi('返回', 'Back'));
  back.addEventListener('click', onBack);
  const reset = h('button', { class: 'btn ghost small' }, bi('恢復預設', 'Defaults'));
  reset.addEventListener('click', () => {
    try {
      game.input.sensitivity = SENS_DEFAULT;
    } catch {
      /* ignore */
    }
    settings.saveSensitivity(SENS_DEFAULT);
    settings.setVolume(0.8);
    sync();
  });
  panel.append(h('footer', { class: 'sheet-foot' }, reset, back));

  function sync() {
    let q: QualityLevel = settings.quality;
    try {
      q = game.renderer?.quality ?? q;
    } catch {
      /* ignore */
    }
    qBtns.forEach((b) => b.classList.toggle('on', b.dataset.q === q));
    let s = SENS_DEFAULT;
    try {
      s = game.input?.sensitivity ?? s;
    } catch {
      /* ignore */
    }
    sens.value = String(toSlider(s));
    sensVal.textContent = (s / SENS_DEFAULT).toFixed(2) + '×';
    vol.value = String(Math.round(settings.volume * 100));
    volVal.textContent = `${Math.round(settings.volume * 100)}%`;
    fps.checked = settings.showFps;
  }
  (panel as HTMLElement & { sync?: () => void }).sync = sync;
  settings.onChange(sync);
  sync();
  return panel;
}

export const CONTROLS: [string, string, string][] = [
  ['W A S D', '移動', 'Move'],
  ['Shift', '衝刺（噪音大）', 'Sprint (loud)'],
  ['C / Ctrl', '蹲下（安靜）', 'Crouch (quiet)'],
  ['Q / E', '左右探身', 'Lean left / right'],
  ['LMB', '射擊', 'Fire'],
  ['RMB', '瞄準', 'Aim down sights'],
  ['R', '換彈', 'Reload'],
  ['1 / 2 / 滾輪', '切換武器', 'Switch weapon (1 / 2 / wheel)'],
  ['G', '切換裝備', 'Cycle gear'],
  ['3 / 4 / 5 / 6', '閃光彈 / 破門炸藥 / 開鎖 / 急救包', 'Flashbang / breach / lockpick / medkit'],
  ['H', '快速使用急救包', 'Quick heal (use medkit)'],
  ['E', '開門・長按開鎖・解救人質', 'Open door · hold to lockpick · free hostage'],
  ['F', '安裝/引爆炸藥・投擲裝備', 'Plant / detonate breach · throw gear'],
  ['Esc / P', '暫停', 'Pause'],
  ['F3', '顯示 FPS', 'Toggle FPS'],
];

export function buildControlsPanel(onBack: () => void): HTMLElement {
  const panel = h('section', { class: 'panel sheet', id: 'controls-panel' });
  panel.append(h('header', { class: 'sheet-head' }, bi('操作說明', 'Controls', 'bi h2')));
  const grid = h('div', { class: 'keys' });
  for (const [k, zh, en] of CONTROLS) {
    grid.append(h('div', { class: 'key-row' }, h('kbd', { text: k }), bi(zh, en)));
  }
  panel.append(grid);
  panel.append(
    h(
      'p',
      { class: 'tip' },
      bi(
        '提示：滅音武器一擊斃命不會驚動敵人；破門炸藥可擊殺門後敵人（記得退後）；霰彈槍可近距離破門。',
        'Tip: one-shot suppressed kills stay silent; breach charges kill hostiles behind the door (stand clear!); shotguns breach doors up close.',
      ),
    ),
  );
  panel.append(
    h(
      'p',
      { class: 'tip' },
      bi(
        '角色模型 "Operator character" (CC BY 4.0)，動畫 Quaternius (CC0) — 詳見 CREDITS.md',
        'Operator character model (CC BY 4.0) and Quaternius animations (CC0): see CREDITS.md',
      ),
    ),
  );
  const back = h('button', { class: 'btn ghost' }, bi('返回', 'Back'));
  back.addEventListener('click', onBack);
  panel.append(h('footer', { class: 'sheet-foot' }, back));
  return panel;
}
