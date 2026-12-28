/**
 * Замена WebSocket там, где веб-сервер его не пропускает: сервер пишет сообщения
 * строками в один длинный ответ, а свои мы шлём отдельными запросами.
 * Снаружи ведёт себя как WebSocket.
 */
export class Stream {
  readyState: number = WebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;

  private readonly abort = new AbortController();
  private line = '';
  private sent = 0;
  private waiting: string[] = [];

  constructor() {
    queueMicrotask(() => {
      if (this.readyState !== WebSocket.CONNECTING) return;
      this.readyState = WebSocket.OPEN;
      this.onopen?.();
    });
  }

  /** Первым сообщением идёт приветствие с ключом входа: оно и открывает ответ. */
  send(data: string) {
    if (this.readyState !== WebSocket.OPEN) return;
    const n = this.sent++;
    if (n === 0) void this.listen(data);
    else if (this.line) void this.say(data, n);
    else this.waiting.push(data);
  }

  close() {
    this.end(1000, '');
  }

  private async listen(hello: string) {
    try {
      const response = await this.post('/api/live', hello);
      const reader = response.body!.getReader();
      const text = new TextDecoder();
      let rest = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (rest + text.decode(value, { stream: true })).split('\n');
        rest = lines.pop()!;
        for (const data of lines) this.receive(data);
      }
    } catch {
      // Обрыв связи: ниже о нём узнает игра.
    }
    this.end(1006, '');
  }

  private receive(data: string) {
    if (this.readyState !== WebSocket.OPEN) return;
    const service = JSON.parse(data) as { k: string; id: string; code: number; reason: string };
    if (service.k === 'line') {
      this.line = service.id;
      this.waiting.splice(0).forEach((message, i) => void this.say(message, i + 1));
    } else if (service.k === 'close') this.end(service.code, service.reason);
    else this.onmessage?.({ data });
  }

  /** Запросы могут обогнать друг друга, порядок сервер восстановит по номеру. */
  private async say(data: string, n: number) {
    try {
      await this.post(`/api/live/${this.line}`, `{"n":${n},"msg":${data}}`);
    } catch {
      this.end(1006, '');
    }
  }

  private async post(url: string, body: string) {
    const headers = { 'Content-Type': 'application/json' };
    const response = await fetch(url, { method: 'POST', headers, body, signal: this.abort.signal });
    if (!response.ok) throw new Error(String(response.status));
    return response;
  }

  private end(code: number, reason: string) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.abort.abort();
    this.onclose?.({ code, reason });
  }
}
