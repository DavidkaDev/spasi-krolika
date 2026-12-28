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
/** Чтобы прыгнуть ещё раз, не отрывая пальца, вести надо дальше. */
const SWIPE_AGAIN = 60;
/** Пока кнопка зажата, кролик прыгает с этим шагом, мс. */
const HOLD = 170;

interface Handlers {
  move(dir: Direction, repeat: boolean): void;
  confirm(): void;
  pause(): void;
  mute(): void;
  isPlaying(): boolean;
}

export function bindInput(canvas: HTMLElement, pad: HTMLElement, on: Handlers) {
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Игрок печатает имя: буквы не должны управлять игрой.
    if (e.target instanceof HTMLInputElement) return;
    if (e.code === 'KeyM') return on.mute();
    if (e.code === 'KeyP' || e.code === 'Escape') return on.pause();
    if (!on.isPlaying()) {
      // На кнопке в фокусе Enter и пробел нажимают саму кнопку.
      if (e.target instanceof Element && e.target.closest('button, summary')) return;
      if ((e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
        e.preventDefault();
        on.confirm();
      }
      return;
    }
    const dir = KEYS[e.code];
    if (!dir) return;
    e.preventDefault();
    on.move(dir, e.repeat);
  });

  bindTouch(canvas, on);
  bindPad(pad, on);
}

/** Касание поля: тап ведёт вперёд, свайп в свою сторону. */
function bindTouch(canvas: HTMLElement, on: Handlers) {
  let touch: { id: number; x: number; y: number; swiped: boolean } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!touch) touch = { id: e.pointerId, x: e.clientX, y: e.clientY, swiped: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!touch || e.pointerId !== touch.id || !on.isPlaying()) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    if (Math.hypot(dx, dy) < (touch.swiped ? SWIPE_AGAIN : SWIPE)) return;
    if (Math.abs(dx) > Math.abs(dy)) on.move(dx > 0 ? 'right' : 'left', false);
    else on.move(dy > 0 ? 'down' : 'up', false);
    touch = { id: touch.id, x: e.clientX, y: e.clientY, swiped: true };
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

/** Кнопки со стрелками на экране телефона. */
function bindPad(pad: HTMLElement, on: Handlers) {
  for (const button of pad.querySelectorAll<HTMLButtonElement>('[data-dir]')) {
    const dir = button.dataset.dir as Direction;
    let timer = 0;
    const release = () => {
      clearInterval(timer);
      button.classList.remove('held');
    };
    button.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      release();
      button.classList.add('held');
      on.move(dir, false);
      timer = window.setInterval(() => (on.isPlaying() ? on.move(dir, true) : release()), HOLD);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'])
      button.addEventListener(type, release);
    // Нажатие с клавиатуры или экранного диктора приходит без касания.
    button.addEventListener('click', (e) => {
      if (e.detail === 0) on.move(dir, false);
    });
    button.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}
