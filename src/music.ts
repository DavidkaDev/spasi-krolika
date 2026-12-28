/** Весёлая мелодия, которую браузер играет сам по нотам: файлов с музыкой нет. */
const BPM = 138;
const EIGHTH = 60 / BPM / 2;
/** Слабые доли чуть запаздывают: от этого мелодия подпрыгивает. */
const SWING = EIGHTH * 0.22;

// Ноты по номерам MIDI, 0 означает паузу. В такте восемь восьмых.
const START = [
  [76, 0, 79, 76, 72, 0, 74, 76],
  [0, 72, 76, 0, 81, 0, 79, 76],
  [77, 0, 81, 77, 72, 0, 74, 77],
];
const VERSE = [...START, [0, 74, 79, 0, 71, 74, 0, 79], ...START, [79, 77, 74, 71, 72, 0, 0, 67]];
const CHORUS = [
  [81, 0, 0, 84, 81, 0, 77, 0],
  [79, 0, 0, 83, 79, 0, 74, 0],
  [76, 79, 0, 83, 0, 79, 76, 0],
  [81, 0, 76, 0, 72, 0, 76, 0],
  [77, 81, 84, 81, 77, 0, 81, 0],
  [79, 83, 86, 83, 79, 0, 77, 0],
  [76, 0, 79, 0, 84, 0, 79, 0],
  [84, 0, 0, 0, 0, 79, 81, 83],
];
// Бас и три ноты аккорда.
const C = [48, 64, 67, 72];
const Am = [45, 64, 69, 72];
const F = [41, 65, 69, 72];
const G = [43, 62, 67, 71];
const Em = [40, 64, 67, 71];
const VERSE_CHORDS = [C, Am, F, G, C, Am, F, C];
const CHORUS_CHORDS = [F, G, Em, Am, F, G, C, C];

const SONG = [...VERSE, ...VERSE, ...CHORUS, ...VERSE];
const CHORDS = [...VERSE_CHORDS, ...VERSE_CHORDS, ...CHORUS_CHORDS, ...VERSE_CHORDS];

const hz = (note: number) => 440 * 2 ** ((note - 69) / 12);

export class Music {
  private readonly out: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly noise: AudioBuffer;
  private step = 0;
  private next = 0;
  private timer = 0;

  constructor(private ctx: AudioContext, target: AudioNode) {
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 9000;
    this.out.connect(this.tone).connect(target);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 0.2, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  /** quiet: игра на паузе или закончилась, музыка звучит глухо, будто за стеной. */
  set(on: boolean, quiet: boolean) {
    const now = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(!on ? 0 : quiet ? 0.3 : 0.5, now, 0.12);
    this.tone.frequency.setTargetAtTime(quiet ? 700 : 9000, now, 0.12);
    if (on && !this.timer) {
      this.next = now + 0.08;
      this.timer = window.setInterval(() => this.plan(), 60);
    } else if (!on && this.timer) {
      clearInterval(this.timer);
      this.timer = 0;
    }
  }

  /** Записывает ноты на четверть секунды вперёд, чтобы ритм не зависел от загрузки. */
  private plan() {
    const now = this.ctx.currentTime;
    // Вкладка спала: пропущенное не догоняем.
    if (this.next < now - 0.1) this.next = now + 0.05;
    while (this.next < now + 0.25) {
      this.play(this.step, this.next + (this.step % 2 ? SWING : 0));
      this.step = (this.step + 1) % (SONG.length * 8);
      this.next += EIGHTH;
    }
  }

  private play(step: number, at: number) {
    const bar = Math.floor(step / 8);
    const beat = step % 8;
    const chord = CHORDS[bar];
    const note = SONG[bar][beat];
    // Второй куплет играет другой инструмент.
    const chip = bar >= 8 && bar < 16;
    if (note) this.pluck(chip ? 'square' : 'triangle', note, at, 0.2, chip ? 0.1 : 0.32);
    // Бас и аккорды: «ум-па, ум-па».
    if (beat === 0) this.pluck('triangle', chord[0], at, 0.26, 0.5);
    if (beat === 4) this.pluck('triangle', chord[0] + 7, at, 0.24, 0.42);
    if (beat === 2 || beat === 6) for (const n of chord.slice(1)) this.pluck('sawtooth', n, at, 0.09, 0.045);

    if (beat === 0 || beat === 4 || (beat === 7 && bar % 4 === 3)) this.kick(at);
    if (beat === 2 || beat === 6) this.hiss(at, 0.09, 1800, 0.16);
    if (beat % 2) this.hiss(at, 0.03, 7000, 0.08);
  }

  private pluck(type: OscillatorType, note: number, at: number, time: number, volume: number) {
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = hz(note);
    this.shape(osc, osc, at, time, volume);
  }

  private kick(at: number) {
    const osc = this.ctx.createOscillator();
    osc.frequency.setValueAtTime(140, at);
    osc.frequency.exponentialRampToValueAtTime(45, at + 0.11);
    this.shape(osc, osc, at, 0.14, 0.55);
  }

  private hiss(at: number, time: number, from: number, volume: number) {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise;
    const cut = this.ctx.createBiquadFilter();
    cut.type = 'highpass';
    cut.frequency.value = from;
    source.connect(cut);
    this.shape(source, cut, at, time, volume);
  }

  /** Короткий удар и плавное затухание. */
  private shape(source: AudioScheduledSourceNode, last: AudioNode, at: number, time: number, volume: number) {
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, at + time);
    last.connect(gain).connect(this.out);
    source.start(at);
    source.stop(at + time + 0.02);
  }
}
