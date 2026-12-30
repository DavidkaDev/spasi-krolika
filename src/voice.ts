import type { Sound } from './audio';

/**
 * Голосовой чат: микрофон → 16 кГц → ADPCM (4 бита на отсчёт) → сервер → остальные игроки.
 * Слышат все, кто в общем мире. Микрофон включает только сам игрок.
 */

const RATE = 16000;
/** Отсчётов в одном кусочке: 40 мс. */
const SAMPLES = 640;
const FRAME = 4 + SAMPLES / 2;
/** Тише этого в сеть не идёт: пустой шум никому не нужен. */
const THRESHOLD = 0.008;
/** Сколько кусочков шлём после того, как стало тихо, чтобы не резать слова. */
const TAIL = 12;
/** Запас от неровной сети и предел, после которого звук отстал и его пропускаем, с. */
const DELAY = 0.12;
const MAX_DELAY = 0.7;
/** Сколько имя висит на экране после последнего слова, мс. */
const VISIBLE = 4000;
const MUTED_KEY = 'rabbit-run.voices-off';

// ---------- IMA ADPCM ----------

const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132,
  7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const SHIFTS = [-1, -1, -1, -1, 2, 4, 6, 8];
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));

interface Codec {
  value: number;
  index: number;
}

/** Меняет состояние на один отсчёт одинаково при сжатии и при распаковке. */
function step(codec: Codec, code: number) {
  const size = STEPS[codec.index];
  let diff = size >> 3;
  if (code & 4) diff += size;
  if (code & 2) diff += size >> 1;
  if (code & 1) diff += size >> 2;
  codec.value = clamp(codec.value + (code & 8 ? -diff : diff), -32768, 32767);
  codec.index = clamp(codec.index + SHIFTS[code & 7], 0, 88);
}

/** Каждый кусочек начинается с состояния, поэтому потеря соседнего ему не мешает. */
export function encode(samples: Float32Array, codec: Codec) {
  const out = new Uint8Array(FRAME);
  const head = new DataView(out.buffer);
  head.setInt16(0, codec.value, true);
  out[2] = codec.index;
  for (let i = 0; i < SAMPLES; i++) {
    let diff = clamp(Math.round(samples[i] * 32767), -32768, 32767) - codec.value;
    let code = 0;
    if (diff < 0) {
      code = 8;
      diff = -diff;
    }
    let size = STEPS[codec.index];
    for (const bit of [4, 2, 1]) {
      if (diff >= size) {
        code |= bit;
        diff -= size;
      }
      size >>= 1;
    }
    step(codec, code);
    out[4 + (i >> 1)] |= i & 1 ? code << 4 : code;
  }
  return out;
}

export function decode(frame: Uint8Array) {
  const head = new DataView(frame.buffer, frame.byteOffset);
  const codec = { value: head.getInt16(0, true), index: clamp(frame[2], 0, 88) };
  const out = new Float32Array(SAMPLES);
  for (let i = 0; i < SAMPLES; i++) {
    const byte = frame[4 + (i >> 1)];
    step(codec, i & 1 ? byte >> 4 : byte & 15);
    out[i] = codec.value / 32768;
  }
  return out;
}

// ---------- Чат ----------

const CAPTURE = `registerProcessor('capture', class extends AudioWorkletProcessor {
  process([input]) {
    if (input[0]) this.port.postMessage(input[0].slice());
    return true;
  }
});`;
const loaded = new WeakSet<AudioContext>();

interface Speaker {
  name: string;
  gain: GainNode | null;
  /** Когда начнётся следующий кусочек, по часам звука. */
  next: number;
  /** Последний отсчёт прошлого кусочка: без него на стыках щёлкает. */
  tail: number;
  seen: number;
}

export type Mic = 'off' | 'asking' | 'on';

export class Voice {
  mic: Mic = 'off';
  onChange: () => void = () => {};

  private socket: WebSocket | null = null;
  private wanted = false;
  private retry = 0;
  private token: () => Promise<string | null> = async () => null;
  private speakers = new Map<number, Speaker>();
  private silenced = new Set<string>(JSON.parse(localStorage.getItem(MUTED_KEY) ?? '[]') as string[]);
  private hideTimer = 0;
  private stopMic: () => void = () => {};
  /** Меняется при каждом включении и выключении: ответ на старый запрос микрофона не нужен. */
  private attempt = 0;

  /** channel: с кем говорим. voice: общий мир кролика, racevoice: заезд в гонках. */
  constructor(private sound: Pick<Sound, 'output'>, private channel: 'voice' | 'racevoice' = 'voice') {}

  /** Кто говорит сейчас или только что говорил. */
  get talking() {
    const now = performance.now();
    return [...this.speakers.values()]
      .filter((s) => s.name && now - s.seen < VISIBLE)
      .map((s) => ({ name: s.name, silenced: this.silenced.has(s.name) }));
  }

  /** Слушать и говорить можно, пока игрок в общем мире. */
  setOnline(online: boolean, token: () => Promise<string | null>) {
    this.token = token;
    if (online === this.wanted) return;
    this.wanted = online;
    clearTimeout(this.retry);
    if (online) void this.connect();
    else {
      this.turnOff();
      this.socket?.close();
      this.socket = null;
      this.speakers.clear();
    }
  }

  /** Не слышать этого игрока или слышать снова. */
  silence(name: string) {
    if (!this.silenced.delete(name)) this.silenced.add(name);
    localStorage.setItem(MUTED_KEY, JSON.stringify([...this.silenced]));
    this.onChange();
  }

