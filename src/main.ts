import '@fontsource-variable/rubik';
import './style.css';
import { Account, NO_LINK } from './account';
import { showRewardedAd } from './ads';
import { drawBoard, goal } from './board';
import { CFG } from './config';
import { Game, type Snapshot } from './game';
import { bindInput } from './input';
import { Shop } from './shop';
import { $, plural, rows } from './ui';

const canvas = $<HTMLCanvasElement>('scene');
const game = new Game(canvas);
const account = new Account();
const shop = new Shop(account, game);

const muteButton = $<HTMLButtonElement>('mute');
const musicButton = $<HTMLButtonElement>('music');
const pauseButton = $<HTMLButtonElement>('pause');
const action = $<HTMLButtonElement>('action');
const nameForm = $<HTMLFormElement>('name-form');
const nameInput = $<HTMLInputElement>('name');
const saveButton = $<HTMLButtonElement>('name-save');
const nameError = $('name-error');
const help = $<HTMLDetailsElement>('help');

/** Открытая форма: вход по имени или новый PIN для уже вошедшего игрока. */
let form: 'sign' | 'pin' | null = null;
/** Игрок хочет в общий мир: сначала нужно войти. */
let wantsOnline = false;
/** Гость не смог войти без связи и играет дальше. */
let postponed = false;
let sending = false;
/** Имя подтверждено, вводим PIN: цифры нажимают в самой игре, без клавиатуры телефона. */
let entering: { name: string; exists: boolean } | null = null;
let code = '';
/** На широком экране таблица рекордов стоит сбоку, на узком открывается кнопкой. */
const wide = matchMedia('(min-width: 1140px)');
let view: 'main' | 'shop' | 'board' = 'main';
let shown: Snapshot = game.snapshot();

/** Подсказка закрывает дорогу впереди, поэтому исчезает ещё на стартовой траве. */
const TAUGHT_KEY = 'rabbit-run.taught';
let hopsToLearn = localStorage.getItem(TAUGHT_KEY) ? 0 : 2;

const firstName = () => shown.state === 'over' && !account.name && !postponed;
const asking = () => form !== null || firstName();

const REASONS: Record<NonNullable<Snapshot['reason']>, string> = {
  offline: 'Нет связи с общим миром. Попробуй позже или сыграй в одиночку.',
  denied: 'Нужно снова войти.',
  full: 'В общем мире сейчас нет мест. Попробуй чуть позже.',
  replaced: 'Игра продолжилась в другой вкладке.',
  idle: 'Кролик слишком долго стоял на месте.',
};

