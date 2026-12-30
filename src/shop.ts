import costumes from '../server/costumes.json';
import helpers from '../server/helpers.json';
import type { Account } from './account';
import type { Game } from './game';
import { $, carrots, setButton, type Icon } from './ui';

/** Готовые цвета; любой другой выбирается в палитре. */
const COLORS: [string, string][] = [
  ['#fbf7f0', 'Белый'],
  ['#9aa3ad', 'Серый'],
  ['#4a4550', 'Чёрный'],
  ['#c98a4b', 'Рыжий'],
  ['#ffd23f', 'Жёлтый'],
  ['#ff8fb8', 'Розовый'],
  ['#5cc46b', 'Зелёный'],
  ['#4d9fff', 'Синий'],
  ['#a06bff', 'Фиолетовый'],
];

/** Магазин: скины и цвет сразу видно на кролике, помощники лежат про запас. */
export class Shop {
  private index = 0;
  private busy = false;
  private message = '';
  private tab: 'skins' | 'helpers' = 'skins';
  private color = COLORS[0][0];
  private saving = 0;
  private readonly custom = $<HTMLInputElement>('any-color');

  constructor(private account: Account, private game: Game, private signIn: () => void) {
    $('prev').addEventListener('click', () => this.move(-1));
    $('next').addEventListener('click', () => this.move(1));
    $('take').addEventListener('click', () => void this.take());
    for (const tab of ['skins', 'helpers'] as const)
      $(`tab-${tab}`).addEventListener('click', () => {
        this.tab = tab;
        this.message = '';
        this.draw();
      });
    $('goods').append(
      ...helpers.map(({ id, name, text }) => {
        const item = document.createElement('li');
        const icon = document.createElement('span');
        setButton(icon, id as Icon, '');
        const about = document.createElement('p');
        const title = document.createElement('b');
        title.textContent = name;
        const stock = document.createElement('small');
        stock.dataset.stock = id;
        about.append(title, stock, document.createElement('br'), text);
        const buy = document.createElement('button');
        buy.type = 'button';
        buy.className = 'secondary';
        buy.dataset.buy = id;
        buy.addEventListener('click', () => void this.buyHelper(id));
        item.append(icon, about, buy);
        return item;
      }),
    );

    $('colors').prepend(
      ...COLORS.map(([color, name]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'swatch';
        button.dataset.color = color;
        button.style.background = color;
        button.title = name;
        button.setAttribute('aria-label', name);
        button.addEventListener('click', () => this.paint(color));
        return button;
      }),
    );
    this.custom.addEventListener('input', () => this.paint(this.custom.value));
  }

  open() {
    const { player } = this.account;
    this.index = Math.max(0, costumes.findIndex((c) => c.id === player?.costume));
    this.color = player?.color ?? COLORS[0][0];
    this.message = '';
    this.draw();
  }

  draw() {
    const player = this.account.player;
    const item = costumes[this.index];
    this.game.wear(item.id);
    this.game.paint(this.color);

    const balance = player?.balance ?? 0;
    const owned = player?.owned.includes(item.id) ?? false;
    const missing = item.price - balance;
    const take = $<HTMLButtonElement>('take');

    setButton($('balance'), 'carrot', `У тебя ${carrots(balance)}`);
    $('costume').textContent = item.name;
    $('position').textContent = `${this.index + 1} из ${costumes.length}`;
    $('shop-message').textContent = this.message;

    const skins = this.tab === 'skins';
    $('tab-skins').setAttribute('aria-pressed', String(skins));
    $('tab-helpers').setAttribute('aria-pressed', String(!skins));
    $('costumes').hidden = take.hidden = $('colors').hidden = !skins;
    $('goods').hidden = skins;
    for (const { id, name, price } of helpers) {
      const buy = $('goods').querySelector<HTMLButtonElement>(`[data-buy="${id}"]`)!;
      setButton(buy, 'carrot', String(price));
      buy.setAttribute('aria-label', `Купить: ${name}, ${carrots(price)}`);
      buy.disabled = this.busy || !player || balance < price;
      const stock = player?.helpers?.[id] ?? 0;
      $('goods').querySelector(`[data-stock="${id}"]`)!.textContent = stock ? `есть ${stock}` : '';
    }

    const worn = player?.costume === item.id;
    // Гость может всё примерить, а покупает после входа.
    take.disabled = this.busy || worn || (Boolean(player) && !owned && missing > 0);
    if (!player) setButton(take, 'user', 'Войди, чтобы купить');
    else if (worn) setButton(take, 'check', 'Уже на кролике');
    else if (owned) setButton(take, 'shirt', 'Надеть');
    else setButton(take, 'carrot', missing > 0 ? `Нужно ещё ${carrots(missing)}` : `Купить: ${carrots(item.price)}`);

    for (const button of $('colors').querySelectorAll<HTMLElement>('[data-color]'))
      button.setAttribute('aria-pressed', String(button.dataset.color === this.color));
    this.custom.value = this.color;
  }

  /** Красит сразу, а сохраняет, когда игрок перестал перебирать цвета. */
  private paint(color: string) {
    this.color = color;
    this.message = '';
    this.draw();
    clearTimeout(this.saving);
    this.saving = window.setTimeout(async () => {
      const error = await this.account.change('color', { color });
      if (error && this.color === color) {
        this.message = error;
        $('shop-message').textContent = error;
      }
    }, 400);
  }

  private move(step: number) {
    this.index = (this.index + step + costumes.length) % costumes.length;
    this.message = '';
    this.draw();
  }

  private async buyHelper(item: string) {
    this.busy = true;
    this.message = '';
    this.draw();
    const error = await this.account.change('helper', { item });
    this.busy = false;
    this.message = error ?? 'Куплено! Нажми на него во время игры.';
    if (!$('shop').hidden) this.draw();
  }

  private async take() {
    if (!this.account.player) return this.signIn();
    const { id } = costumes[this.index];
    const owned = this.account.player?.owned.includes(id);
    this.busy = true;
    this.message = '';
    this.draw();
    const error = await this.account.change(owned ? 'costume' : 'buy', { costume: id });
    this.busy = false;
    this.message = error ?? (owned ? 'Готово, кролик переоделся!' : 'Куплено! Костюм уже на кролике.');
    // Ответ мог прийти, когда игрок уже вышел из этого окна.
    if (!$('shop').hidden) this.draw();
  }
}