  /** Включает или выключает микрофон. Возвращает текст ошибки. */
  async toggle(): Promise<string | null> {
    if (this.mic !== 'off') {
      this.turnOff();
      return null;
    }
    const attempt = ++this.attempt;
    this.mic = 'asking';
    this.onChange();
    let stream: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices) throw new DOMException('', 'NotSupportedError');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (attempt === this.attempt) await this.capture(stream, attempt);
      if (attempt !== this.attempt) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      this.mic = 'on';
      this.onChange();
      return null;
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      if (attempt !== this.attempt) return null;
      this.turnOff();
      const kind = e instanceof DOMException ? e.name : '';
      if (kind === 'NotAllowedError') return 'Разреши микрофон в настройках браузера.';
      if (kind === 'NotFoundError') return 'Микрофон не найден.';
      if (kind === 'NotReadableError') return 'Микрофон занят другой программой.';
      return 'Этот браузер не даёт включить микрофон.';
    }
  }

  private turnOff() {
    this.attempt++;
    this.stopMic();
    this.stopMic = () => {};
    this.mic = 'off';
    this.onChange();
  }

  private async capture(stream: MediaStream, attempt: number) {
    const out = this.sound.output();
    if (!out) throw new DOMException('', 'NotSupportedError');
    const { ctx } = out;
    if (!loaded.has(ctx)) {
      const url = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      loaded.add(ctx);
    }
    if (attempt !== this.attempt) return;

    const source = ctx.createMediaStreamSource(stream);
    // Без среза верхних частот понижение до 16 кГц даёт свист.
    const low = [0, 1].map(() => new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 6800 }));
    const node = new AudioWorkletNode(ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit' });
    // Узел работает, только если подключён к выходу; сам себя игрок не слышит.
    const silent = new GainNode(ctx, { gain: 0 });
    source.connect(low[0]).connect(low[1]).connect(node).connect(silent).connect(ctx.destination);

    const ratio = ctx.sampleRate / RATE;
    const codec: Codec = { value: 0, index: 0 };
    let frame = new Float32Array(SAMPLES);
    let filled = 0;
    let position = 0;
    let last = 0;
    let quiet = TAIL;
    let before: Float32Array | null = null;
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      // position: место следующего отсчёта относительно начала data, -1 это конец прошлой порции.
      for (; position < data.length - 1; position += ratio) {
        const i = Math.floor(position);
        const a = i < 0 ? last : data[i];
        frame[filled++] = a + (data[i + 1] - a) * (position - i);
        if (filled < SAMPLES) continue;
        const loud = Math.sqrt(frame.reduce((sum, x) => sum + x * x, 0) / SAMPLES) > THRESHOLD;
        // Начало слова тихое: вместе с первым громким кусочком уходит и предыдущий.
        if (loud && quiet >= TAIL && before) this.send(encode(before, codec));
        quiet = loud ? 0 : quiet + 1;
        if (quiet < TAIL) this.send(encode(frame, codec));
        before = frame;
        frame = new Float32Array(SAMPLES);
        filled = 0;
      }
      position -= data.length;
      last = data[data.length - 1];
    };
    // Микрофон отключили или забрали у вкладки.
    stream.getTracks()[0].onended = () => this.turnOff();
    this.stopMic = () => {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      silent.disconnect();
      stream.getTracks().forEach((t) => t.stop());
    };
  }

  private send(frame: Uint8Array<ArrayBuffer>) {
    // Из свёрнутой вкладки звук не уходит, а при медленной сети не копится.
    if (document.hidden || this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > FRAME * 10) return;
    this.socket.send(frame);
  }

  private async connect() {
    const token = await this.token();
    if (!this.wanted || !token || this.socket) return;
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/online`);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => socket.send(JSON.stringify({ k: this.channel, token }));
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (socket !== this.socket) return;
      if (typeof data === 'string') {
        const { id, name } = JSON.parse(data) as { id: number; name: string };
        this.speakers.set(id, { name, gain: null, next: 0, tail: 0, seen: -VISIBLE });
      } else this.play(data);
    };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = null;
      this.speakers.clear();
      if (this.wanted) this.retry = window.setTimeout(() => void this.connect(), 3000);
    };
  }

  private play(data: ArrayBuffer) {
    const speaker = this.speakers.get(new DataView(data).getUint32(0, true));
    if (!speaker) return;
    const now = performance.now();
    if (now - speaker.seen >= VISIBLE) queueMicrotask(this.onChange);
    speaker.seen = now;
    clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.onChange(), VISIBLE + 50);

    const out = this.sound.output();
    if (!out || out.ctx.state !== 'running' || this.silenced.has(speaker.name)) return;
    const { ctx } = out;
    speaker.gain ??= new GainNode(ctx, { gain: 2 });
    speaker.gain.connect(out.node);
    if (speaker.next < ctx.currentTime + 0.01) {
      speaker.next = ctx.currentTime + DELAY;
      speaker.tail = 0;
    }
    if (speaker.next > ctx.currentTime + MAX_DELAY) return;

    const samples = decode(new Uint8Array(data, 4));
    const buffer = ctx.createBuffer(1, Math.round((SAMPLES * ctx.sampleRate) / RATE), ctx.sampleRate);
    const target = buffer.getChannelData(0);
    for (let i = 0; i < target.length; i++) {
      const at = ((i + 1) * SAMPLES) / target.length - 1;
      const k = Math.floor(at);
      const a = k < 0 ? speaker.tail : samples[k];
      target[i] = a + ((samples[k + 1] ?? a) - a) * (at - k);
    }
    speaker.tail = samples[SAMPLES - 1];
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(speaker.gain);
    source.start(speaker.next);
    speaker.next += buffer.duration;
  }
}
