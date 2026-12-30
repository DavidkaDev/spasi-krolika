/**
 * Аккаунт игрока. Имя и ключ входа лежат в localStorage. Там же могли остаться
 * неотправленные игры из прежнего одиночного режима: их ещё нужно передать серверу.
 */
const PROFILE_KEY = 'rabbit-run.profile';
const QUEUE_KEY = 'rabbit-run.games';

export interface GameResult {
  score: number;
  carrots: number;
  durationMs: number;
}

interface PendingGame extends GameResult {
  id: string;
  /** null: игра сыграна до ввода имени. */
  name: string | null;
  playedAt: number;
}

/** Кто может банить: админ и его заместители. */
export type Role = 'admin' | 'deputy';

export const ROLE_NAMES: Record<Role, string> = { admin: 'Админ', deputy: 'Зам. админа' };

/** Имена забаненных и заместителей. */
interface Judged {
  names: string[];
  deputies: string[];
}

export interface Player {
  name: string;
  best: number;
  games: number;
  carrots: number;
  recent: (GameResult & { id: string; playedAt: number })[];
  /** Морковки, которые можно потратить. */
  balance: number;
  owned: string[];
  costume: string;
  /** Сколько помощников лежит про запас. */
  helpers?: Record<string, number>;
  /** Может банить других игроков. */
  role?: Role;
  /** Цвет меха, #rrggbb. */
  color: string;
  /** undefined: игрок сохранён в браузере до появления PIN. */
  hasPin?: boolean;
}

export interface BoardYou {
  place: number;
  best: number;
  toNext: number;
  nextPlace: number;
}

export interface Board {
  top: { place: number; name: string; best: number; you: boolean }[];
  you: BoardYou | null;
}

interface Profile {
  name: string;
  /** null: нужно снова ввести PIN. Сам PIN в браузере не хранится. */
  token: string | null;
  player: Player | null;
}

/** locked: сервер не узнал это устройство, нужен PIN. */
type Status = 'idle' | 'syncing' | 'offline' | 'locked';

