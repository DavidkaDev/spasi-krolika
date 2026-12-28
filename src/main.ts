import '@fontsource-variable/rubik';
import './style.css';
import { Account } from './account';
import { Game, type Snapshot } from './game';
import { bindInput } from './input';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('scene');
const game = new Game(canvas);
const account = new Account();

const muteButton = $<HTMLButtonElement>('mute');
const pauseButton = $<HTMLButtonElement>('pause');
const panel = $('panel');
const action = $<HTMLButtonElement>('action');
const nameForm = $<HTMLFormElement>('name-form');
const nameInput = $<HTMLInputElement>('name');
const nameError = $('name-error');

/** Игрок нажал «Сменить игрока». */
let switching = false;
let shown: Snapshot = game.snapshot();

const plural = (n: number, one: string, few: string, many: string) => {
  const form = new Intl.PluralRules('ru').select(n);
  return `${n} ${form === 'one' ? one : form === 'few' ? few : many}`;
};
const rows = (n: number) => plural(n, 'ряд', 'ряда', 'рядов');

const askingName = () => switching || (shown.state === 'over' && !account.name);

function draw() {
  const { state, score, best, carrots, isRecord } = shown;
  $('score').textContent = String(score);
  $('best').textContent = String(best);
  $('carrots').textContent = String(carrots);
  $('hud').hidden = state === 'menu';
  $('logo').hidden = state !== 'menu';
  pauseButton.hidden = state !== 'playing';
  panel.hidden = state === 'playing' || state === 'crashed';

  const asking = askingName();
  nameForm.hidden = !asking;
  $('cancel').hidden = !switching;
  action.hidden = asking;
  $('help').hidden = asking || state === 'over';
  // В меню название показывает логотип, заголовок остаётся для экранных дикторов.
  $('title').classList.toggle('visually-hidden', state === 'menu' && !switching);

  // Знакомому игроку правила не повторяем: панель ниже, и кролик на виду.
  $('text').hidden = state === 'menu' && !switching && Boolean(account.name);

  if (switching) {
    $('title').textContent = 'Кто играет?';
    $('text').textContent = 'Введи имя. Если такой игрок уже есть, откроются его рекорды.';
  } else if (state === 'menu') {
    $('title').textContent = 'Спаси кролика';
    $('text').textContent = 'Переведи кролика через дороги и не попади под машину.';
    action.textContent = 'Играть';
  } else if (state === 'paused') {
    $('title').textContent = 'Пауза';
    $('text').textContent = 'Машины подождут.';
    action.textContent = 'Продолжить';
  } else if (state === 'over') {
    $('title').textContent = isRecord ? 'Новый рекорд!' : 'Кролика сбили';
    $('text').textContent = `Пройдено: ${rows(score)}. Морковок собрано: ${carrots}.`;
    action.textContent = 'Ещё раз';
  }

  drawAccount(asking);
}

function drawAccount(asking: boolean) {
  const { name, player } = account;
  $('account').hidden = asking || !name || shown.state === 'paused';
  if (!name) return;
  $('player').textContent = player?.name ?? name;
  $('stats').textContent =
    account.status === 'offline'
      ? 'Нет связи с сервером. Игры сохранены здесь и отправятся позже.'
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

game.onChange = (snapshot) => {
  const opened = snapshot.state === 'over' && shown.state !== 'over';
  shown = snapshot;
  draw();
  if (opened && askingName()) nameInput.focus({ preventScroll: true });
};
game.onGameOver = (result) => account.record(result);
account.onChange = () => {
  if (account.player) game.raiseBest(account.player.best);
  draw();
};

nameForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = Account.cleanName(nameInput.value);
  const error = Account.nameError(name);
  nameError.textContent = error ?? '';
  nameInput.setAttribute('aria-invalid', String(Boolean(error)));
  if (error) return nameInput.focus();

  const guest = !account.name;
  const same = account.name === name;
  switching = false;
  if (!guest && !same) game.resetBest();
  // Рекорд гостя переходит в аккаунт, рекорд другого игрока не переходит.
  if (!same) account.signIn(name, guest ? game.snapshot().best : 0);
  nameInput.value = '';
  nameInput.blur();
  draw();
});

$('switch').addEventListener('click', () => {
  switching = true;
  nameError.textContent = '';
  draw();
  nameInput.focus({ preventScroll: true });
});
$('cancel').addEventListener('click', () => {
  switching = false;
  draw();
});

function confirm() {
  if (askingName()) return;
  if (game.state === 'paused') game.togglePause();
  else if (game.state === 'menu' || game.state === 'over') game.start();
  action.blur();
}

function mute() {
  showMute(game.sound.toggle());
}
function showMute(muted: boolean) {
  muteButton.textContent = muted ? 'Звук выкл.' : 'Звук вкл.';
  muteButton.setAttribute('aria-pressed', String(!muted));
}

action.addEventListener('click', confirm);
muteButton.addEventListener('click', () => {
  mute();
  muteButton.blur();
});
pauseButton.addEventListener('click', () => {
  game.pause();
  pauseButton.blur();
});

bindInput(canvas, {
  move: (dir, repeat) => game.move(dir, repeat),
  confirm,
  pause: () => game.togglePause(),
  mute,
  isPlaying: () => game.state === 'playing',
});

window.addEventListener('blur', () => game.pause());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) game.pause();
});
window.addEventListener('online', () => void account.sync());

showMute(game.sound.muted);
draw();
void account.sync();

// Доступ из консоли во время разработки; в сборку не попадает.
if (import.meta.env.DEV) Object.assign(window, { game, account });
