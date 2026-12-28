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

interface Handlers {
  move(dir: Direction, repeat: boolean): void;
  confirm(): void;
  pause(): void;
  mute(): void;
  isPlaying(): boolean;
}

export function bindInput(canvas: HTMLElement, on: Handlers) {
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

  // Касание: тап ведёт вперёд, свайп в нужную сторону.
  let start: { id: number; x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!start) start = { id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  window.addEventListener('pointerup', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    start = null;
    if (!on.isPlaying()) return;
    if (Math.hypot(dx, dy) < 24) on.move('up', false);
    else if (Math.abs(dx) > Math.abs(dy)) on.move(dx > 0 ? 'right' : 'left', false);
    else on.move(dy > 0 ? 'down' : 'up', false);
  });
  window.addEventListener('pointercancel', () => (start = null));
}
