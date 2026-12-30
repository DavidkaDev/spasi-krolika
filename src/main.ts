import '@fontsource-variable/rubik';
import './style.css';
import helpers from '../server/helpers.json';
import { Account, ROLE_NAMES } from './account';
import { showRewardedAd } from './ads';
import { drawBoard, goal } from './board';
import { Chat } from './chat';
import { CFG, levelOf } from './config';
import { Game, type Snapshot } from './game';
import { bindInput } from './input';
import type { HelperId } from './online';
import { Shop } from './shop';
import { $, carrots as carrotsText, drawIcons, type Icon, plural, rows, setButton, word } from './ui';
import { Voice } from './voice';

drawIcons();

const canvas = $<HTMLCanvasElement>('scene');
const game = new Game(canvas);
const account = new Account();
const shop = new Shop(account, game, () => {
  show('main');
  openForm('sign', account.name ?? '');
});
const voice = new Voice(game.sound);
const chat = new Chat(account, game);

const muteButton = $<HTMLButtonElement>('mute');
const micButton = $<HTMLButtonElement>('mic');
const musicButton = $<HTMLButtonElement>('music');
const quitButton = $<HTMLButtonElement>('quit');
const action = $<HTMLButtonElement>('action');
const nameForm = $<HTMLFormElement>('name-form');
const nameInput = $<HTMLInputElement>('name');
const saveButton = $<HTMLButtonElement>('name-save');
const nameError = $('name-error');
const help = $<HTMLDetailsElement>('help');

/** Открытая форма: вход по имени или новый PIN для уже вошедшего игрока. */
let form: 'sign' | 'pin' | null = null;
/** Игрок нажал «Играть»: после входа сразу начинаем забег. */
let wantsPlay: 'play' | 'watch' | null = null;
let sending = false;
/** Имя подтверждено, вводим PIN: цифры нажимают в самой игре, без клавиатуры телефона. */
let entering: { name: string; exists: boolean } | null = null;
let code = '';
/** На широком экране таблица рекордов стоит сбоку, на узком открывается кнопкой. */
const wide = matchMedia('(min-width: 1140px)');
let view: 'main' | 'shop' | 'board' | 'bans' = 'main';
let shown: Snapshot = game.snapshot();

/** Подсказка закрывает дорогу впереди, поэтому исчезает ещё на стартовой траве. */
const TAUGHT_KEY = 'rabbit-run.taught';
let hopsToLearn = localStorage.getItem(TAUGHT_KEY) ? 0 : 2;

const asking = () => form !== null;

const REASONS: Record<NonNullable<Snapshot['reason']>, string> = {
  offline: 'Нет связи с игрой. Проверь интернет и попробуй ещё раз.',
  denied: 'Нужно снова войти.',
  full: 'Сейчас нет свободных мест. Попробуй чуть позже.',
  replaced: 'Игра продолжилась в другой вкладке.',
  banned: 'Тебя забанили за плохое поведение.',
  idle: 'Кролик слишком долго стоял на месте.',
};