function draw() {
  const { state, score, best, carrots, isRecord, secondsLeft, online, players, reason, watched } = shown;
  const resting = state === 'menu' || state === 'over';
  const offering = state === 'offer';
  const joining = state === 'joining';
  const watching = state === 'watching';
  const formOpen = asking();
  const known = Boolean(account.name);
  const boardOnly = view === 'board' && !wide.matches;

  // До игры слева сверху все морковки игрока, во время забега собранные в нём.
  $('score').hidden = $('best-line').hidden = state === 'menu' || watching || (joining && !online);
  $('score').textContent = String(score);
  $('best').textContent = String(best);
  $('carrots').textContent = String(resting || watching ? account.carrots : carrots);
  $('players').hidden = !online;
  $('players').textContent = `Онлайн: ${players}`;

  $('logo').hidden = state !== 'menu' || view !== 'main';
  pauseButton.hidden = state !== 'playing';
  pauseButton.textContent = online ? 'Закончить' : 'Пауза';
  $('pad').hidden = state !== 'playing';
  $('hint').hidden = state !== 'playing' || hopsToLearn <= 0;

  $('panel').hidden = !(resting || joining || state === 'paused' || offering) || view === 'shop' || boardOnly;
  $('shop').hidden = view !== 'shop';
  $('board').hidden = !resting || view === 'shop' || !(wide.matches || boardOnly);
  $('board-close').hidden = wide.matches;
  $('watch-bar').hidden = !watching;
  $('watch-prev').hidden = $('watch-next').hidden = !watched;
  $('watch-name').textContent = watched?.name ?? 'Сейчас никто не бежит';
  $('watch-score').textContent = watched ? rows(watched.score) : 'Можно начать первым';

  $('shop-open').hidden = !resting || formOpen || !known || online;
  $('board-open').hidden = !resting || formOpen || wide.matches;
  $('online').hidden = state !== 'menu' || formOpen;
  $('watch').hidden = state !== 'over' || !online || formOpen;
  $('to-menu').hidden = !joining && !(state === 'over' && online);
  $('to-menu').textContent = joining ? 'Отмена' : 'В меню';
  $('note').hidden = formOpen || !resting || !reason;
  if (reason) $('note').textContent = REASONS[reason];

  const typing = form === 'pin' || entering !== null;
  nameForm.hidden = !formOpen || typing;
  $('keypad').hidden = !formOpen || !typing;
  $('keypad').classList.toggle('busy', sending);
  [...$('dots').children].forEach((dot, i) => dot.classList.toggle('on', i < code.length));
  $('name-error').hidden = !formOpen;
  $('cancel').hidden = !formOpen || (!form && !entering && nameError.textContent !== NO_LINK);
  $('cancel').textContent = entering ? 'Другое имя' : form ? 'Отмена' : 'Позже';
  saveButton.disabled = sending;
  $('offer').hidden = !offering;
  action.hidden = formOpen || offering || joining;
  help.hidden = formOpen || state !== 'menu';
  // В меню название показывает логотип, заголовок остаётся для экранных дикторов.
  $('title').classList.toggle('visually-hidden', state === 'menu' && !form);
  // В меню правила показывают картинки.
  $('text').hidden = state === 'menu' && !form;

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
    $('text').textContent = wantsOnline ? 'Имя увидят другие игроки.' : 'У каждого игрока свои рекорды и морковки.';
  } else if (state === 'menu') {
    $('title').textContent = 'Спаси кролика';
    action.textContent = 'Играть';
  } else if (joining) {
    $('title').textContent = 'Общий мир';
    $('text').textContent = online && score ? 'Связь пропала. Возвращаемся…' : 'Заходим…';
  } else if (state === 'paused') {
    $('title').textContent = 'Пауза';
    $('text').textContent = 'Машины подождут.';
    action.textContent = 'Продолжить';
  } else if (offering) {
    $('title').textContent = 'Кролика сбили';
    $('text').textContent = `Пройдено: ${rows(score)}. Можно продолжить с этого места.`;
    $('seconds').textContent = String(secondsLeft);
    $('time-bar').style.transform = `scaleX(${(secondsLeft - 1) / (CFG.reviveSeconds - 1)})`;
  } else if (state === 'over') {
    $('title').textContent = isRecord ? 'Новый рекорд!' : online ? 'Забег окончен' : 'Кролика сбили';
    $('text').textContent = `Пройдено: ${rows(score)}. Морковок собрано: ${carrots}.`;
    action.textContent = 'Ещё раз';
  }

  const you = account.board?.you;
  $('place').hidden = state !== 'over' || formOpen || wide.matches || !you;
  if (you) $('place').textContent = `Твоё место: ${you.place}. ${goal(you)}`;

  drawAccount(!resting || formOpen);
  drawBoard(account);
  if (view === 'shop') shop.draw();
  game.sound.setQuiet(state === 'paused' || state === 'crashed' || offering || state === 'ad' || state === 'over');
  fit();
}

/** Логотип и кролик занимают место, которое осталось над панелью. */
function fit() {
  const panel = ['panel', 'shop', 'board', 'watch-bar']
    .filter((id) => !(id === 'board' && wide.matches))
    .map((id) => $(id).getBoundingClientRect())
    .find((box) => box.height > 0);
  game.clearTop = panel?.top ?? Infinity;
  const logo = $('logo');
  const top = parseFloat(getComputedStyle(logo).top) || 72;
  // Под логотипом оставляем место кролику.
  const room = (panel?.top ?? innerHeight) - top - 110;
  logo.style.maxHeight = `${Math.max(0, room)}px`;
  logo.style.visibility = room < 90 ? 'hidden' : '';
}
const panels = new ResizeObserver(fit);
for (const id of ['panel', 'shop', 'board', 'watch-bar']) panels.observe($(id));
window.addEventListener('resize', fit);

