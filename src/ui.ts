export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const rules = new Intl.PluralRules('ru');

/** word(3, 'ряд', 'ряда', 'рядов') → «ряда» */
export function word(n: number, one: string, few: string, many: string) {
  const form = rules.select(n);
  return form === 'one' ? one : form === 'few' ? few : many;
}

/** plural(3, 'ряд', 'ряда', 'рядов') → «3 ряда» */
export const plural = (n: number, one: string, few: string, many: string) => `${n} ${word(n, one, few, many)}`;

export const carrots = (n: number) => plural(n, 'морковка', 'морковки', 'морковок');
export const rows = (n: number) => plural(n, 'ряд', 'ряда', 'рядов');

/** Иконки кнопок: линии на поле 24×24. */
const ICONS = {
  play: '<path d="M7 4.500v15l12-7.500Z" fill="currentColor" />',
  again: '<path d="M20 12a8 8 0 1 1-2.500-5.800M20 3v5h-5" />',
  eye: '<path d="M2 12c2.500-4.500 6-6.500 10-6.500s7.500 2 10 6.500c-2.500 4.500-6 6.500-10 6.500S4.500 16.500 2 12Z" /><circle cx="12" cy="12" r="3" />',
  trophy: '<path d="M7 4h10v6a5 5 0 0 1-10 0ZM7 6H3.500c0 3.500 1.500 5 4 5.500M17 6h3.500c0 3.500-1.500 5-4 5.500M12 15v5M8 20h8" />',
  shirt: '<path d="m8.500 3.500-6 3.500 2 4.500 2.500-1V20h10v-9.500l2.500 1 2-4.500-6-3.500c-1 2-6 2-7 0Z" />',
  carrot: '<path d="M13.500 8c-4 0-8 6-9.500 12 6-1.500 12-5.500 12-9.500 0-1.500-1-2.500-2.500-2.500ZM14 8c-.5-2 0-3.500 1-5M16 10.500c2 .3 3.500-.3 5-1.500M15 9l4.500-4.500M9 12l2 2M7 16l1.500 1.500" />',
  home: '<path d="m3 11 9-7.500 9 7.500M6 9.500V20h12V9.500M10 20v-5.500h4V20" />',
  close: '<path d="M6 6l12 12M18 6 6 18" />',
  back: '<path d="M20 12H4M10.500 5.500 4 12l6.500 6.500" />',
  next: '<path d="M4 12h16M13.500 5.500 20 12l-6.500 6.500" />',
  prev: '<path d="m15 4.500-7.500 7.500 7.500 7.500" />',
  forth: '<path d="m9 4.500 7.500 7.500L9 19.500" />',
  check: '<path d="m4.500 12.500 5 5 10-11" />',
  user: '<circle cx="12" cy="8" r="4" /><path d="M4.500 20.500c0-4.500 3.500-6.500 7.500-6.500s7.500 2 7.500 6.500" />',
  swap: '<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" />',
  lock: '<rect x="5" y="10.500" width="14" height="10" rx="2.500" /><path d="M8 10.500V7.500a4 4 0 0 1 8 0v3M12 14.500v2" />',
  film: '<rect x="2.500" y="5" width="19" height="14" rx="3" /><path d="M10 9v6l5-3Z" fill="currentColor" />',
  voice: '<path d="M4 9.500v5h3.500L12 19V5L7.500 9.500Z" /><path d="M15.500 9a4.500 4.500 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11" />',
  silent: '<path d="M4 9.500v5h3.500L12 19V5L7.500 9.500ZM16 9.500l5 5M21 9.500l-5 5" />',
  flag: '<path d="M5 21V4M5 4.500c5-2.500 8 2.500 14 0v9c-6 2.500-9-2.500-14 0" />',
  clock: '<circle cx="12" cy="12" r="8.500" /><path d="M12 7v5l3.500 2" />',
  chat: '<path d="M4 5h16a1.500 1.500 0 0 1 1.500 1.500v9A1.500 1.500 0 0 1 20 17h-8l-5 4v-4H4a1.500 1.500 0 0 1-1.500-1.500v-9A1.500 1.500 0 0 1 4 5ZM7.500 11h.010M12 11h.010M16.500 11h.010" />',
  shield: '<path d="M12 3 4.500 6v6c0 4.500 3.200 7.500 7.500 9 4.300-1.500 7.500-4.500 7.500-9V6Z" /><path d="m8.500 12 2.500 2.500 4.500-5" />',
  ghost: '<path d="M5 20.500V11a7 7 0 0 1 14 0v9.500l-2.300-1.800-2.400 1.800-2.300-1.800-2.300 1.800-2.400-1.800Z" /><path d="M9.500 11v.010M14.500 11v.010" />',
  wings: '<path d="M12 18c-1-6-4-10-10-11 0 5 1.500 8 4 9 1.500.8 3.500 1 6 2ZM12 18c1-6 4-10 10-11 0 5-1.500 8-4 9-1.500.8-3.500 1-6 2Z" />',
  ban: '<circle cx="12" cy="12" r="8.500" /><path d="m6 6 12 12" />',
  help: '<circle cx="12" cy="12" r="9" /><path d="M9.500 9.500a2.600 2.600 0 1 1 3.700 2.400c-.8.400-1.200.9-1.200 1.900M12 17v.010" />',
  erase: '<path d="M8.500 5.500H20a1.500 1.500 0 0 1 1.500 1.500v10a1.500 1.500 0 0 1-1.500 1.500H8.500L2.500 12ZM11.500 9.500l5 5M16.500 9.500l-5 5" />',
};
export type Icon = keyof typeof ICONS;

/** Ставит на кнопку иконку и подпись. Без подписи остаётся одна иконка. */
export function setButton(button: HTMLElement, icon: Icon, text: string) {
  const key = `${icon} ${text}`;
  if (button.dataset.shown === key) return;
  button.dataset.shown = key;
  button.innerHTML = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg>`;
  if (!text) return;
  const label = document.createElement('span');
  label.textContent = text;
  button.append(label);
}

/** Иконки для кнопок, чей текст написан прямо в index.html. */
export function drawIcons() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-icon]'))
    setButton(el, el.dataset.icon as Icon, el.textContent!.trim());
}
