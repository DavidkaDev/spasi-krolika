// Собирает public/logo.svg и public/icon.svg. Запуск: node scripts/build-logo.mjs
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const fonts = new URL('node_modules/@fontsource-variable/rubik/files/', root);
const file = readdirSync(fonts).find((f) => /rubik-cyrillic-wght-normal/.test(f));
// Шрифт встроен в SVG, поэтому логотип выглядит одинаково везде.
const font = readFileSync(new URL(file, fonts)).toString('base64');

const INK = '#22303a';
const FUR = '#fffaf0';
const PINK = '#f59bab';
const RED = '#d42f33';

/** Голова кролика, центр в (0, 0). Взгляд скошен на дорогу. */
const head = (scarfTail) => `
  <g stroke="${INK}" stroke-width="12" stroke-linejoin="round" stroke-linecap="round">
    <g transform="rotate(-12 -42 -60)">
      <ellipse cx="-42" cy="-128" rx="29" ry="80" fill="${FUR}"/>
      <ellipse cx="-42" cy="-122" rx="11" ry="52" fill="${PINK}" stroke="none"/>
    </g>
    <g transform="rotate(20 42 -60)">
      <ellipse cx="42" cy="-128" rx="29" ry="80" fill="${FUR}"/>
      <ellipse cx="42" cy="-122" rx="11" ry="52" fill="${PINK}" stroke="none"/>
    </g>
    ${scarfTail ? `<path d="M62 78 L128 96 L112 124 L58 106 Z" fill="${RED}"/>` : ''}
    <path d="M-80 66 Q0 124 80 66 L76 102 Q0 150 -76 102 Z" fill="${RED}"/>
    <path d="M0 -84 C62 -84 104 -44 104 8 C104 62 58 88 0 88 C-58 88 -104 62 -104 8 C-104 -44 -62 -84 0 -84 Z" fill="${FUR}"/>
  </g>
  <ellipse cx="-68" cy="38" rx="17" ry="11" fill="${PINK}" opacity=".65"/>
  <ellipse cx="68" cy="38" rx="17" ry="11" fill="${PINK}" opacity=".65"/>
  <g fill="${INK}">
    <ellipse cx="-38" cy="2" rx="17" ry="23"/>
    <ellipse cx="42" cy="2" rx="17" ry="23"/>
  </g>
  <g fill="#fff">
    <circle cx="-31" cy="-7" r="7"/>
    <circle cx="49" cy="-7" r="7"/>
  </g>
  <g fill="none" stroke="${INK}" stroke-width="7" stroke-linecap="round">
    <path d="M-60 -36 Q-44 -54 -24 -42"/>
    <path d="M64 -36 Q48 -54 28 -42"/>
    <path d="M-27 48 Q2 60 31 48 Q26 77 2 77 Q-22 77 -27 48 Z" fill="#8e1f2c" stroke-linejoin="round"/>
  </g>
  <path d="M-11 70 Q2 58 15 70 Q9 74 2 74 Q-5 74 -11 70 Z" fill="${PINK}"/>
  <path d="M-9 27 H13 L2 39 Z" fill="${PINK}" stroke="${PINK}" stroke-width="6" stroke-linejoin="round"/>`;

// Буква «О» в слове «КРОЛИКА» сделана автомобильным колесом.
const WHEEL = { x: 288, y: 497, r: 56 };
const spokes = [0, 72, 144, 216, 288]
  .map((a) => `<rect x="-6" y="-27" width="12" height="24" rx="4" transform="rotate(${a})"/>`)
  .join('');

const letters = `
    <text x="415" y="396" font-size="166" text-anchor="middle" letter-spacing="2" class="top">СПАСИ</text>
    <text x="${WHEEL.x - 64}" y="550" font-size="152" text-anchor="end" class="bottom">КР</text>
    <text x="${WHEEL.x + 62}" y="550" font-size="152" class="bottom">ЛИКА</text>
    <circle cx="${WHEEL.x}" cy="${WHEEL.y}" r="${WHEEL.r}" class="tyre"/>`;

const paw = (x) => `
  <g transform="translate(${x} 284)">
    <rect x="-27" y="-24" width="54" height="50" rx="24" fill="${FUR}" stroke="${INK}" stroke-width="11"/>
    <path d="M-8 6 V16 M8 6 V16" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>
  </g>`;

const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-30 -60 890 660" role="img" aria-label="Спаси кролика">
  <title>Спаси кролика</title>
  <style>
    @font-face { font-family: 'LogoRubik'; font-weight: 300 900; src: url(data:font/woff2;base64,${font}) format('woff2'); }
    text { font-family: 'LogoRubik', 'Rubik Variable', Rubik, sans-serif; font-weight: 900; }
    .outline * { fill: ${INK}; stroke: ${INK}; stroke-width: 34px; stroke-linejoin: round; }
    .fill .top { fill: ${FUR}; }
    .fill .bottom { fill: #ffc21a; }
    .fill .tyre { fill: #11181d; stroke: #5d6b75; stroke-width: 5px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: no-preference) {
      .spin { animation: spin 1.8s linear infinite; }
    }
  </style>
  <g transform="translate(415 164)">${head(false)}
  </g>
  <!-- Подложка закрывает просветы между буквами. -->
  <path d="M350 279 H488 V400 H350 Z M694 454 H726 V530 H694 Z M98 486 H118 V510 H98 Z" fill="${INK}"/>
  <g class="outline" transform="translate(0 9)">${letters}
  </g>
  <g class="outline">${letters}
  </g>
  <g class="fill">${letters}
  </g>
  <g transform="translate(${WHEEL.x} ${WHEEL.y})"><g class="spin">
    <path d="M-46 0 A46 46 0 0 1 0 -46 M46 0 A46 46 0 0 1 0 46" fill="none" stroke="#8b9aa5" stroke-width="6" stroke-linecap="round"/>
    <circle r="36" fill="#e6ebef"/>
    <g fill="${INK}">${spokes}</g>
    <circle r="9" fill="${RED}"/>
  </g></g>${paw(318)}${paw(512)}
</svg>
`;

const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#8fcf5a"/>
  <g transform="translate(250 318) scale(1.26)">${head(true)}
  </g>
</svg>
`;

mkdirSync(new URL('public/', root), { recursive: true });
writeFileSync(new URL('public/logo.svg', root), logo);
writeFileSync(new URL('public/icon.svg', root), icon);