function draw() {
  const { state, score, best, carrots, isRecord, secondsLeft, online, players, reason, watched } = shown;
  const resting = state === 'menu' || state === 'over';
  const offering = state === 'offer';
  const joining = state === 'joining';
  const watching = state === 'watching';
  const formOpen = asking();
  const boardOnly = view === 'board' && !wide.matches;

  // До игры слева сверху все морковки игрока, во время забега собранные в нём.
  $('score').hidden = $('best-line').hidden = resting || watching || (joining && !online);
  $('score').textContent = String(score);
  $('best').textContent = String(best);
  $('level').textContent = String(levelOf(score));
  if (state !== 'playing') $('level-up').hidden = true;
  $('carrots').textContent = String(resting || watching ? account.carrots : carrots);
  $('players').hidden = !online || state === 'over';
  $('players').textContent = `Онлайн: ${players}`;

  // Название видно и в меню, и в окошке входа.
  $('logo').hidden = state !== 'menu' && !formOpen;
  $('logo').classList.toggle('small', formOpen);
  $('thanks').textContent = account.name ? `Спасибо за игру, ${account.name}!` : 'Спасибо за игру!';
  quitButton.hidden = state !== 'playing' && state !== 'crashed' && !offering;
  $('pad').hidden = state !== 'playing';
  $('hint').hidden = state !== 'playing' || hopsToLearn <= 0;

  // Новый забег начинается за доли секунды: окно ожидания нужно, только если связь медленная.
  $('panel').classList.toggle('late', joining && online);
  $('panel').hidden = !(resting || joining || offering) || view === 'shop' || view === 'bans' || boardOnly;
  $('shop').hidden = view !== 'shop';
  $('bans').hidden = view !== 'bans';
  $('board').hidden = !resting || view === 'shop' || view === 'bans' || !(wide.matches || boardOnly);
  $('board-close').hidden = wide.matches;
  $('watch-bar').hidden = !watching;
  $('watch-prev').hidden = $('watch-next').hidden = !watched;
  $('watch-name').textContent = watched?.name ?? 'Сейчас никто не бежит';
  $('watch-score').textContent = watched ? `Сейчас: ${watched.score}. Рекорд: ${rows(watched.best)}` : 'Можно начать первым';

  $('shop-open').hidden = !resting || formOpen || online;
  $('bans-open').hidden = !resting || formOpen || !account.player?.role;
  $('board-open').hidden = !resting || formOpen || wide.matches;
  $('watch').hidden = !resting || formOpen;
  $('to-menu').hidden = !joining && state !== 'over';
  if (joining) setButton($('to-menu'), 'close', 'Отмена');
  else setButton($('to-menu'), 'home', 'В меню');
  $('note').hidden = formOpen || !resting || !reason;
  if (reason) $('note').textContent = REASONS[reason];

  const typing = form === 'pin' || entering !== null;
  nameForm.hidden = !formOpen || typing;
  $('keypad').hidden = !formOpen || !typing;
  $('keypad').classList.toggle('busy', sending);
  [...$('dots').children].forEach((dot, i) => dot.classList.toggle('on', i < code.length));
  $('name-error').hidden = !formOpen;
  $('cancel').hidden = !formOpen;
  if (entering) setButton($('cancel'), 'back', 'Другое имя');
  else setButton($('cancel'), 'close', 'Отмена');
  saveButton.disabled = sending;
  $('offer').hidden = !offering;
  action.hidden = formOpen || offering || joining;
  help.hidden = formOpen || state !== 'menu';
  // В меню название показывает логотип, заголовок остаётся для экранных дикторов.
  $('title').classList.toggle('visually-hidden', state === 'menu' && !form);
  // В меню правила показывают картинки.
  const finished = state === 'over' && !formOpen;
  $('text').hidden = finished || (state === 'menu' && !form);
  $('result').hidden = $('thanks').hidden = !finished;

  if (entering) {
    $('title').textContent = entering.exists ? `Привет, ${entering.name}!` : `Рады знакомству, ${entering.name}!`;
    $('text').textContent = entering.exists
      ? 'Введи свои 4 цифры.'
      : 'Придумай 4 цифры и запомни их: с ними ты войдёшь с любого устройства.';
  } else if (form === 'pin') {
    $('title').textContent = 'Новые 4 цифры';
    $('text').textContent = 'С именем и этими цифрами ты войдёшь с любого устройства.';
  } else if (form === 'sign') {
    $('title').textContent = 'Кто играет?';
    $('text').textContent = 'Имя увидят другие игроки.';
  } else if (state === 'menu') {
    $('title').textContent = 'Спаси кролика';
    setButton(action, 'play', 'Играть');
  } else if (joining) {
    $('title').textContent = 'Выходим на дорогу';
    $('text').textContent = online && score ? 'Возвращаемся на дорогу…' : 'Заходим…';
  } else if (offering) {
    $('title').textContent = 'Кролика сбили';
    $('text').textContent = `Пройдено: ${rows(score)}. ${
      levelOf(score) > 1 ? 'Теперь можно возрождаться сколько угодно раз.' : 'Можно продолжить с этого места.'
    }`;
    $('seconds').textContent = String(secondsLeft);
    $('time-bar').style.transform = `scaleX(${(secondsLeft - 1) / (CFG.reviveSeconds - 1)})`;
  } else if (state === 'over') {
    $('title').textContent = isRecord ? 'Новый рекорд!' : 'Забег окончен';
    $('result-rows').textContent = String(score);
    $('rows-word').textContent = word(score, 'ряд', 'ряда', 'рядов');
    $('result-carrots').textContent = String(carrots);
    $('carrots-word').textContent = word(carrots, 'морковка', 'морковки', 'морковок');
    setButton(action, 'again', 'Ещё раз');
  }

  const you = account.board?.you;
  $('place').hidden = state !== 'over' || formOpen || wide.matches || !you;
  if (you) $('place').textContent = `Твоё место: ${you.place}. ${goal(you)}`;

  drawAccount(state !== 'menu' || formOpen);
  drawBoard(account);
  drawHelpers();
  chat.setOnline(shown.online);
  if (view === 'shop') shop.draw();
  game.sound.setQuiet(state === 'crashed' || offering || state === 'ad' || state === 'over' || voice.talking.length > 0);
  drawVoice();
  fit();
}

