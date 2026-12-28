import * as THREE from 'three';
import { Sound } from './audio';
import type { GameResult } from './account';
import { CFG } from './config';
import { Particles } from './particles';
import { Rabbit, STEP, type Direction } from './rabbit';
import { World } from './world';

export type State = 'menu' | 'playing' | 'paused' | 'crashed' | 'over';

export interface Snapshot {
  state: State;
  score: number;
  best: number;
  carrots: number;
  isRecord: boolean;
}

const BEST_KEY = 'rabbit-run.best';
const SKY = 0xbfe6f5;

export class Game {
  state: State = 'menu';
  readonly sound = new Sound();
  onChange: (s: Snapshot) => void = () => {};
  onGameOver: (result: GameResult) => void = () => {};

  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.5, 120);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sun = new THREE.DirectionalLight(0xfff0d2, 2.6);
  private readonly world = new World(this.scene);
  private readonly rabbit = new Rabbit(this.scene);
  private readonly particles = new Particles(this.scene);
  private readonly focus = new THREE.Vector3();
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');

  private score = 0;
  private carrots = 0;
  /** Время игры без пауз, с. */
  private played = 0;
  private best = Number(localStorage.getItem(BEST_KEY)) || 0;
  private isRecord = false;
  private queued: Direction | null = null;
  private shake = 0;
  private crashTimer = 0;
  private hornCooldown = 0;
  private last = 0;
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

    this.scene.background = new THREE.Color(SKY);
    this.scene.fog = new THREE.Fog(SKY, 32, 62);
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

  start() {
    this.sound.unlock();
    this.score = this.carrots = this.played = 0;
    this.isRecord = false;
    this.queued = null;
    this.shake = 0;
    this.world.reset();
    this.rabbit.reset();
    this.particles.clear();
    // Из меню камера плавно подъезжает, после проигрыша сразу возвращается на старт.
    if (this.state !== 'menu') this.focus.set(0, 0, 0);
    this.setState('playing');
  }

  togglePause() {
    if (this.state === 'playing') this.setState('paused');
    else if (this.state === 'paused') this.setState('playing');
  }

  pause() {
    if (this.state === 'playing') this.setState('paused');
  }

  move(dir: Direction, repeat = false) {
    if (this.state !== 'playing') return;
    if (this.rabbit.hopping) {
      // Запоминаем одно нажатие, чтобы быстрые прыжки не терялись.
      if (!repeat) this.queued = dir;
      return;
    }
    const step = STEP[dir];
    const col = this.rabbit.col + step.col;
    const row = this.rabbit.row + step.row;
    const tooFarBack = row < Math.max(0, this.score - CFG.maxRetreat);
    this.rabbit.hop(dir, tooFarBack || this.world.isBlocked(col, row));
    this.sound.hop();
  }

  /** Один шаг симуляции. */
  step(dt: number) {
    if (this.state === 'paused') return;
    this.world.update(dt);
    const landed = this.rabbit.update(dt);
    this.particles.update(dt);
    this.shake = Math.max(0, this.shake - dt * 2.2);

    if (this.state === 'playing') this.play(dt, landed);
    else if (this.state === 'crashed') {
      this.crashTimer -= dt;
      if (this.crashTimer <= 0) this.setState('over');
    }

    if (this.state !== 'crashed' && this.state !== 'over') {
      const k = 1 - Math.exp(-dt * 7);
      this.focus.x += (this.rabbit.position.x * 0.6 - this.focus.x) * k;
      this.focus.z += (this.rabbit.position.z + this.menuShift - this.focus.z) * k;
    }
  }

  /** В меню камера отъезжает назад, чтобы кролик был виден над панелью. */
  private get menuShift() {
    return this.state === 'menu' ? 4 : 0;
  }

  private play(dt: number, landed: boolean) {
    const { rabbit, world } = this;
    const { x, z } = rabbit.position;
    this.played += dt;

    const hit = world.hitTest(x, z);
    if (hit) {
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
        this.score = rabbit.row;
        world.ensure(this.score);
        this.emit();
      }
      if (this.queued) {
        const dir = this.queued;
        this.queued = null;
        this.move(dir);
      }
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

  private crash(velocity: number) {
    this.rabbit.hit(velocity);
    this.sound.crash();
    this.particles.burst(this.rabbit.position, 0xffffff, 22, 7);
    this.shake = this.calm.matches ? 0 : 1;
    this.crashTimer = 0.9;
    if (this.score > this.best) {
      this.best = this.score;
      this.isRecord = true;
      localStorage.setItem(BEST_KEY, String(this.best));
      this.sound.record();
    }
    this.setState('crashed');
    this.onGameOver({
      score: this.score,
      carrots: this.carrots,
      durationMs: Math.round(this.played * 1000),
    });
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
    const { state, score, best, carrots, isRecord } = this;
    return { state, score, best, carrots, isRecord };
  }

  private emit() {
    this.onChange(this.snapshot());
  }

  render() {
    const f = this.focus;
    const portrait = this.camera.aspect < 1;
    const far = portrait ? 1.25 : 1;
    const jolt = this.shake ** 2 * 0.5;
    this.camera.position.set(
      f.x + 2.5 + (Math.random() - 0.5) * jolt,
      12 * far + (Math.random() - 0.5) * jolt,
      f.z + 9.5 * far,
    );
    this.camera.lookAt(f.x, 0, f.z - 4.5);

    // Свет едет за игроком шагами в клетку, чтобы тени не дрожали.
    const sx = Math.round(f.x / CFG.tile) * CFG.tile;
    const sz = Math.round(f.z / CFG.tile) * CFG.tile;
    this.sun.target.position.set(sx, 0, sz - 8);
    this.sun.position.set(sx - 16, 30, sz + 6);

    this.renderer.render(this.scene, this.camera);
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
