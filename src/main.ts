import '@fontsource-variable/rubik';
import './style.css';
import { Game } from './game';
import { bindInput } from './input';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('scene');
const game = new Game(canvas);

const muteButton = $<HTMLButtonElement>('mute');
const pauseButton = $<HTMLButtonElement>('pause');
const panel = $('panel');
const action = $<HTMLButtonElement>('action');

const rows = (n: number) => {
  const form = new Intl.PluralRules('ru').select(n);
  return `${n} ${form === 'one' ? 'ряд' : form === 'few' ? 'ряда' : 'рядов'}`;
};

game.onChange = ({ state, score, best, carrots, isRecord }) => {
  $('score').textContent = String(score);
  $('best').textContent = String(best);
  $('carrots').textContent = String(carrots);
  $('hud').hidden = state === 'menu';
  $('logo').hidden = state !== 'menu';
  // В меню название показывает логотип, заголовок остаётся для экранных дикторов.
  $('title').classList.toggle('visually-hidden', state === 'menu');
  pauseButton.hidden = state !== 'playing';
  panel.hidden = state === 'playing' || state === 'crashed';
  $('help').hidden = state === 'over';

  if (state === 'menu') {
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
};

function confirm() {
  if (game.state === 'paused') game.togglePause();
  else if (game.state === 'menu' || game.state === 'over') game.start();
  action.blur();
}

function mute() {
  const muted = game.sound.toggle();
  showMute(muted);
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

showMute(game.sound.muted);
game.emit();

// Доступ из консоли во время разработки; в сборку не попадает.
if (import.meta.env.DEV) Object.assign(window, { game });