/** Помощники во время игры: число про запас или цена в морковках. */
function drawHelpers() {
  $('helpers').hidden = shown.state !== 'playing';
  const { player } = account;
  for (const { id, name, price, text } of helpers) {
    const button = $<HTMLButtonElement>(`helper-${id}`);
    const stock = player?.helpers?.[id] ?? 0;
    const active = (id === 'shield' && shown.shield > 0) || (id === 'ghost' && shown.ghost);
    button.disabled = active || shown.asked !== null || (!stock && (player?.balance ?? 0) < price);
    button.classList.toggle('on', active);
    const badge = button.querySelector('b')!;
    badge.textContent = stock ? `×${stock}` : String(price);
    badge.classList.toggle('price', !stock);
    button.title = `${name}: ${text}`;
    button.setAttribute('aria-label', `${name}. ${text}. ${stock ? `Есть ${stock}` : `Цена: ${carrotsText(price)}`}`);
  }
}
for (const { id, name } of helpers) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = `helper-${id}`;
  setButton(button, id as Icon, name);
  button.append(document.createElement('b'));
  button.addEventListener('click', () => {
    game.help(id as HelperId);
    button.blur();
  });
  $('helpers').append(button);
}
game.onHelped = () => void account.sync();
game.onNews = (title, text) => banner(title, text);

/** Кнопка микрофона и имена тех, кого слышно. Нажатие на имя выключает этого игрока. */
function drawVoice() {
  micButton.hidden = !shown.online;
  micButton.setAttribute('aria-pressed', String(voice.mic === 'on'));
  micButton.classList.toggle('busy', voice.mic === 'asking');
  micButton.title = voice.mic === 'on' ? 'Выключить микрофон' : 'Включить микрофон';
  const talking = shown.online ? voice.talking.slice(0, 3) : [];
  const key = JSON.stringify(talking);
  if ($('voices').dataset.shown === key) return;
  $('voices').dataset.shown = key;
  $('voices').replaceChildren(
    ...talking.map(({ name, silenced }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.setAttribute('aria-pressed', String(!silenced));
      button.title = silenced ? 'Слышать игрока' : 'Не слышать игрока';
      setButton(button, silenced ? 'silent' : 'voice', name);
      button.addEventListener('click', () => {
        voice.silence(name);
        button.blur();
      });
      return button;
    }),
  );
}

let noteTimer = 0;
async function toggleMic() {
  if (!shown.online) return;
  game.sound.unlock();
  const error = await voice.toggle();
  const text = error ?? (voice.mic === 'on' ? 'Тебя слышат все игроки' : '');
  $('mic-note').textContent = text;
  $('mic-note').hidden = !text;
  clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => ($('mic-note').hidden = true), 4000);
}

