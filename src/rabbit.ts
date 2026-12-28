import * as THREE from 'three';
import { CFG } from './config';
import { createLabel, disposeLabel } from './label';
import { createRabbit } from './models';
import { rowZ } from './world';

export type Direction = 'up' | 'down' | 'left' | 'right';

export const STEP: Record<Direction, { col: number; row: number; yaw: number }> = {
  up: { col: 0, row: 1, yaw: 0 },
  down: { col: 0, row: -1, yaw: Math.PI },
  left: { col: -1, row: 0, yaw: Math.PI / 2 },
  right: { col: 1, row: 0, yaw: -Math.PI / 2 },
};

export class Rabbit {
  col = 0;
  row = 0;
  hopping = false;

  private readonly model;
  private readonly from = new THREE.Vector2();
  private readonly to = new THREE.Vector2();
  private t = 0;
  private yaw = 0;
  private time = 0;
  private landing = 0;
  private readonly fling = new THREE.Vector3();
  private dead = false;
  private label: THREE.Sprite | null = null;

  constructor(private scene: THREE.Scene, shadow = true) {
    this.model = createRabbit(shadow);
    scene.add(this.model.root);
  }

  get root() {
    return this.model.root;
  }

  get position() {
    return this.model.root.position;
  }

  wear(costume: string) {
    this.model.wear(costume);
  }

  paint(color: string) {
    this.model.paint(color);
  }

  /** Ник над головой; null убирает его. */
  setName(name: string | null, color: string) {
    if (this.label) {
      this.root.remove(this.label);
      disposeLabel(this.label);
    }
    this.label = name ? createLabel(name, color) : null;
    if (this.label) this.root.add(this.label);
  }

  dispose() {
    this.setName(null, '');
    this.scene.remove(this.root);
    this.model.dispose();
  }

  /** Поворачивает кролика на месте: в магазине он крутится в примерке. */
  turn(angle: number) {
    this.yaw += angle;
  }

  reset() {
    this.col = this.row = 0;
    this.hopping = this.dead = false;
    this.t = this.yaw = this.landing = 0;
    this.model.root.position.set(0, 0, 0);
    this.model.root.rotation.set(0, 0, 0);
    this.model.body.scale.set(1, 1, 1);
    this.model.body.rotation.set(0, 0, 0);
    if (this.label) this.label.visible = true;
  }

  /** Ставит живого кролика в клетку. */
  place(col: number, row: number, dir: Direction = 'up') {
    this.reset();
    this.yaw = this.root.rotation.y = STEP[dir].yaw;
    this.col = col;
    this.row = row;
    this.position.set(col * CFG.tile, 0, rowZ(row));
  }

  /** Прыжок в соседнюю клетку; если она занята, кролик подпрыгивает на месте. */
  hop(dir: Direction, blocked: boolean, expected?: { col: number; row: number }) {
    const step = STEP[dir];
    this.yaw = step.yaw;
    this.from.set(this.position.x, this.position.z);
    if (!blocked) {
      this.col += step.col;
      this.row += step.row;
    }
    // Пропустили прыжок другого игрока: ставим его сразу на место.
    if (expected && (this.dead || this.col !== expected.col || this.row !== expected.row))
      return this.place(expected.col, expected.row, dir);
    this.to.set(this.col * CFG.tile, rowZ(this.row));
    this.t = 0;
    this.hopping = true;
  }

  /** Машина отбрасывает кролика в сторону своего движения. */
  hit(velocity: number) {
    this.dead = true;
    if (this.label) this.label.visible = false;
    this.hopping = false;
    this.fling.set(velocity * 0.9, 9, 3);
  }

  /** Возвращает true в кадре, когда кролик приземлился. */
  update(dt: number) {
    this.time += dt;
    const { root, body, ears } = this.model;

    if (this.dead) {
      this.fling.y -= 26 * dt;
      root.position.addScaledVector(this.fling, dt);
      if (root.position.y > 0.05) {
        root.rotation.x += dt * 9;
        root.rotation.z -= Math.sign(this.fling.x) * dt * 7;
      } else {
        root.position.y = 0.05;
        this.fling.set(this.fling.x * 0.4, Math.abs(this.fling.y) > 3 ? -this.fling.y * 0.35 : 0, 0);
        if (this.fling.y === 0) this.fling.x = 0;
      }
      return false;
    }

    let landed = false;
    let lift = 0;
    if (this.hopping) {
      this.t = Math.min(1, this.t + dt / CFG.hopTime);
      lift = Math.sin(this.t * Math.PI);
      root.position.x = THREE.MathUtils.lerp(this.from.x, this.to.x, this.t);
      root.position.z = THREE.MathUtils.lerp(this.from.y, this.to.y, this.t);
      if (this.t === 1) {
        this.hopping = false;
        this.landing = 1;
        landed = true;
      }
    }
    root.position.y = lift * CFG.hopHeight;

    // Поворот по кратчайшей дуге.
    const diff = Math.atan2(Math.sin(this.yaw - root.rotation.y), Math.cos(this.yaw - root.rotation.y));
    root.rotation.y += diff * Math.min(1, dt * 22);

    // Растяжение в полёте, сжатие при посадке, лёгкое дыхание в покое.
    this.landing = Math.max(0, this.landing - dt * 7);
    const breathe = Math.sin(this.time * 4) * 0.02;
    const stretch = 1 + lift * 0.18 - this.landing * 0.22 + breathe;
    body.scale.set(1 / Math.sqrt(stretch), stretch, 1 / Math.sqrt(stretch));
    body.rotation.x = -lift * 0.18;

    const twitch = Math.max(0, Math.sin(this.time * 1.7) - 0.93) * 4;
    ears.forEach((ear, i) => {
      ear.rotation.x = 0.12 + lift * 0.9 - this.landing * 0.25 + (i ? twitch : 0);
    });
    return landed;
  }
}