function drawAccount(hidden: boolean) {
  const { name, player, status } = account;
  $('account').hidden = hidden || !name;
  if (!name) return;
  const locked = status === 'locked';
  $('player').textContent = player?.name ?? name;
  // Соединение с общим миром открыто от имени этого игрока: сменить его можно в меню.
  $('switch').hidden = shown.online;
  $('switch').textContent = locked ? 'Войти' : 'Сменить игрока';
  $('set-pin').hidden = shown.online || locked || player?.hasPin === undefined;
  $('set-pin').textContent = player?.hasPin ? 'Сменить PIN' : 'Придумать PIN';
  $('stats').textContent = locked
    ? 'Войди, чтобы игры снова сохранялись.'
    : status === 'offline'
      ? 'Нет связи с сервером. Игры сохранены здесь и отправятся позже.'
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
  const opened = snapshot.state === 'over' && shown.state !== 'over';
  // Сервер не узнал устройство: проверяем вход, чтобы предложить ввести PIN.
  if (snapshot.reason === 'denied' && shown.reason !== 'denied') void account.sync();
  if (opened) postponed = false;
  shown = snapshot;
  if (opened) {
    entering = null;
    code = nameError.textContent = '';
  }
  draw();
  if (opened && asking()) nameInput.focus({ preventScroll: true });
};
game.onGameOver = (result) => account.record(result);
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
      button.textContent = name;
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
  const join = wantsOnline;
  wantsOnline = false;
  closeForm();
  if (join) void playOnline();
}

for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back']) {
  const button = document.createElement(key ? 'button' : 'span');
  if (button instanceof HTMLButtonElement) {
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = key === 'back' ? '⌫' : key;
    if (key === 'back') button.setAttribute('aria-label', 'Стереть');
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
  if (!form) postponed = true;
  wantsOnline = false;
  closeForm();
});

// ---------- Кнопки ----------

$('shop-open').addEventListener('click', () => show('shop'));
$('shop-close').addEventListener('click', () => show('main'));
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
window.addEventListener('pagehide', () => game.finish());

async function playOnline() {
  if (account.name) {
    game.prepareWorld();
    const token = await account.token();
    // Пока шёл вход, игрок мог нажать «Отмена».
    if (game.state !== 'joining' || game.snapshot().online) return;
    if (token) return game.enterWorld(token, account.name);
    game.leaveWorld();
  }
  wantsOnline = true;
  openForm('sign', account.name ?? '');
}
$('online').addEventListener('click', () => void playOnline());
$('to-menu').addEventListener('click', () => game.leaveWorld());

$('watch').addEventListener('click', () => game.watch(0));
$('watch-prev').addEventListener('click', () => game.watch(-1));
$('watch-next').addEventListener('click', () => game.watch(1));
$('watch-play').addEventListener('click', () => game.start());
$('watch-menu').addEventListener('click', () => game.leaveWorld());

function confirm() {
  if (asking() || view !== 'main') return;
  if (game.state === 'paused') game.togglePause();
  else if (game.state === 'menu' || game.state === 'over' || game.state === 'watching') game.start();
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
musicButton.addEventListener('click', () => {
  showMusic(game.sound.toggleMusic());
  musicButton.blur();
});
pauseButton.addEventListener('click', () => {
  if (shown.online) game.quit();
  else game.pause();
  pauseButton.blur();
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
  pause: () => (view === 'main' ? game.togglePause() : show('main')),
  mute,
  isPlaying: () => game.state === 'playing',
});

window.addEventListener('blur', () => game.pause());
// Браузер разрешает звук только после первого действия игрока.
for (const type of ['pointerup', 'keydown', 'click'])
  window.addEventListener(type, () => game.sound.unlock());
document.addEventListener('visibilitychange', () => {
  game.sound.playMusic();
  if (document.hidden) game.pause();
});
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
if (import.meta.env.DEV) Object.assign(window, { game, account });