/** Кролик занимает место, которое осталось над панелью. */
function fit() {
  const panel = ['panel', 'shop', 'bans', 'board', 'watch-bar']
    .filter((id) => !(id === 'board' && wide.matches))
    .map((id) => $(id).getBoundingClientRect())
    .find((box) => box.height > 0);
  game.clearTop = panel?.top ?? Infinity;
}
const panels = new ResizeObserver(fit);
for (const id of ['panel', 'shop', 'bans', 'board', 'watch-bar']) panels.observe($(id));
window.addEventListener('resize', fit);

function drawAccount(hidden: boolean) {
  const { name, player, status } = account;
  $('account').hidden = hidden || !name;
  if (!name) return;
  const locked = status === 'locked';
  $('player').textContent = player?.name ?? name;
  $('role').hidden = !player?.role;
  if (player?.role) $('role').textContent = ROLE_NAMES[player.role];
  // Соединение открыто от имени этого игрока: сменить его можно в меню.
  $('switch').hidden = shown.online;
  setButton($('switch'), locked ? 'user' : 'swap', locked ? 'Войти' : 'Другой игрок');
  $('set-pin').hidden = shown.online || locked || player?.hasPin === undefined;
  setButton($('set-pin'), 'lock', player?.hasPin ? 'Сменить PIN' : 'Придумать PIN');
  $('stats').textContent = locked
    ? 'Войди, чтобы игры снова сохранялись.'
    : status === 'offline'
      ? 'Нет связи с сервером. Проверь интернет.'
      : player?.hasPin === false
        ? 'Придумай PIN, чтобы входить с других устройств.'
        : player
          ? `Рекорд: ${rows(player.best)}. Сыграно: ${plural(player.games, 'игра', 'игры', 'игр')}.`
          : 'Сохраняем…';

  $('history').hidden = !player?.recent.length;
  const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('recent').replaceChildren(
    ...(player?.recent ?? []).map((g) => {
      const item = document.createElement('li');
      const when = document.createElement('span');
      when.textContent = date.format(g.playedAt);
      const result = document.createElement('b');
      result.textContent = rows(g.score);
      item.append(when, result);
      return item;
    }),
  );
}

/** Надевает на кролика то, что сохранено в аккаунте. */
function dress() {
  game.wear(account.player?.costume ?? 'classic');
  game.paint(account.player?.color ?? '#fbf7f0');
}

function show(next: typeof view) {
  view = next;
  game.setShowcase(view === 'shop');
  if (view === 'shop') shop.open();
  else dress();
  draw();
}

game.onChange = (snapshot) => {
  // Сервер не узнал устройство: проверяем вход, чтобы предложить ввести PIN.
  if (snapshot.reason === 'denied' && shown.reason !== 'denied') void account.sync();
  shown = snapshot;
  voice.setOnline(snapshot.online, () => account.token());
  if (!snapshot.online) $('mic-note').hidden = true;
  if (snapshot.state === 'playing' && news) {
    banner(...news);
    news = null;
  }
  draw();
};
voice.onChange = () => draw();
/** Что показать в начале нового забега. */
let news: [string, string] | null = null;
game.onRestart = (score, isRecord) => {
  news = [isRecord ? 'Новый рекорд!' : 'Ещё раз!', `Пройдено: ${rows(score)}`];
};
let boomTimer = 0;
game.onCrash = () => {
  const box = $('boom');
  // Скрываем и показываем заново, чтобы надпись выскочила и в следующий раз.
  box.hidden = true;
  void box.offsetWidth;
  box.hidden = false;
  clearTimeout(boomTimer);
  boomTimer = window.setTimeout(() => (box.hidden = true), 1100);
};
game.onLevel = (level) =>
  banner(`Уровень ${level}!`, level === 2 ? 'Теперь возрождайся сколько угодно' : 'Машины едут быстрее');

