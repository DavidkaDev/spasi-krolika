import * as THREE from 'three';
import type { Role } from './account';
import { titled } from './label';
import { Sound } from './audio';
import { Boom } from './boom';
import helpers from '../server/helpers.json';
import { CFG, levelOf } from './config';
import { skyOf } from './models';
import { Online, type ChatLine, type Failure, type HelperId, type Over, type Spawn, type Tick, type View } from './online';
import { Others } from './others';
import { Particles } from './particles';
import { Rabbit, STEP, type Direction } from './rabbit';
import { Snow } from './snow';
import { groundAt, groundY, isSlopeTop, terrain } from './terrain';
import { World } from './world';

export type State = 'menu' | 'joining' | 'playing' | 'crashed' | 'offer' | 'ad' | 'over' | 'watching';

export interface Snapshot {
  state: State;
  score: number;
  best: number;
  carrots: number;
  isRecord: boolean;
  /** Секунд до конца выбора в состоянии offer. */
  secondsLeft: number;
  /** Есть соединение с общим миром. */
  online: boolean;
  shield: number;
  /** Машины сейчас не задевают кролика. */
  ghost: boolean;
  /** Помощник, которого ждём от сервера. */
  asked: HelperId | null;
  players: number;
  /** За кем смотрит зритель; null: никто не бежит. */
  watched: { name: string; score: number; best: number } | null;
  /** Почему закончилась игра или не вышло войти в общий мир. */
  reason: Failure | 'idle' | null;
}

const BEST_KEY = 'rabbit-run.best';

export class Game {
  state: State = 'menu';
  readonly sound = new Sound();
  onChange: (s: Snapshot) => void = () => {};
  /** Сервер записал забег в аккаунт. */
  onSaved: () => void = () => {};
  /** Кролика сбили, и сразу начинается новый забег. */
  onRestart: (score: number, isRecord: boolean) => void = () => {};
  /** Кролика сбила машина. */
  onCrash: () => void = () => {};
  /** Помощник включился: в аккаунте стало меньше предметов или морковок. */
  onChat: (lines: ChatLine[]) => void = () => {};
  onUnchat: (ids: number[]) => void = () => {};
  onSlow: (text: string) => void = () => {};
  onHelped: () => void = () => {};
  /** Короткое сообщение игроку: щит помог или помощник не сработал. */
  onNews: (title: string, text: string) => void = () => {};
  /** Кролик прошёл большую дорогу и попал на новый уровень. */
  onLevel: (level: number) => void = () => {};

