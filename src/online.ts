import type { Role } from './account';
import type { Direction } from './rabbit';
import type { RowSpec } from './road';
import { Stream } from './stream';

export interface Spawn {
  ack: number;
  col: number;
  row: number;
  score: number;
  carrots: number;
  rows: RowSpec[];
  eaten: number[];
  /** Сколько ударов ещё выдержит щит. */
  shield: number;
  /** До какого времени машины не задевают кролика. */
  ghost: number;
  /** Кролик сбежал сюда по спуску. */
  slide?: boolean;
}

/** Другой кролик. Имя и костюм приходят только при первой встрече. */
export interface RabbitView {
  id: number;
  name?: string;
  role?: Role;
  costume?: string;
  color?: string;
  col: number;
  row: number;
  dir: Direction;
  /** Скорость машины, которая его сбила. */
  hit?: number;
}

export interface Tick {
  online: number;
  you?: { ack: number; col: number; row: number; carrots: number; shield: number; ghost: number };
  rabbits?: RabbitView[];
  gone?: number[];
  rows?: RowSpec[];
  eaten?: number[];
  grown?: number[];
}

/** Дорога вокруг кролика, за которым смотрит зритель. target 0: никто не бежит. */
export interface View {
  target: number;
  name: string;
  score: number;
  /** Рекорд этого игрока. */
  best: number;
  rabbits: RabbitView[];
  rows: RowSpec[];
  eaten: number[];
}

export interface Over {
  score: number;
  carrots: number;
  reason: string;
}

export type HelperId = 'shield' | 'ghost' | 'wings';

export interface Helped {
  item: HelperId;
  shield: number;
  ghost: number;
}

export type Failure = 'offline' | 'denied' | 'full' | 'replaced' | 'banned';

export interface ChatLine {
  id: number;
  name: string;
  role?: Role;
  text: string;
}

export interface OnlineEvents {
  chat(lines: ChatLine[]): void;
  /** Сообщения забаненного пропадают. */
  unchat(ids: number[]): void;
  /** Игрок пишет слишком часто. */
  slow(text: string): void;
  /** Соединились; slopes: между уровнями есть спуски. */
  welcome(slopes: boolean): void;
  helped(msg: Helped): void;
  /** Помощник не сработал; text может быть пустым. */
  noHelp(text: string): void;
  spawn(msg: Spawn): void;
  tick(msg: Tick): void;
  view(msg: View): void;
  dead(msg: { velocity: number; offer: boolean }): void;
  over(msg: Over): void;
  /** Забег записан в аккаунт. */
  saved(): void;
  /** Связь пропала; если вернуть true, соединение восстановится само. */
  lost(): boolean;
  failed(reason: Failure): void;
}

type Inbound =
  | { k: 'welcome'; now: number; slopes: boolean }
  | ({ k: 'helped' } & Helped)
  | { k: 'nohelp'; text: string }
  | { k: 'chat'; lines: ChatLine[] }
  | { k: 'unchat'; ids: number[] }
  | { k: 'slow'; text: string }
  | { k: 'pong'; c: number; now: number }
  | ({ k: 'spawn'; now: number } & Spawn)
  | ({ k: 'view'; now: number } & View)
  | ({ k: 'tick'; now: number } & Tick)
  | { k: 'dead'; velocity: number; offer: boolean }
  | ({ k: 'over' } & Over)
  | { k: 'saved' };

const seconds = () => performance.now() / 1000;
const CLOSED: Record<number, Failure> = { 4000: 'replaced', 4001: 'denied', 4002: 'full' };
const MAX_ATTEMPTS = 6;
/** Сервер шлёт хотя бы одно сообщение в секунду: долгая тишина означает обрыв. */
const SILENCE = 5;

/** WebSocket до сервера не доходит, а запасной путь работает: дальше сразу идём им. */
let useStream = false;

/** Соединение с общим миром: часы сервера, прыжки, восстановление связи. */
export class Online {
  private socket: WebSocket | Stream | null = null;
  private closed = false;
  private attempts = 0;
  private hops = 0;
  private lastSeen = 0;
  private timer = 0;
  private retry = 0;

  /** Время сервера минус местное: к цели сдвигаемся плавно, чтобы машины не прыгали. */
  private offset = 0;
  private target = 0;
  private samples: { trip: number; offset: number }[] = [];
  private slewedAt = 0;

  constructor(private token: string, private on: OnlineEvents, private watching = false) {
    this.connect();
  }

  /** Время общего мира, с. */
  now() {
    const local = seconds();
    const gap = this.target - this.offset;
    const limit = (local - this.slewedAt) * 0.05;
    this.offset += Math.abs(gap) > 0.5 ? gap : Math.max(-limit, Math.min(limit, gap));
    this.slewedAt = local;
    return local + this.offset;
  }