let bannerTimer = 0;
function banner(title: string, text: string) {
  const box = $('level-up');
  box.querySelector('b')!.textContent = title;
  box.querySelector('span')!.textContent = text;
  // Скрываем и показываем заново, чтобы появление проигралось и в следующий раз.
  box.hidden = true;
  requestAnimationFrame(() => (box.hidden = game.state !== 'playing'));
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => (box.hidden = true), 2800);
}
game.onSaved = () => void account.sync();
account.onChange = () => {
  if (account.player) game.raiseBest(account.player.best);
  if (view !== 'shop') dress();
  draw();
};

// ---------- Вход ----------

function openForm(next: typeof form, name = '') {
  form = next;
  nameInput.value = name;
  entering = null;
  code = '';
  nameError.textContent = '';
  draw();
  if (next !== 'pin') nameInput.focus({ preventScroll: true });
}

function closeForm() {
  suggest([]);
  form = entering = null;
  code = nameInput.value = nameError.textContent = '';
  nameInput.blur();
  draw();
}

/** Подсказки: имена уже созданных игроков. Нажатие сразу ведёт к вводу PIN. */
function suggest(names: string[]) {
  $('names').hidden = !names.length;
  $('names').replaceChildren(
    ...names.map((name) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      setButton(button, 'user', name);
      button.addEventListener('click', () => {
        nameInput.value = name;
        nameForm.requestSubmit();
      });
      return button;
    }),
  );
}

let asked = 0;
let typingTimer = 0;
nameInput.addEventListener('input', () => {
  const id = ++asked;
  clearTimeout(typingTimer);
  typingTimer = window.setTimeout(async () => {
    const text = nameInput.value.trimStart();
    const names = text ? await account.suggest(text) : [];
    // Пока шёл ответ, игрок мог напечатать дальше или уйти из формы.
    if (id === asked && !nameForm.hidden && !sending) suggest(names);
  }, 200);
});

nameForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (sending) return;
  asked++;
  const name = Account.cleanName(nameInput.value);
  let error = Account.nameError(name);
  if (!error) {
    sending = true;
    nameError.textContent = '';
    draw();
    const answer = await account.exists(name);
    sending = false;
    if ('error' in answer) error = answer.error;
    // Пока шёл запрос, форму могли закрыть.
    else if (asking()) entering = { name, exists: answer.exists };
  }
  nameInput.setAttribute('aria-invalid', String(Boolean(error)));
  nameError.textContent = error ?? '';
  code = '';
  if (!error) nameInput.blur();
  suggest([]);
  draw();
  if (error) nameInput.focus();
});

/** Цифра или стирание последней. После четвёртой цифры PIN уходит сам. */
function typeDigit(key: string) {
  if (sending) return;
  nameError.textContent = '';
  code = key === 'back' ? code.slice(0, -1) : (code + key).slice(0, 4);
  draw();
  if (code.length === 4) void sendCode();
}

async function sendCode() {
  sending = true;
  draw();
  const pin = code;
  let error: string | null;
  if (entering) {
    const { name } = entering;
    // Рекорд гостя переходит в аккаунт, рекорд другого игрока не переходит.
    const mine = !account.name || account.name.toLowerCase() === name.toLowerCase();
    error = await account.signIn(name, pin, mine ? game.snapshot().best : 0);
    if (!error && !mine) {
      game.resetBest();
      game.raiseBest(account.player?.best ?? 0);
    }
  } else error = await account.change('pin', { pin });
  sending = false;
  code = '';
  if (error) {
    nameError.textContent = error;
    return draw();
  }
  const join = wantsPlay;
  wantsPlay = null;
  closeForm();
  if (join) void play(join === 'watch');
}

