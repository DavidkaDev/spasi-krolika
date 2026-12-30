import type { Account, BoardYou } from './account';
import { $, rows } from './ui';

function line(place: number, name: string, best: number, you: boolean) {
  const item = document.createElement('li');
  item.classList.toggle('you', you);
  if (you) item.setAttribute('aria-current', 'true');
  for (const [tag, text] of [
    ['i', String(place)],
    ['span', name],
    ['b', String(best)],
  ]) {
    const part = document.createElement(tag);
    part.textContent = text;
    item.append(part);
  }
  if (place <= 3) item.dataset.medal = String(place);
  return item;
}

/** Что нужно, чтобы подняться выше. */
export function goal(you: BoardYou) {
  return you.toNext ? `До ${you.nextPlace}-го места: ${rows(you.toNext)}.` : 'Ты на первом месте!';
}

export function drawBoard(account: Account) {
  const { board, name } = account;
  $('top').replaceChildren(...(board?.top ?? []).map((r) => line(r.place, r.name, r.best, r.you)));

  // Игрок не из первых мест видит свою строку отдельно, под таблицей.
  const you = board?.you;
  const outside = Boolean(you && !board!.top.some((r) => r.you));
  $('mine').replaceChildren(
    ...(outside ? [line(you!.place, account.player?.name ?? name ?? 'Ты', you!.best, true)] : []),
  );

  $('board-note').textContent = !board
    ? account.boardFailed
      ? 'Таблица сейчас недоступна. Попробуй позже.'
      : 'Загружаем…'
    : you
      ? goal(you)
      : board.top.length === 0
        ? 'Здесь пока пусто. Стань первым!'
        : name
          ? 'Пройди хотя бы один ряд, чтобы попасть в таблицу.'
          : 'Сыграй и введи имя, чтобы попасть в таблицу.';
}
