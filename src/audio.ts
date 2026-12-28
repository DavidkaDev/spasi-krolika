/** Все звуки синтезируются в браузере, аудиофайлы не нужны. */
const KEY = 'rabbit-run.muted';

export class Sound {
  muted = localStorage.getItem(KEY) === '1';
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;

  /** Браузер разрешает звук только после действия игрока. */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  toggle() {
    this.muted = !this.muted;
    localStorage.setItem(KEY, this.muted ? '1' : '0');
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.5;
    return this.muted;
  }

  hop() {
    this.tone('sine', 320, 620, 0.1, 0.25);
  }

  carrot() {
    this.tone('triangle', 780, 780, 0.09, 0.35);
    this.tone('triangle', 1170, 1170, 0.16, 0.35, 0.08);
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
    if (!this.ctx || !this.master) return;
    const length = Math.floor(this.ctx.sampleRate * 0.35);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.5;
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