for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back']) {
  const button = document.createElement(key ? 'button' : 'span');
  if (button instanceof HTMLButtonElement) {
    button.type = 'button';
    button.className = 'secondary';
    if (key === 'back') {
      setButton(button, 'erase', '');
      button.setAttribute('aria-label', 'Стереть');
    } else button.textContent = key;
    button.addEventListener('click', () => typeDigit(key));
  }
  $('digits').append(button);
}
// На компьютере цифры можно набрать и на клавиатуре.
window.addEventListener('keydown', (e) => {
  if ($('keypad').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^\d$/.test(e.key)) typeDigit(e.key);
  else if (e.key === 'Backspace') typeDigit('back');
});

$('switch').addEventListener('click', () => openForm('sign', account.status === 'locked' ? account.name! : ''));
$('set-pin').addEventListener('click', () => openForm('pin'));
$('cancel').addEventListener('click', () => {
  if (sending) return;
  // С экрана цифр возвращаемся к имени.
  if (entering) {
    entering = null;
    code = nameError.textContent = '';
    draw();
    return nameInput.focus({ preventScroll: true });
  }
  wantsPlay = null;
  closeForm();
});

// ---------- Кнопки ----------

$('shop-open').addEventListener('click', () => show('shop'));
$('shop-close').addEventListener('click', () => show('main'));
// ---------- Баны ----------

const banName = $<HTMLInputElement>('ban-name');

/** Строка с именем и кнопкой; без текста кнопки только имя. */
function person(name: string, text: string, act: () => void) {
  const item = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = name;
  item.append(label);
  if (text) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = text;
    button.addEventListener('click', act);
    item.append(button);
  }
  return item;
}

async function drawBans(name?: string, on = true, act: 'ban' | 'deputy' = 'ban') {
  const answer = await (act === 'deputy' ? account.deputy(name!, on) : account.bans(name, on));
  if ('error' in answer) {
    $('ban-message').textContent = answer.error;
    return;
  }
  const done = act === 'deputy' ? (on ? 'Теперь заместитель' : 'Больше не заместитель') : on ? 'Забанен' : 'Прощён';
  $('ban-message').textContent = name ? `${done}: ${name}` : answer.names.length ? '' : 'Пока никто не забанен.';
  // Назначает и снимает заместителей только админ.
  const boss = account.player?.role === 'admin';
  $('make-deputy').hidden = !boss;
  $('deputies-title').hidden = $('deputies').hidden = !answer.deputies.length;
  $('banned-title').hidden = !answer.names.length;
  $('deputies').replaceChildren(...answer.deputies.map((deputy) => person(deputy, boss ? 'Снять' : '', () => void drawBans(deputy, false, 'deputy'))));
  if (name) void account.loadBoard();
  if (name && on) banName.value = '';
  $('banned').replaceChildren(
    ...answer.names.map((banned) => person(banned, 'Разбанить', () => void drawBans(banned, false))),
  );
}

let banAsked = 0;
banName.addEventListener('input', async () => {
  const id = ++banAsked;
  const text = banName.value.trim();
  const names = text ? await account.suggest(text) : [];
  if (id !== banAsked) return;
  $('ban-names').hidden = !names.length;
  $('ban-names').replaceChildren(
    ...names.map((name) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      setButton(button, 'user', name);
      button.addEventListener('click', () => {
        banName.value = name;
        $('ban-names').hidden = true;
      });
      return button;
    }),
  );
});
$('ban-form').addEventListener('submit', (e) => {
  e.preventDefault();
  banAsked++;
  $('ban-names').hidden = true;
  const name = Account.cleanName(banName.value);
  if (name) void drawBans(name);
});
$('make-deputy').addEventListener('click', () => {
  banAsked++;
  $('ban-names').hidden = true;
  const name = Account.cleanName(banName.value);
  if (name) void drawBans(name, true, 'deputy');
});
$('bans-open').addEventListener('click', () => {
  $('ban-message').textContent = '';
  show('bans');
  void drawBans();
});
$('bans-close').addEventListener('click', () => show('main'));

$('board-open').addEventListener('click', () => {
  show('board');
  void account.loadBoard();
});
$('board-close').addEventListener('click', () => show('main'));
wide.addEventListener('change', () => show(view === 'board' ? 'main' : view));

