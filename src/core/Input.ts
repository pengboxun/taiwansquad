import type { EventBus } from './Events';

/** Logical actions → KeyboardEvent.code / mouse button codes ('Mouse0' LMB, 'Mouse1' MMB, 'Mouse2' RMB). */
export const DEFAULT_BINDINGS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  crouch: ['KeyC', 'ControlLeft'],
  jump: ['Space'],
  leanLeft: ['KeyQ'],
  leanRight: ['KeyE'],
  interact: ['KeyF'],
  fire: ['Mouse0'],
  aim: ['Mouse2'],
  reload: ['KeyR'],
  primary: ['Digit1'],
  secondary: ['Digit2'],
  flashbang: ['KeyG'],
  breachCharge: ['KeyB'],
  optiwand: ['KeyV'],
  objectives: ['Tab'],
  pause: ['Escape', 'KeyP'],
} satisfies Record<string, string[]>;

export type Action = keyof typeof DEFAULT_BINDINGS;

/**
 * Keyboard/mouse state. Pointer lock is requested on the canvas.
 *  - `isDown(code)` / `down(action)`: held this frame
 *  - `pressed(code)` / `justPressed(action)`: went down since last frame (edge)
 *  - `mouseDX/mouseDY`: pixels accumulated this frame (only while locked)
 * Edge state and deltas are cleared by Game at the END of each rendered frame,
 * so read them in update() (fixedUpdate may run 0..n times per frame: use
 * `down()` there, or latch edges in update()).
 */
export class Input {
  readonly keys = new Map<string, boolean>();
  private justDown = new Set<string>();
  private justUp = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  locked = false;
  sensitivity = 0.0022; // radians per pixel
  bindings: Record<Action, string[]> = structuredClone(DEFAULT_BINDINGS);

  private el: HTMLElement;
  private events: EventBus;
  private disposers: (() => void)[] = [];

  constructor(el: HTMLElement, events: EventBus) {
    this.el = el;
    this.events = events;
    const sens = Number(localStorage.getItem('ts.sensitivity'));
    if (sens > 0) this.sensitivity = sens;

    const listen = <K extends keyof DocumentEventMap>(t: Document | Window, type: K, fn: (e: DocumentEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn as EventListener, opts);
      this.disposers.push(() => t.removeEventListener(type, fn as EventListener));
    };

    listen(window, 'keydown', (e) => {
      // Prevent browser defaults for game keys while locked (Tab focus, Space scroll, Ctrl shortcuts).
      if (this.locked && (e.code === 'Tab' || e.code === 'Space' || e.ctrlKey)) e.preventDefault();
      if (e.repeat) return;
      this.setKey(e.code, true);
    });
    listen(window, 'keyup', (e) => this.setKey(e.code, false));
    listen(window, 'blur' as keyof DocumentEventMap, () => this.releaseAll());
    listen(document, 'mousedown', (e) => {
      if (!this.locked) return;
      this.setKey(`Mouse${(e as MouseEvent).button}`, true);
    });
    listen(document, 'mouseup', (e) => this.setKey(`Mouse${(e as MouseEvent).button}`, false));
    listen(document, 'mousemove', (e) => {
      if (!this.locked) return;
      const m = e as MouseEvent;
      this.mouseDX += m.movementX;
      this.mouseDY += m.movementY;
    });
    listen(document, 'wheel', (e) => {
      if (this.locked) this.wheel += Math.sign((e as WheelEvent).deltaY);
    }, { passive: true });
    listen(document, 'contextmenu', (e) => {
      if (this.locked) e.preventDefault();
    });
    listen(document, 'pointerlockchange', () => {
      const locked = document.pointerLockElement === this.el;
      if (locked === this.locked) return;
      this.locked = locked;
      if (!locked) this.releaseAll();
      this.events.emit('pointerLockChanged', { locked });
    });
  }

  /** Must be called from a user gesture (click/keydown). Resolves false if denied. */
  async requestPointerLock(): Promise<boolean> {
    if (this.locked) return true;
    try {
      // unadjustedMovement avoids OS acceleration where supported.
      await (this.el.requestPointerLock as (o?: unknown) => Promise<void> | void).call(this.el, { unadjustedMovement: true });
    } catch {
      try {
        await this.el.requestPointerLock();
      } catch {
        return false;
      }
    }
    return true;
  }

  exitPointerLock(): void {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  isDown(code: string): boolean {
    return this.keys.get(code) === true;
  }
  pressed(code: string): boolean {
    return this.justDown.has(code);
  }
  released(code: string): boolean {
    return this.justUp.has(code);
  }
  down(a: Action): boolean {
    return this.bindings[a].some((c) => this.isDown(c));
  }
  justPressed(a: Action): boolean {
    return this.bindings[a].some((c) => this.justDown.has(c));
  }
  justReleased(a: Action): boolean {
    return this.bindings[a].some((c) => this.justUp.has(c));
  }
  /** -1..1 movement axes from WASD. x = strafe (right +), z = forward (+). */
  moveAxes(): { x: number; z: number } {
    return {
      x: (this.down('right') ? 1 : 0) - (this.down('left') ? 1 : 0),
      z: (this.down('forward') ? 1 : 0) - (this.down('back') ? 1 : 0),
    };
  }

  /** Called by Game at end of frame. */
  endFrame(): void {
    this.justDown.clear();
    this.justUp.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.wheel = 0;
  }

  private setKey(code: string, isDown: boolean) {
    const was = this.keys.get(code) === true;
    if (isDown && !was) this.justDown.add(code);
    if (!isDown && was) this.justUp.add(code);
    this.keys.set(code, isDown);
  }

  private releaseAll() {
    for (const [code, v] of this.keys) if (v) this.setKey(code, false);
  }

  dispose(): void {
    this.disposers.forEach((d) => d());
  }
}
