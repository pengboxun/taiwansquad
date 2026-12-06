/**
 * Player-owned screen overlays (flashbang white-out, damage edge tint).
 * Plain DOM divs with inline styles so they don't depend on UI CSS.
 */
export class PlayerOverlay {
  private flash: HTMLDivElement;
  private damage: HTMLDivElement;
  private lastFlash = -1;
  private lastDmg = -1;

  constructor() {
    this.flash = document.createElement('div');
    this.flash.id = 'player-flash-overlay';
    this.flash.setAttribute(
      'style',
      'position:fixed;inset:0;pointer-events:none;z-index:60;background:#fffdf6;opacity:0;mix-blend-mode:normal;',
    );
    this.damage = document.createElement('div');
    this.damage.id = 'player-damage-overlay';
    this.damage.setAttribute(
      'style',
      'position:fixed;inset:0;pointer-events:none;z-index:59;opacity:0;' +
        'background:radial-gradient(ellipse at center, rgba(120,0,0,0) 45%, rgba(120,0,0,0.55) 80%, rgba(60,0,0,0.85) 100%);',
    );
    document.body.appendChild(this.damage);
    document.body.appendChild(this.flash);
  }

  /** 0..1 */
  setFlash(v: number): void {
    const q = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    if (q === this.lastFlash) return;
    this.lastFlash = q;
    this.flash.style.opacity = String(q);
  }

  /** 0..1 */
  setDamage(v: number): void {
    const q = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    if (q === this.lastDmg) return;
    this.lastDmg = q;
    this.damage.style.opacity = String(q);
  }

  dispose(): void {
    this.flash.remove();
    this.damage.remove();
  }
}