$('revive').addEventListener('click', async () => {
  if (!game.watchAd()) return;
  if (await showRewardedAd()) game.revive();
  else game.finish();
});
$('give-up').addEventListener('click', () => game.finish());
// Вкладку закрыли во время выбора: результат не должен пропасть.
window.addEventListener('pagehide', () => {
  if (game.state !== 'playing') game.quit();
});

/** На телефоне игра занимает весь экран, без строки адреса. Айфон этого не умеет и просто играет дальше. */
function fillScreen() {
  if (!matchMedia('(pointer: coarse)').matches || document.fullscreenElement) return;
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
}

async function play(watch = false) {
  if (account.name) {
    game.prepareWorld();
    const token = await account.token();
    // Пока шёл вход, игрок мог нажать «Отмена».
    if (game.state !== 'joining' || game.snapshot().online) return;
    if (token) return game.enterWorld(token, account.name, watch, account.player?.role);
    game.leaveWorld();
  }
  wantsPlay = watch ? 'watch' : 'play';
  openForm('sign', account.name ?? '');
}
$('to-menu').addEventListener('click', () => game.leaveWorld());

$('watch').addEventListener('click', () => (game.state === 'menu' ? void play(true) : game.watch(0)));
$('watch-prev').addEventListener('click', () => game.watch(-1));
$('watch-next').addEventListener('click', () => game.watch(1));
$('watch-play').addEventListener('click', () => game.again());
$('watch-menu').addEventListener('click', () => game.leaveWorld());

function confirm() {
  if (asking() || view !== 'main') return;
  fillScreen();
  if (game.state === 'menu') void play();
  else game.again();
  action.blur();
}

function mute() {
  showMute(game.sound.toggle());
}
function showMute(muted: boolean) {
  muteButton.setAttribute('aria-pressed', String(!muted));
  muteButton.title = muted ? 'Включить звук' : 'Выключить звук';
}
function showMusic(on: boolean) {
  musicButton.setAttribute('aria-pressed', String(on));
  musicButton.title = on ? 'Выключить музыку' : 'Включить музыку';
}

action.addEventListener('click', confirm);
muteButton.addEventListener('click', () => {
  mute();
  muteButton.blur();
});
micButton.addEventListener('click', () => {
  void toggleMic();
  micButton.blur();
});
musicButton.addEventListener('click', () => {
  showMusic(game.sound.toggleMusic());
  musicButton.blur();
});
quitButton.addEventListener('click', () => {
  game.quit();
  quitButton.blur();
});

bindInput(canvas, $('pad'), {
  move: (dir, repeat) => {
    game.move(dir, repeat);
    if (hopsToLearn > 0 && !repeat && --hopsToLearn === 0) {
      localStorage.setItem(TAUGHT_KEY, '1');
      draw();
    }
  },
  confirm,
  back: () => {
    if (view !== 'main') show('main');
  },
  mute,
  mic: () => void toggleMic(),
  chat: () => chat.toggle(true),
  helper: (i) => game.help(helpers[i].id as HelperId),
  isPlaying: () => game.state === 'playing',
});

// Браузер разрешает звук только после первого действия игрока.
for (const type of ['pointerup', 'keydown', 'click'])
  window.addEventListener(type, () => game.sound.unlock());
document.addEventListener('visibilitychange', () => game.sound.playMusic());
window.addEventListener('online', () => void account.sync());

// Одни и те же картинки стоят в меню и поверх первой игры.
const pictures = $<HTMLTemplateElement>('controls').content;
help.querySelector('.controls')!.append(pictures.cloneNode(true));
$('hint').append(pictures.cloneNode(true));
help.open = hopsToLearn > 0 && !account.name;

showMute(game.sound.muted);
showMusic(game.sound.musicOn);
show('main');
if (account.name) void account.sync();
else void account.loadBoard();

// Доступ из консоли во время разработки; в сборку не попадает.
if (import.meta.env.DEV) Object.assign(window, { game, account, voice });
