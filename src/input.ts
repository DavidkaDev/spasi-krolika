import type { Direction } from './rabbit';

// event.code не зависит от раскладки, поэтому WASD работает и на русской.
const KEYS: Record<string, Direction> = {
  ArrowUp: 'up',
  KeyW: 'up',
  Space: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
};

/** Свайп срабатывает сразу, как палец прошёл столько пикселей. */
const SWIPE = 26;

interface Handlers {
  move(dir: Direction, repeat: boolean): void;
  confirm(): void;
  back(): void;
  mute(): void;
  mic(): void;
  chat(): void;
  /** Клавиши 1, 2 и 3: помощники по порядку. */
  helper(index: number): void;
  isPlaying(): boolean;
}

export function bindInput(canvas: HTMLElement, pad: HTMLElement, on: Handlers) {
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Игрок печатает имя: буквы не должны управлять игрой.
    if (e.target instanceof HTMLInputElement) return;
    if (e.code === 'KeyM') return on.mute();
    if (e.code === 'KeyV' && !e.repeat) return on.mic();
    if (e.code === 'KeyT' && !e.repeat) {
      e.preventDefault();
      return on.chat();
    }
    if (e.code === 'Escape') return on.back();
    if (!on.isPlaying()) {
      // На кнопке в фокусе Enter и пробел нажимают саму кнопку.
      if (e.target instanceof Element && e.target.closest('button, summary')) return;
      if ((e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
        e.preventDefault();
        on.confirm();
      }
      return;
    }
    const digit = /^(?:Digit|Numpad)([1-3])$/.exec(e.code);
    if (digit && !e.repeat) return on.helper(Number(digit[1]) - 1);
    const dir = KEYS[e.code];
    if (!dir) return;
    e.preventDefault();
    on.move(dir, e.repeat);
  });

  bindTouch(canvas, on);
  bindPad(pad, on);
}

/** Касание поля: тап ведёт вперёд, свайп в свою сторону. Одно касание, один прыжок. */
function bindTouch(canvas: HTMLElement, on: Handlers) {
  let touch: { id: number; x: number; y: number; swiped: boolean } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!touch) touch = { id: e.pointerId, x: e.clientX, y: e.clientY, swiped: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!touch || touch.swiped || e.pointerId !== touch.id || !on.isPlaying()) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    if (Math.hypot(dx, dy) < SWIPE) return;
    if (Math.abs(dx) > Math.abs(dy)) on.move(dx > 0 ? 'right' : 'left', false);
    else on.move(dy > 0 ? 'down' : 'up', false);
    touch.swiped = true;
  });
  window.addEventListener('pointerup', (e) => {
    if (!touch || e.pointerId !== touch.id) return;
    if (!touch.swiped && on.isPlaying()) on.move('up', false);
    touch = null;
  });
  window.addEventListener('pointercancel', (e) => {
    if (e.pointerId === touch?.id) touch = null;
  });
}

/** Кнопки со стрелками на экране телефона: одно нажатие, один прыжок. */
function bindPad(pad: HTMLElement, on: Handlers) {
  for (const button of pad.querySelectorAll<HTMLButtonElement>('[data-dir]')) {
    const dir = button.dataset.dir as Direction;
    button.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      on.move(dir, false);
    });
    // Нажатие с клавиатуры или экранного диктора приходит без касания.
    button.addEventListener('click', (e) => {
      if (e.detail === 0) on.move(dir, false);
    });
    button.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}