  private readonly sky = new THREE.Color(skyOf(1).sky);
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.5, 120);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sun = new THREE.DirectionalLight(0xfff0d2, 2.6);
  private readonly world = new World(this.scene);
  private readonly rabbit = new Rabbit(this.scene);
  private readonly others = new Others(this.scene);
  private readonly particles = new Particles(this.scene);
  private readonly boom = new Boom(this.scene);
  private readonly snow = new Snow(this.scene);
  /** Земля под рядами: за краем дороги видна трава, а не пустота. */
  private readonly base = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400),
    new THREE.MeshLambertMaterial({ color: skyOf(1).edge }),
  );
  private readonly focus = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly tint = new THREE.Color();
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');

  private score = 0;
  private carrots = 0;
  private best = Number(localStorage.getItem(BEST_KEY)) || 0;
  private isRecord = false;
  private queued: Direction | null = null;
  private shake = 0;
  private crashTimer = 0;
  private offerEndsAt = 0;
  private secondsLeft = 0;
  private hornCooldown = 0;
  private skidHeard = false;
  private wasGhost = false;
  private last = 0;
  private clock = 0;
  private reason: Snapshot['reason'] = null;

  // Общий мир.
  private name = '';
  private link: Online | null = null;
  private players = 0;
  /** Дорога уже пришла с сервера, время идёт по его часам. */
  private shared = false;
  /** Ждём новый забег: сообщения о прошлом уже не важны. */
  private expectSpawn = false;
  /** Что сервер знает о кролике после прыжка с номером ack. */
  private truth = { ack: 0, col: 0, row: 0 };
  /** Сервер подтвердил столкновение. */
  private confirmed = false;
  private pendingOver: Over | null = null;
  private target = { id: 0, name: '', score: 0, best: 0 };
  /** Вошли, только чтобы посмотреть на других. */
  private onlyWatch = false;
  private role?: Role;

  /** Щит выдержит столько ударов, а до ghostUntil машины кролика не задевают. */
  private shield = 0;
  private ghostUntil = 0;
  /** Помощник, которого мы попросили у сервера. */
  private asked: HelperId | null = null;
  private flying = false;
  /** Сколько ещё ждём от сервера подтверждения спуска; 0: не ждём. */
  private slideWait = 0;
  private readonly bubble = new THREE.Mesh(
    new THREE.SphereGeometry(1.05, 24, 16),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false }),
  );

  /** Верхний край панели на экране, px: кролик должен быть виден над ней. */
  clearTop = Infinity;
  private lift = 0;
  private showcase = false;
  /** 0: обычная камера, 1: крупный план кролика в магазине. */
  private closeUp = 0;
  /** 1: кролик на спуске, камера ниже и сбоку, чтобы горку было видно. */
  private hill = 0;
  private pixelRatio = Math.min(devicePixelRatio, 2);
  private slowTime = 0;
  private frames = 0;
  private averageBefore = 0;
  private ratioBefore = 0;
  private qualityLocked = false;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.shadowMap.enabled = true;

    this.scene.background = this.sky;
    this.scene.fog = new THREE.Fog(this.sky, 32, 62);
    this.scene.add(new THREE.HemisphereLight(0xdff3ff, 0x7d9a5a, 1.7));

    const s = this.sun.shadow;
    s.mapSize.set(1536, 1536);
    s.camera.left = -26;
    s.camera.right = 26;
    s.camera.top = 34;
    s.camera.bottom = -18;
    s.camera.near = 1;
    s.camera.far = 90;
    s.normalBias = 0.04;
    this.sun.castShadow = true;
    this.scene.add(this.sun, this.sun.target);

    this.base.rotation.x = -Math.PI / 2;
    this.scene.add(this.base);

    this.bubble.visible = false;
    this.scene.add(this.bubble);

    this.world.reset();
    this.focus.z = this.menuShift;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.renderer.setAnimationLoop((now) => {
      // Ограничение шага: после подвисания машины не проскочат сквозь кролика.
      const elapsed = (now - this.last) / 1000;
      const dt = Math.min(elapsed, 0.05);
      this.adaptQuality(elapsed);
      this.last = now;
      this.step(dt);
      this.render();
    });
  }

  /** Показывает ожидание, пока игрок входит в аккаунт. */
  prepareWorld() {
    this.sound.unlock();
    this.reason = null;
    this.expectSpawn = true;
    this.setState('joining');
  }

  enterWorld(token: string, name: string, watch = false, role?: Role) {
    this.name = name;
    this.role = role;
    this.onlyWatch = watch;
    this.link = new Online(token, {
      welcome: (slopes) => (terrain.slopes = slopes),
      helped: ({ item, shield, ghost }) => {
        this.asked = null;
        this.shield = shield;
        this.ghostUntil = Math.max(this.ghostUntil, ghost);
        this.flying = item === 'wings';
        this.sound.help();
        this.particles.burst(this.rabbit.position, 0xffd45c, 16, 5);
        this.onHelped();
        this.emit();
      },
      noHelp: (text) => {
        this.asked = null;
        if (text) this.onNews('Не вышло', text);
        this.emit();
      },
      chat: (lines) => this.onChat(lines),
      unchat: (ids) => this.onUnchat(ids),
      slow: (text) => this.onSlow(text),
      spawn: (msg) => this.spawned(msg),
      tick: (msg) => this.tick(msg),
      view: (msg) => this.view(msg),
      dead: ({ velocity, offer }) => {
        if (this.state === 'playing') this.crash(velocity);
        if (this.state === 'crashed') this.confirmed = offer;
      },
      over: (msg) => this.over(msg),
      saved: () => this.onSaved(),
      lost: () => this.lost(),
      failed: (reason) => this.failed(reason),
    }, watch);
  }

  /** Возвращается в меню из общего мира. */
  leaveWorld(reason: Snapshot['reason'] = null) {
    this.link?.close();
    this.link = null;
    this.shared = false;
    terrain.slopes = false;
    this.flying = false;
    this.shield = this.ghostUntil = this.slideWait = 0;
    this.asked = null;
    this.others.clear();
    this.particles.clear();
    this.boom.clear();
    this.world.reset();
    this.rabbit.reset();
    this.rabbit.setName(null, '');
    this.rabbit.root.visible = true;
    this.score = this.carrots = 0;
    this.shake = 0;
    this.reason = reason;
    this.focus.set(0, 0, 4);
    this.setState('menu');
  }

  /** Ещё один забег. */
  again() {
    if (!this.link || (this.state !== 'over' && this.state !== 'watching')) return;
    this.reason = null;
    this.expectSpawn = true;
    this.setState('joining');
    this.link.again();
  }

  private spawned(msg: Spawn) {
    this.expectSpawn = this.confirmed = false;
    this.pendingOver = null;
    this.shared = true;
    this.queued = null;
    this.shake = 0;
    this.isRecord = false;
    this.asked = null;
    this.slideWait = 0;
    this.shield = msg.shield;
    this.ghostUntil = msg.ghost;
    const fly = this.flying && this.state === 'playing';
    const slide = !fly && Boolean(msg.slide) && this.state === 'playing';
    this.flying = false;
    const level = levelOf(this.score);
    this.score = msg.score;
    this.carrots = msg.carrots;
    this.truth = { ack: msg.ack, col: msg.col, row: msg.row };
    // В пути старая дорога ещё видна: новые ряды только добавляются к ней.
    if (fly || slide) this.world.add(msg.rows);
    else this.world.reset({ rows: msg.rows, center: msg.row });
    for (const index of msg.eaten) this.world.hideCarrot(index);
    this.others.clear();
    this.particles.clear();
    this.boom.clear();
    // Спуск мог начаться раньше ответа сервера: тогда кролик просто бежит дальше.
    if (fly) this.rabbit.travel('fly', msg.col, msg.row);
    else if (!slide) this.rabbit.place(msg.col, msg.row);
    else if (!this.rabbit.travelling || this.rabbit.row !== msg.row) this.rabbit.travel('slide', msg.col, msg.row);
    this.rabbit.setName(titled(this.name, this.role), '#ffd45c');
    this.rabbit.root.visible = true;
    if (!fly && !slide) this.focus.set(this.rabbit.position.x * this.sideways, groundY(msg.row), this.rabbit.position.z);
    this.setState('playing');
    if ((fly || slide) && levelOf(msg.score) > level) this.levelUp();
  }

  /** После забега показывает других игроков: 0 лидера, 1 и -1 следующего и предыдущего. */
  watch(step: number) {
    if (!this.link || (this.state !== 'over' && this.state !== 'watching')) return;
    if (this.link.open) return this.link.watch(step);
    this.reason = 'offline';
    this.setState('over');
  }

  private view(msg: View) {
    if (this.state !== 'over' && this.state !== 'watching' && !(this.state === 'joining' && this.onlyWatch)) return;
    this.onlyWatch = this.expectSpawn = false;
    this.shared = true;
    this.reason = null;
    this.target = { id: msg.target, name: msg.name, score: msg.score, best: msg.best };
    // Кролик мог отступить от своего результата: дорогу строим вокруг него самого.
    const row = msg.rabbits.find((r) => r.id === msg.target)?.row ?? msg.score;
    this.world.reset({ rows: msg.rows, center: row });
    for (const index of msg.eaten) this.world.hideCarrot(index);
    this.others.clear();
    this.particles.clear();
    this.boom.clear();
    for (const rabbit of msg.rabbits) this.others.apply(rabbit);
    this.rabbit.root.visible = false;
    const at = this.others.get(msg.target)?.position;
    this.setState('watching');
    this.focus.set((at?.x ?? 0) * this.sideways, groundY(row), (at?.z ?? 0) + this.menuShift);
  }

  private follow() {
    const rabbit = this.others.get(this.target.id);
    if (!rabbit) return;
    this.world.follow(rabbit.row);
    if (rabbit.row <= this.target.score) return;
    this.target.score = rabbit.row;
    this.target.best = Math.max(this.target.best, rabbit.row);
    this.emit();
  }

  private tick(msg: Tick) {
    if (msg.rows) this.world.add(msg.rows);
    for (const index of msg.eaten ?? []) this.world.hideCarrot(index);
    for (const index of msg.grown ?? []) this.world.growCarrot(index);
    for (const id of msg.gone ?? []) this.others.remove(id);
    if (this.state !== 'over') for (const view of msg.rabbits ?? []) this.others.apply(view);
    const changed = msg.online !== this.players || (msg.you && msg.you.carrots !== this.carrots);
    this.players = msg.online;
    if (msg.you) {
      this.truth = msg.you;
      this.carrots = msg.you.carrots;
      // Сервер считает с задержкой: пока действует наша неуязвимость, про щит он может ещё не знать.
      if (this.clock >= this.ghostUntil) this.shield = msg.you.shield;
      this.ghostUntil = Math.max(this.ghostUntil, msg.you.ghost);
    }
    if (changed) this.emit();
  }

  private over(msg: Over) {
    if (this.expectSpawn) return;
    if (this.state === 'crashed' && this.crashTimer > 0) {
      this.pendingOver = msg;
      return;
    }
    this.score = msg.score;
    this.carrots = msg.carrots;
    if (msg.reason === 'idle') this.reason = 'idle';
    if (this.state === 'over') this.emit();
    else if (this.state === 'crashed' || this.state === 'offer') this.restart();
    else this.closeRun();
  }

  /** true: восстановить связь и продолжить забег. */
  private lost() {
    if (this.state === 'playing') this.setState('joining');
    if (this.state === 'joining') return true;
    if (this.state === 'watching') {
      this.reason = 'offline';
      this.setState('over');
    }
    // Сбитого кролика сервер не ждёт: забег уже сохранён.
    if (this.state !== 'over') this.closeRun();
    return false;
  }

  private failed(reason: Failure) {
    if (this.state !== 'over' || reason === 'banned') this.leaveWorld(reason);
  }

  /** Заканчивает игру по желанию игрока: только после этого показываются итоги. */
  quit() {
    if (!this.link || !['playing', 'crashed', 'offer', 'ad'].includes(this.state)) return;
    this.link.quit();
    this.closeRun();
  }

  wear(costume: string) {
    this.rabbit.wear(costume);
  }

  paint(color: string) {
    this.rabbit.paint(color);
  }

  /** Крупный план для примерки. */
  setShowcase(on: boolean) {
    if (on === this.showcase) return;
    this.showcase = on;
    this.rabbit.reset();
    if (on) this.rabbit.turn(Math.PI * 0.8);
  }

  /** Пишет в общий чат. false: связи нет. */
  say(text: string) {
    if (!this.link?.open) return false;
    this.link.say(text);
    return true;
  }

  /** Просит у сервера помощника: из запаса или сразу за морковки. */
  help(item: HelperId) {
    if (this.state !== 'playing' || !this.link || this.asked || this.slideWait || this.rabbit.travelling) return;
    if ((item === 'shield' && this.shield) || (item === 'ghost' && this.clock < this.ghostUntil)) return;
    this.asked = item;
    this.queued = null;
    this.link.use(item);
    this.emit();
  }

  move(dir: Direction, repeat = false) {
    // Крылья унесут кролика с того места, где он стоит, а на спуске он бежит сам.
    if (this.state !== 'playing' || this.asked === 'wings' || this.slideWait) return;
    if (this.rabbit.hopping) {
      // Запоминаем одно нажатие, чтобы быстрые прыжки не терялись.
      if (!repeat) this.queued = dir;
      return;
    }
    const step = STEP[dir];
    const col = this.rabbit.col + step.col;
    const row = this.rabbit.row + step.row;
    // Назад можно идти до самого старта.
    this.rabbit.hop(dir, row < 0 || this.world.isBlocked(col, row));
    // Прыжок виден сразу, сервер проверяет его следом.
    this.link?.hop(dir);
    this.sound.hop();
  }

  /** Один шаг симуляции. */
  step(dt: number) {
    this.clock = this.shared ? this.link!.now() : this.clock + dt;
    this.world.update(this.clock);
    this.others.update(dt);
    this.closeUp += ((this.showcase ? 1 : 0) - this.closeUp) * (1 - Math.exp(-dt * 6));
    if (this.showcase) this.rabbit.turn(dt * 0.9);
    const landed = this.rabbit.update(dt);
    this.particles.update(dt);
    this.boom.update(dt);
    this.drawBubble();
    this.hill += ((this.rabbit.sliding ? 1 : 0) - this.hill) * (1 - Math.exp(-dt * 4));
    if (this.rabbit.skidding) this.particles.burst(this.rabbit.position, 0xffffff, 1, 3.5);
    if (this.rabbit.skidding && !this.skidHeard) this.sound.skid();
    this.skidHeard = this.rabbit.skidding;
    this.shake = Math.max(0, this.shake - dt * 2.2);
    this.paintSky(dt);

    if (this.state !== 'watching') this.world.follow(this.rabbit.travelling ? Math.round(-this.rabbit.position.z / CFG.tile) : this.rabbit.row);
    if (this.state === 'playing') this.play(dt, landed);
    else if (this.state === 'crashed') {
      this.crashTimer -= dt;
      if (this.crashTimer <= 0) {
        if (this.confirmed) this.offer();
        else if (this.pendingOver) this.over(this.pendingOver);
        // Сервер не увидел столкновения: кролик цел, продолжаем.
        else if (this.crashTimer < -0.6) {
          this.rabbit.place(this.truth.col, this.truth.row);
          this.setState('playing');
        }
      }
    } else if (this.state === 'offer') {
      const seconds = Math.ceil((this.offerEndsAt - performance.now()) / 1000);
      if (seconds <= 0) this.finish();
      else if (seconds !== this.secondsLeft) {
        this.secondsLeft = seconds;
        this.emit();
      }
    }

    if (this.state === 'watching') this.follow();
    const at =
      this.state === 'watching'
        ? this.others.get(this.target.id)?.position
        : this.state === 'menu' || this.state === 'playing'
          ? this.rabbit.position
          : undefined;
    if (at) {
      const k = 1 - Math.exp(-dt * 7);
      this.focus.x += (at.x * this.sideways - this.focus.x) * k;
      this.focus.z += (at.z + this.menuShift - this.focus.z) * k;
      this.focus.y += (groundAt(at.z) - this.focus.y) * k;
    }
  }

  /** Небо и земля вдали плавно меняются вслед за уровнем. */
  private paintSky(dt: number) {
    const { sky, edge, snow } = skyOf(levelOf(-this.focus.z / CFG.tile));
    const k = 1 - Math.exp(-dt * 2.5);
    this.sky.lerp(this.tint.set(sky), k);
    (this.scene.fog as THREE.Fog).color.copy(this.sky);
    this.base.material.color.lerp(this.tint.set(edge), k);
    // Кому мешает движение на экране, тем снегопад не показываем: зима видна по земле.
    this.snow.update(dt, snow && !this.calm.matches, this.focus);
  }

  /** Насколько камера идёт вбок за кроликом. На узком экране почти полностью, иначе у края его не видно. */
  private get sideways() {
    return this.camera.aspect < 1 ? 0.92 : 0.6;
  }

  /** В меню камера отъезжает назад, чтобы кролик был виден над панелью. */
  private get menuShift() {
    return this.state === 'menu' ? 4 : this.state === 'watching' ? 2 : 0;
  }

  private play(dt: number, landed: boolean) {
    const { rabbit, world } = this;
    const { x, z } = rabbit.position;

    if (this.slideWait > 0) {
      this.slideWait = Math.max(0, this.slideWait - dt);
      // Сервер не подтвердил спуск: возвращаемся туда, где он видит кролика.
      if (this.slideWait === 0) rabbit.place(this.truth.col, this.truth.row);
    }
    const hit = rabbit.travelling || this.clock < this.ghostUntil ? null : world.hitTest(x, z);
    if (hit && this.shield) {
      this.shield--;
      this.ghostUntil = this.clock + helpers.find((h) => h.id === 'shield')!.seconds;
      this.sound.shield();
      this.particles.burst(rabbit.position, 0x6fd3ff, 24, 6);
      this.onNews('Щит спас!', 'Он сломался, скорее уходи с дороги');
      this.emit();
      this.link?.hit(hit.row.velocity);
    } else if (hit) {
      this.link?.hit(hit.row.velocity);
      this.crash(hit.row.velocity);
      return;
    }

    if (landed) {
      this.particles.burst(rabbit.position, 0xe8e2d0, 4, 1.6);
      if (world.takeCarrot(rabbit.col, rabbit.row)) {
        this.carrots++;
        this.sound.carrot();
        this.particles.burst(rabbit.position, 0xff8a2b, 12, 4);
        this.emit();
      }
      if (rabbit.row > this.score) {
        const level = levelOf(rabbit.row);
        const before = levelOf(this.score);
        this.score = rabbit.row;
        if (level > before) this.levelUp();
        this.emit();
      }
      if (this.link && isSlopeTop(rabbit.row) && !this.slideWait) {
        this.slideWait = 4;
        this.queued = null;
        rabbit.travel('slide', rabbit.col, Math.ceil(rabbit.row / CFG.levelRows) * CFG.levelRows);
        return;
      }
      if (this.queued) {
        const dir = this.queued;
        this.queued = null;
        this.move(dir);
      }
    }

    // Сервер выполнил все прыжки, но кролик у него в другой клетке: верим серверу.
    if (this.link && !rabbit.hopping && this.truth.ack === this.link.sent) {
      const { col, row } = this.truth;
      if (rabbit.col !== col || rabbit.row !== row) rabbit.place(col, row);
    }

    // Сигналит машина, перед которой стоит кролик.
    this.hornCooldown -= dt;
    const row = world.rows.get(rabbit.row);
    if (this.hornCooldown <= 0 && row?.vehicles.length) {
      const dir = Math.sign(row.velocity);
      const danger = row.vehicles.some((v) => {
        const time = ((x - v.x) * dir - v.halfLength) / Math.abs(row.velocity);
        return time > 0 && time < 0.7;
      });
      if (danger) {
        this.sound.horn();
        this.hornCooldown = 1.6;
      }
    }
  }

  private levelUp() {
    this.sound.record();
    this.particles.burst(this.rabbit.position, 0xffd45c, 30, 7);
    this.onLevel(levelOf(this.score));
  }

  /** Пузырь вокруг кролика: голубой щит или фиолетовая невидимка. Перед концом мигает. */
  private drawBubble() {
    const left = this.ghostUntil - this.clock;
    const ghost = left > 0;
    const on = this.state === 'playing' && (ghost || this.shield > 0);
    this.bubble.visible = on && (!ghost || left > 1.5 || Math.sin(left * 25) > 0);
    this.bubble.material.color.setHex(ghost ? 0xb18cff : 0x5cc8ff);
    const { x, y, z } = this.rabbit.position;
    this.bubble.position.set(x, y + 0.75, z);
    if (ghost !== this.wasGhost) {
      this.wasGhost = ghost;
      this.emit();
    }
  }

  private crash(velocity: number) {
    this.slideWait = this.shield = 0;
    this.rabbit.hit(velocity);
    this.sound.crash();
    this.particles.burst(this.rabbit.position, 0xffffff, 16, 7);
    this.particles.burst(this.rabbit.position, 0xff8a1f, 18, 9);
    this.particles.burst(this.rabbit.position, 0xffd23f, 14, 8);
    this.boom.start(this.rabbit.position);
    this.onCrash();
    this.shake = this.calm.matches ? 0 : 1;
    this.crashTimer = 0.9;
    this.confirmed = false;
    this.pendingOver = null;
    this.setState('crashed');
  }

  private offer() {
    this.offerEndsAt = performance.now() + CFG.reviveSeconds * 1000;
    this.secondsLeft = CFG.reviveSeconds;
    this.setState('offer');
  }

  /** Игрок выбрал рекламу: отсчёт останавливается до её конца. */
  watchAd() {
    if (this.state !== 'offer') return false;
    this.link?.watchAd();
    this.setState('ad');
    return true;
  }

  /** Продолжает ту же игру с ближайшей безопасной клетки. */
  revive() {
    if (this.state !== 'ad') return;
    this.setState('joining');
    this.link?.revive();
  }

  /** Игрок не стал возрождаться: результат засчитан, дальше новый забег. */
  finish() {
    if (this.state !== 'crashed' && this.state !== 'offer' && this.state !== 'ad') return;
    this.link?.quit();
    this.restart();
  }

  private restart() {
    this.keepBest();
    this.onRestart(this.score, this.isRecord);
    this.reason = null;
    this.expectSpawn = true;
    this.setState('joining');
    this.link?.again();
  }

  private closeRun() {
    this.others.clear();
    this.keepBest();
    this.setState('over');
  }

  private keepBest() {
    if (this.score > this.best) {
      this.best = this.score;
      this.isRecord = true;
      localStorage.setItem(BEST_KEY, String(this.best));
      this.sound.record();
    }
  }

  /** Рекорд с сервера может быть выше местного. */
  raiseBest(best: number) {
    if (best <= this.best) return;
    this.best = best;
    localStorage.setItem(BEST_KEY, String(best));
    this.emit();
  }

  /** Другой игрок начинает со своим рекордом. */
  resetBest() {
    this.best = 0;
    localStorage.removeItem(BEST_KEY);
    this.emit();
  }

  private setState(state: State) {
    this.state = state;
    this.emit();
  }

  snapshot(): Snapshot {
    const { state, score, best, carrots, isRecord, secondsLeft, players, reason } = this;
    return { state, score, best, carrots, isRecord, secondsLeft, players, reason, online: Boolean(this.link), shield: this.shield, ghost: this.clock < this.ghostUntil, asked: this.asked, watched: this.target.id ? this.target : null };
  }

  private emit() {
    this.onChange(this.snapshot());
  }

  render() {
    const f = this.focus;
    const portrait = this.camera.aspect < 1;
    // На телефоне камера ближе: экран маленький.
    const far = portrait ? 1.1 : window.innerHeight < 520 ? 0.88 : 1;
    const jolt = this.shake ** 2 * 0.5;
    const mix = (a: number, b: number) => a + (b - a) * this.closeUp;
    this.camera.position.set(
      mix(f.x + 2.5 + this.hill * 10.5, 0) + (Math.random() - 0.5) * jolt,
      f.y + mix((12 - this.hill * 4.5) * far, 3.2 * far) + (Math.random() - 0.5) * jolt,
      mix(f.z + (9.5 - this.hill * 7.5) * far, 5.6 * far),
    );
    this.camera.lookAt(mix(f.x, 0), f.y + mix(0, -0.35), mix(f.z - 4.5 + this.hill * 3, 0));

    // Свет едет за игроком шагами в клетку, чтобы тени не дрожали.
    const sx = Math.round(f.x / CFG.tile) * CFG.tile;
    const sz = Math.round(f.z / CFG.tile) * CFG.tile;
    this.sun.target.position.set(sx, f.y, sz - 8);
    this.sun.position.set(sx - 16, f.y + 30, sz + 6);

    // Впереди за спуском земля ниже: подложка не должна её закрывать.
    this.base.position.set(f.x, groundAt(f.z - CFG.rowsAhead * CFG.tile) - 0.6, f.z);

    this.liftAbovePanel();
    this.renderer.render(this.scene, this.camera);
  }

  /** Сдвигает картинку вверх ровно настолько, чтобы панель не закрывала кролика. */
  private liftAbovePanel() {
    const { innerWidth: w, innerHeight: h } = window;
    const at = (this.state === 'watching' && this.others.get(this.target.id)?.position) || this.rabbit.position;
    this.camera.updateMatrixWorld();
    this.point.set(at.x, groundAt(at.z), at.z).project(this.camera);
    const feet = ((1 - this.point.y) / 2) * h + this.lift;
    const wanted = this.state === 'menu' || this.state === 'watching';
    const goal = wanted ? Math.max(0, Math.min(h * 0.45, feet + h * 0.035 - this.clearTop)) : 0;
    this.lift += (goal - this.lift) * 0.15;
    if (this.lift < 0.5) this.camera.clearViewOffset();
    else this.camera.setViewOffset(w, h, 0, this.lift, w, h);
  }

  /** Если видеокарта не держит около 50 кадров/с, понемногу снижаем разрешение. */
  private adaptQuality(elapsed: number) {
    // Длинные паузы означают свёрнутую вкладку, а не слабую видеокарту.
    if (elapsed > 0.1) return;
    this.slowTime += elapsed;
    if (++this.frames < 60) return;
    const average = this.slowTime / this.frames;
    this.frames = this.slowTime = 0;
    if (this.qualityLocked) return;

    // Снижение не ускорило игру: частоту ограничивает экран, возвращаем чёткость.
    if (this.averageBefore && average > this.averageBefore * 0.93) {
      this.qualityLocked = true;
      this.setPixelRatio(this.ratioBefore);
      return;
    }
    this.averageBefore = 0;
    if (average > 0.02 && this.pixelRatio > 0.8) {
      this.averageBefore = average;
      this.ratioBefore = this.pixelRatio;
      this.setPixelRatio(Math.max(0.8, this.pixelRatio * 0.8));
    }
  }

  private setPixelRatio(ratio: number) {
    this.pixelRatio = ratio;
    this.renderer.setPixelRatio(ratio);
    this.resize();
  }

  private resize() {
    const { innerWidth: w, innerHeight: h } = window;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 52 : 45;
    this.camera.updateProjectionMatrix();
  }
}