export const NO_LINK = 'Нет связи с сервером. Попробуй позже.';

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function load<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export class Account {
  status: Status = 'idle';
  onChange: () => void = () => {};

  board: Board | null = null;
  boardFailed = false;

  private profile = load<Profile | null>(PROFILE_KEY, null);
  private queue = load<PendingGame[]>(QUEUE_KEY, []);
  private running: Promise<void> | null = null;
  private again = false;

  get name() {
    return this.profile?.name ?? null;
  }

  /** Ключ входа для общего мира: при необходимости сначала входит. */
  async token() {
    if (this.running) await this.running;
    return this.profile?.token ?? null;
  }

  get player() {
    const player = this.profile?.player;
    // В браузере мог остаться игрок, сохранённый до появления магазина.
    return player ? { ...player, balance: player.balance ?? 0, owned: player.owned ?? ['classic'], costume: player.costume ?? 'classic', color: player.color ?? '#fbf7f0' } : null;
  }

  /** Морковки на трате и из ещё не отправленных игр. */
  get carrots() {
    const waiting = this.queue.filter((g) => g.name === this.name).reduce((sum, g) => sum + g.carrots, 0);
    return (this.player?.balance ?? 0) + waiting;
  }

  static cleanName(raw: string) {
    return raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  }

  /** Текст ошибки или null, если имя подходит. Правила совпадают с сервером. */
  static nameError(name: string) {
    if ([...name].length < 2) return 'Имя слишком короткое, нужно хотя бы 2 буквы.';
    if ([...name].length > 20) return 'Имя слишком длинное, можно до 20 букв.';
    if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(name)) return 'Можно использовать буквы, цифры, пробел, _ и -.';
    return null;
  }

  /** Занято ли имя, или текст ошибки, если войти с ним нельзя. */
  async exists(name: string): Promise<{ exists: boolean } | { error: string }> {
    try {
      return await request<{ exists: boolean }>('POST', '/api/name', null, { name });
    } catch (error) {
      return { error: explain(error) };
    }
  }

  /** Имена, которые начинаются так же. Без связи подсказок просто нет. */
  async suggest(name: string) {
    try {
      return (await request<{ names: string[] }>('POST', '/api/names', null, { name })).names;
    } catch {
      return [];
    }
  }

  /** Входит или создаёт игрока. Возвращает текст ошибки или null. */
  async signIn(name: string, pin: string, best: number) {
    try {
      const { token, player } = await request('POST', '/api/login', null, { name, pin, best });
      const guest = !this.profile;
      // Имя могли набрать в другом регистре: ждущие игры должны найти своего игрока.
      for (const g of this.queue)
        if (g.name ? g.name.toLowerCase() === player.name.toLowerCase() : guest) g.name = player.name;
      this.profile = { name: player.name, token: token!, player };
      this.save();
      void this.sync();
      return null;
    } catch (error) {
      return explain(error);
    }
  }

  /** Таблица рекордов открыта и гостям. */
  async loadBoard() {
    const name = this.name;
    try {
      const board = await request<Board>('GET', '/api/board', this.profile?.token ?? null);
      if (name !== this.name) return;
      this.board = board;
      this.boardFailed = false;
    } catch (error) {
      console.warn('Таблица рекордов недоступна.', error);
      this.boardFailed = true;
    }
    this.onChange();
  }

  /** Меняет что-то в аккаунте: костюм, цвет или PIN. Возвращает текст ошибки или null. */
  async change(action: 'buy' | 'costume' | 'color' | 'pin' | 'helper', body: object) {
    const profile = this.profile;
    if (!profile?.token) return 'Сначала войди.';
    try {
      const { player } = await request<{ player: Player }>('POST', `/api/${action}`, profile.token, body);
      profile.player = player;
      if (this.profile === profile) this.save();
      return null;
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) void this.sync();
      return explain(error);
    }
  }

  /** Имена забаненных; name и on банят или прощают игрока. */
  bans(name?: string, on = true) {
    return this.judge(name === undefined ? '/api/bans' : '/api/ban', name === undefined ? {} : { name, on });
  }

  /** Админ назначает заместителя или снимает его. */
  deputy(name: string, on: boolean) {
    return this.judge('/api/deputy', { name, on });
  }

  private async judge(path: string, body: object): Promise<Judged | { error: string }> {
    try {
      return await request<Judged>('POST', path, this.profile?.token ?? null, body);
    } catch (error) {
      return { error: explain(error) };
    }
  }

  /** Входит, если нужно, и отправляет накопленные игры текущего игрока. */
  sync(): Promise<void> {
    if (!this.profile) return Promise.resolve();
    if (this.running) this.again = true;
    else this.running = this.exchange().finally(() => (this.running = null));
    return this.running;
  }

  private async exchange() {
    this.setStatus('syncing');
    try {
      do {
        this.again = false;
        await this.push();
      } while (this.again);
      this.setStatus(this.profile?.token ? 'idle' : 'locked');
      void this.loadBoard();
    } catch (error) {
      console.warn('Сервер недоступен, игры отправим позже.', error);
      if (!this.board) this.boardFailed = true;
      this.setStatus('offline');
    }
  }

  private async push() {
    const profile = this.profile!;
    if (!profile.token) return;
    // Пока шёл запрос, игрока могли сменить: тогда ответ уже не нужен.
    const current = () => this.profile === profile;
    try {
      if (!this.queue.some((g) => g.name === profile.name)) {
        profile.player = (await request('GET', '/api/me', profile.token)).player;
        if (current()) this.save();
      }
      for (const game of this.queue.filter((g) => g.name === profile.name)) {
        if (!current()) return;
        const { name: _, ...body } = game;
        try {
          profile.player = (await request('POST', '/api/games', profile.token, body)).player;
        } catch (error) {
          // Сервер отверг саму игру: повторять бесполезно.
          if (!(error instanceof HttpError) || error.status !== 400) throw error;
          console.warn('Игра отклонена сервером:', error.message);
        }
        this.queue = this.queue.filter((g) => g.id !== game.id);
        this.save();
      }
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 401) throw error;
      // PIN сменили на другом устройстве: игры ждут, пока игрок войдёт снова.
      profile.token = null;
      if (current()) this.save();
    }
  }

  private save() {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(this.profile));
    localStorage.setItem(QUEUE_KEY, JSON.stringify(this.queue));
    this.onChange();
  }

  private setStatus(status: Status) {
    this.status = status;
    this.onChange();
  }
}

const explain = (error: unknown) =>
  error instanceof HttpError && error.status < 500 ? error.message : NO_LINK;

async function request<T = { token?: string; player: Player }>(method: string, url: string, token: string | null, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !data) throw new HttpError(response.status, data?.error ?? response.statusText);
  return data;
}
