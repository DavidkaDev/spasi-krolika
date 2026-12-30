import { ROLE_NAMES, type Account } from './account';
import type { Game } from './game';
import type { ChatLine } from './online';
import { $, setButton } from './ui';

const KEEP = 50;
/** Сколько сообщение видно поверх игры, мс. */
const SHOWN = 8000;

/** Общий чат: последние сообщения поверх игры и окно, где можно написать самому. */
export class Chat {
  private online = false;
  private seen = new Set<number>();
  private note = 0;
  private readonly input = $<HTMLInputElement>('chat-text');

  constructor(private account: Account, game: Game) {
    game.onChat = (lines) => this.add(lines);
    game.onUnchat = (ids) => {
      for (const id of ids) for (const el of document.querySelectorAll(`[data-line="${id}"]`)) el.remove();
    };
    game.onSlow = (text) => this.say(text);
    $('chat-open').addEventListener('click', () => this.toggle(Boolean($('chat').hidden)));
    $('chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      if (!text) return this.toggle(false);
      if (!game.say(text)) return this.say('Нет связи');
      this.input.value = '';
      this.say('');
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.toggle(false);
    });
  }

  toggle(open: boolean) {
    if (!this.online) return;
    $('chat').hidden = !open;
    $('feed').hidden = open;
    $('chat-open').setAttribute('aria-expanded', String(open));
    $('chat-open').classList.remove('new');
    if (open) {
      this.input.focus({ preventScroll: true });
      this.scroll();
    } else {
      this.input.blur();
      $('chat-open').blur();
    }
  }

  /** Чат есть, пока игрок в общем мире. */
  setOnline(online: boolean) {
    if (online === this.online) return;
    if (!online) {
      this.toggle(false);
      this.seen.clear();
      $('chat-lines').replaceChildren();
      $('feed').replaceChildren();
    }
    this.online = online;
    $('chat-open').hidden = $('feed').hidden = !online;
  }

  private add(lines: ChatLine[]) {
    for (const line of lines) {
      // После обрыва связи сервер присылает последние сообщения ещё раз.
      if (this.seen.has(line.id)) continue;
      this.seen.add(line.id);
      $('chat-lines').append(this.draw(line, 'li', true));
      // Старые сообщения при входе поверх игры не показываем.
      if (lines.length > 1) continue;
      const fresh = this.draw(line, 'p', false);
      $('feed').append(fresh);
      while ($('feed').children.length > 4) $('feed').firstElementChild!.remove();
      window.setTimeout(() => fresh.remove(), SHOWN);
      if ($('chat').hidden) $('chat-open').classList.add('new');
    }
    while ($('chat-lines').children.length > KEEP) $('chat-lines').firstElementChild!.remove();
    this.scroll();
  }

  private draw({ id, name, role, text }: ChatLine, tag: 'li' | 'p', full: boolean) {
    const item = document.createElement(tag);
    item.dataset.line = String(id);
    const who = document.createElement('b');
    who.textContent = name;
    const what = document.createElement('span');
    what.textContent = text;
    if (role) {
      const badge = document.createElement('em');
      badge.textContent = ROLE_NAMES[role];
      item.append(badge);
    }
    item.append(who, what);
    const mine = this.account.player;
    // Админ банит всех, заместитель только обычных игроков.
    const canBan = role !== 'admin' && (mine?.role === 'admin' || (mine?.role === 'deputy' && !role));
    if (full && canBan && name !== mine?.name) item.append(this.banButton(name));
    return item;
  }

  /** Хозяин игры банит прямо из чата. Первое нажатие переспрашивает. */
  private banButton(name: string) {
    const button = document.createElement('button');
    button.type = 'button';
    setButton(button, 'ban', '');
    button.setAttribute('aria-label', `Забанить: ${name}`);
    button.addEventListener('click', async () => {
      if (!button.classList.contains('sure')) {
        button.classList.add('sure');
        setButton(button, 'ban', 'Точно?');
        window.setTimeout(() => {
          button.classList.remove('sure');
          setButton(button, 'ban', '');
        }, 3000);
        return;
      }
      const answer = await this.account.bans(name);
      this.say('error' in answer ? answer.error : `Забанен: ${name}`);
    });
    return button;
  }

  private say(text: string) {
    $('chat-note').textContent = text;
    clearTimeout(this.note);
    this.note = window.setTimeout(() => ($('chat-note').textContent = ''), 4000);
  }

  private scroll() {
    const list = $('chat-lines');
    list.scrollTop = list.scrollHeight;
  }
}