  /** Номер последнего отправленного прыжка. */
  get sent() {
    return this.hops;
  }

  hop(dir: Direction) {
    this.send({ k: 'hop', n: ++this.hops, dir, t: this.now() });
  }

  use(item: HelperId) {
    this.send({ k: 'use', item });
  }

  /** Машина коснулась кролика на экране игрока. */
  hit(velocity: number) {
    this.send({ k: 'hit', v: velocity, t: this.now() });
  }

  say(text: string) {
    this.send({ k: 'chat', text });
  }

  watchAd() {
    this.send({ k: 'ad' });
  }

  revive() {
    this.send({ k: 'revive' });
  }

  quit() {
    this.send({ k: 'quit' });
  }

  get open() {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  watch(step: number) {
    this.send({ k: 'watch', step });
  }

  /** Новый забег. Если связь за это время закрылась, подключается заново. */
  again() {
    this.watching = false;
    if (this.open) this.send({ k: 'spawn' });
    else {
      this.attempts = 0;
      this.connect();
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.retry);
    this.socket?.close();
  }

  private send(msg: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg));
  }

  private connect(plain = useStream) {
    clearInterval(this.timer);
    clearTimeout(this.retry);
    const socket = plain
      ? new Stream()
      : new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/online`);
    let opened = false;
    this.socket = socket;
    this.samples = [];
    this.lastSeen = seconds();

    socket.onopen = () => {
      opened = true;
      this.send({ k: 'hello', token: this.token, watch: this.watching });
      // Первые замеры часов идут часто, потом хватает редких.
      let n = 0;
      const ping = () => this.send({ k: 'ping', c: seconds() });
      ping();
      this.timer = window.setInterval(() => {
        if (++n < 6 || n % 8 === 0) ping();
        if (!document.hidden && seconds() - this.lastSeen > SILENCE) this.drop(socket);
      }, 250);
    };
    socket.onmessage = (e: { data: string }) => {
      if (socket !== this.socket || this.closed) return;
      // После сна вкладки накопленные сообщения приходят раньше проверки тишины.
      this.lastSeen = seconds();
      useStream = plain;
      this.receive(JSON.parse(e.data) as Inbound);
    };
    socket.onclose = (e: { code: number; reason: string }) => {
      if (!plain && !opened && socket === this.socket && !this.closed) this.connect(true);
      else this.lose(socket, e.reason === 'banned' ? 'banned' : CLOSED[e.code], e.reason);
    };
  }

  /** Обрыв без ответа: браузер может ждать закрытия очень долго. */
  private drop(socket: WebSocket | Stream) {
    socket.onclose = null;
    socket.close();
    this.lose(socket);
  }

  private lose(socket: WebSocket | Stream, failure?: Failure, reason = '') {
    if (socket !== this.socket || this.closed) return;
    this.socket = null;
    clearInterval(this.timer);
    // Код 4000 приходит и при перезапуске сервера: тогда стоит подключиться снова.
    if (failure && reason !== 'restart') {
      this.on.failed(failure);
      return;
    }
    if (!this.on.lost()) return;
    if (++this.attempts > MAX_ATTEMPTS) this.on.failed('offline');
    else this.retry = window.setTimeout(() => this.connect(), Math.min(2000, 250 * 2 ** this.attempts));
  }

  private receive(msg: Inbound) {
    switch (msg.k) {
      case 'welcome':
        this.attempts = 0;
        this.offset = this.target = msg.now - seconds();
        this.slewedAt = seconds();
        this.on.welcome(msg.slopes);
        break;
      case 'helped':
        this.on.helped(msg);
        break;
      case 'nohelp':
        this.on.noHelp(msg.text);
        break;
      case 'chat':
        this.on.chat(msg.lines);
        break;
      case 'unchat':
        this.on.unchat(msg.ids);
        break;
      case 'slow':
        this.on.slow(msg.text);
        break;
      case 'pong': {
        const local = seconds();
        const trip = local - msg.c;
        this.samples = [...this.samples.slice(-7), { trip, offset: msg.now + trip / 2 - local }];
        // Самый быстрый ответ меньше всего искажён сетью.
        this.target = this.samples.reduce((a, b) => (b.trip < a.trip ? b : a)).offset;
        break;
      }
      case 'spawn':
        this.hops = msg.ack;
        this.on.spawn(msg);
        break;
      case 'tick':
        this.on.tick(msg);
        break;
      case 'view':
        this.on.view(msg);
        break;
      case 'dead':
        this.on.dead(msg);
        break;
      case 'over':
        this.on.over(msg);
        break;
      case 'saved':
        this.on.saved();
    }
  }
}
