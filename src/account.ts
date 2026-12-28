/**
 * Аккаунт игрока. Имя, ключ входа и ещё не отправленные игры лежат в localStorage,
 * поэтому сохраняются между запусками и не теряются без связи с сервером.
 */
const PROFILE_KEY = 'rabbit-run.profile';
const QUEUE_KEY = 'rabbit-run.games';
const MAX_QUEUE = 200;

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

export interface Player {
  name: string;
  best: number;
  games: number;
  carrots: number;
  recent: (GameResult & { id: string; playedAt: number })[];
}

interface Profile {
  name: string;
  token: string | null;
  /** Рекорд гостя, который нужно перенести при первом входе. */
  guestBest: number;
  player: Player | null;
}

type Status = 'idle' | 'syncing' | 'offline';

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

/** crypto.randomUUID недоступен по http в локальной сети, а getRandomValues работает везде. */
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export class Account {
  status: Status = 'idle';
  onChange: () => void = () => {};

  private profile = load<Profile | null>(PROFILE_KEY, null);
  private queue = load<PendingGame[]>(QUEUE_KEY, []);
  private running = false;
  private again = false;

  get name() {
    return this.profile?.name ?? null;
  }

  get player() {
    return this.profile?.player ?? null;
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

  /** Запоминает имя сразу; вход на сервере идёт следом. */
  signIn(name: string, guestBest: number) {
    if (!this.profile) for (const g of this.queue) g.name ??= name;
    this.profile = { name, token: null, guestBest, player: null };
    this.save();
    void this.sync();
  }

  record(result: GameResult) {
    this.queue.push({ ...result, id: newId(), name: this.name, playedAt: Date.now() });
    this.queue = this.queue.slice(-MAX_QUEUE);
    this.save();
    void this.sync();
  }

  /** Входит, если нужно, и отправляет накопленные игры текущего игрока. */
  async sync() {
    if (!this.profile) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.setStatus('syncing');
    try {
      do {
        this.again = false;
        await this.push();
      } while (this.again);
      this.setStatus('idle');
    } catch (error) {
      console.warn('Сервер недоступен, игры отправим позже.', error);
      this.setStatus('offline');
    } finally {
      this.running = false;
    }
  }

  private async push(retry = true): Promise<void> {
    const profile = this.profile!;
    // Пока шёл запрос, игрока могли сменить: тогда ответ уже не нужен.
    const current = () => this.profile === profile;
    try {
      if (!profile.token) {
        const { token, player } = await request('POST', '/api/login', null, {
          name: profile.name,
          best: profile.guestBest,
        });
        profile.token = token!;
        profile.guestBest = 0;
        profile.player = player;
      } else if (!this.queue.some((g) => g.name === profile.name)) {
        profile.player = (await request('GET', '/api/me', profile.token)).player;
      }
      if (current()) this.save();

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
      // База сервера могла смениться: входим заново по имени.
      if (retry && error instanceof HttpError && error.status === 401) {
        profile.token = null;
        profile.guestBest = profile.player?.best ?? 0;
        return this.push(false);
      }
      throw error;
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

async function request(method: string, url: string, token: string | null, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const data = (await response.json().catch(() => null)) as
    | { token?: string; player: Player; error?: string }
    | null;
  if (!response.ok || !data) throw new HttpError(response.status, data?.error ?? response.statusText);
  return data;
}
