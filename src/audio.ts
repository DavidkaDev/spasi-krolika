/** Все звуки синтезируются в браузере, аудиофайлы не нужны. */
import { Music } from './music';

const KEY = 'rabbit-run.muted';
const MUSIC_KEY = 'rabbit-run.music';

export class Sound {
  muted = localStorage.getItem(KEY) === '1';
  musicOn = localStorage.getItem(MUSIC_KEY) !== '0';
  private quiet = false;
  private music: Music | null = null;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;

  /** Браузер разрешает звук только после действия игрока. */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
      this.music = new Music(this.ctx, this.master);
      this.playMusic();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** Куда выводить голоса игроков: их громкость зависит от кнопки звука. */
  output() {
    return this.ctx && this.master ? { ctx: this.ctx, node: this.master } : null;
  }

  toggle() {
    this.muted = !this.muted;
    localStorage.setItem(KEY, this.muted ? '1' : '0');
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.5;
    this.playMusic();
    return this.muted;
  }

  toggleMusic() {
    this.musicOn = !this.musicOn;
    localStorage.setItem(MUSIC_KEY, this.musicOn ? '1' : '0');
    this.playMusic();
    return this.musicOn;
  }

  /** Во время игры музыка звучит в полный голос, на паузе и после проигрыша приглушённо. */
  setQuiet(quiet: boolean) {
    if (quiet === this.quiet) return;
    this.quiet = quiet;
    this.playMusic();
  }

  /** В свёрнутой вкладке музыка молчит. */
  playMusic() {
    this.music?.set(this.musicOn && !this.muted && !document.hidden, this.quiet);
  }

  hop() {
    this.tone('sine', 320, 620, 0.1, 0.25);
  }

  carrot() {
    this.tone('triangle', 780, 780, 0.09, 0.35);
    this.tone('triangle', 1170, 1170, 0.16, 0.35, 0.08);
  }

  /** Помощник включился. */
  help() {
    [392, 587, 880].forEach((f, i) => this.tone('triangle', f, f * 1.1, 0.16, 0.3, i * 0.07));
  }

  /** Щит принял удар. */
  shield() {
    this.tone('sine', 900, 300, 0.35, 0.4);
    this.tone('triangle', 1400, 700, 0.25, 0.2);
  }

  /** Кролик тормозит лапами по снегу. */
  skid() {
    this.noise(0.6, 0.35);
  }

  horn() {
    this.tone('square', 392, 392, 0.28, 0.07);
    this.tone('square', 494, 494, 0.28, 0.07);
  }

  record() {
    [523, 659, 784, 1047].forEach((f, i) => this.tone('triangle', f, f, 0.2, 0.3, 0.35 + i * 0.1));
  }

  crash() {
    this.tone('sawtooth', 240, 45, 0.4, 0.35);
    this.noise(0.35, 0.5);
  }

  private noise(time: number, volume: number) {
    if (!this.ctx || !this.master) return;
    const length = Math.floor(this.ctx.sampleRate * time);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    source.connect(gain).connect(this.master);
    source.start();
  }

  private tone(type: OscillatorType, from: number, to: number, time: number, volume: number, delay = 0) {
    if (!this.ctx || !this.master) return;
    const start = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(to, start + time);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + time);
    osc.connect(gain).connect(this.master);
    osc.start(start);
    osc.stop(start + time);
  }
}
