import * as THREE from 'three';
import { CFG } from './config';
import {
  VEHICLES,
  createCarrot,
  createGround,
  createTree,
  createVehicle,
  type VehicleKind,
} from './models';

export interface Vehicle {
  mesh: THREE.Mesh;
  x: number;
  halfLength: number;
  halfWidth: number;
}

export interface Row {
  index: number;
  type: 'grass' | 'road';
  group: THREE.Group;
  blocked: Set<number>;
  carrot: { col: number; mesh: THREE.Mesh } | null;
  /** Скорость со знаком: плюс едет вправо, минус влево. */
  velocity: number;
  vehicles: Vehicle[];
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));
const pick = <T>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)];
const lerp = THREE.MathUtils.lerp;

export const rowZ = (index: number) => -index * CFG.tile;
export const difficulty = (index: number) => THREE.MathUtils.clamp(index / CFG.hardestRow, 0, 1);

export class World {
  readonly rows = new Map<number, Row>();
  private next = 0;
  private roadLeft = 0;
  private grassLeft = 0;
  /** Колонка, в которой гарантированно есть проход между деревьями. */
  private pathCol = 0;
  private time = 0;

  constructor(private scene: THREE.Scene) {}

  reset() {
    for (const row of this.rows.values()) this.scene.remove(row.group);
    this.rows.clear();
    this.next = -CFG.rowsBehind;
    this.roadLeft = 0;
    this.grassLeft = 0;
    this.pathCol = 0;
    this.ensure(0);
  }

  /** Достраивает ряды впереди и убирает те, что остались далеко позади. */
  ensure(center: number) {
    while (this.next <= center + CFG.rowsAhead) this.addRow(this.next++);
    for (const [index, row] of this.rows) {
      if (index < center - CFG.rowsBehind) {
        this.scene.remove(row.group);
        this.rows.delete(index);
      }
    }
  }

  isBlocked(col: number, index: number) {
    return Math.abs(col) > CFG.maxCol || (this.rows.get(index)?.blocked.has(col) ?? true);
  }

  takeCarrot(col: number, index: number) {
    const row = this.rows.get(index);
    if (!row?.carrot || row.carrot.col !== col) return false;
    row.group.remove(row.carrot.mesh);
    row.carrot = null;
    return true;
  }

  update(dt: number) {
    this.time += dt;
    const loop = CFG.laneHalf * 2;
    for (const row of this.rows.values()) {
      for (const v of row.vehicles) {
        v.x += row.velocity * dt;
        if (v.x > CFG.laneHalf) v.x -= loop;
        else if (v.x < -CFG.laneHalf) v.x += loop;
        v.mesh.position.x = v.x;
      }
      if (row.carrot) {
        row.carrot.mesh.rotation.y = this.time * 2.2;
        row.carrot.mesh.position.y = 0.12 + Math.sin(this.time * 3 + row.index) * 0.1;
      }
    }
  }

  /** Машина, которая касается кролика в точке (x, z), и ряд, где она едет. */
  hitTest(x: number, z: number): { row: Row; vehicle: Vehicle } | null {
    const near = Math.round(-z / CFG.tile);
    for (let i = near - 1; i <= near + 1; i++) {
      const row = this.rows.get(i);
      if (!row) continue;
      const dz = Math.abs(z - rowZ(i));
      for (const vehicle of row.vehicles) {
        if (
          dz < vehicle.halfWidth + CFG.rabbitHalfZ &&
          Math.abs(x - vehicle.x) < vehicle.halfLength + CFG.rabbitHalfX
        )
          return { row, vehicle };
      }
    }
    return null;
  }

  private addRow(index: number) {
    let type: Row['type'] = 'grass';
    if (index > 2) {
      if (this.roadLeft === 0 && this.grassLeft === 0) {
        const lanes = Math.round(lerp(CFG.lanesEasy, CFG.lanesHard, difficulty(index)));
        this.roadLeft = randInt(1, lanes);
        this.grassLeft = randInt(1, 2);
      }
      if (this.roadLeft > 0) {
        type = 'road';
        this.roadLeft--;
      } else this.grassLeft--;
    }

    const group = new THREE.Group();
    group.position.z = rowZ(index);
    const row: Row = {
      index,
      type,
      group,
      blocked: new Set(),
      carrot: null,
      velocity: 0,
      vehicles: [],
    };

    if (type === 'road') this.fillRoad(row);
    else this.fillGrass(row);

    if (index > 1 && Math.random() < CFG.carrotChance) {
      const free: number[] = [];
      for (let c = -CFG.maxCol + 1; c < CFG.maxCol; c++) if (!row.blocked.has(c)) free.push(c);
      const col = pick(free);
      const carrot = createCarrot();
      carrot.position.x = col * CFG.tile;
      group.add(carrot);
      row.carrot = { col, mesh: carrot };
    }

    this.rows.set(index, row);
    this.scene.add(group);
  }

  private fillGrass(row: Row) {
    const { index, group } = row;
    group.add(createGround(index % 2 === 0 ? 'grassA' : 'grassB', false));

    // Проход плавно смещается, а все клетки между старой и новой колонкой остаются свободными.
    const from = this.pathCol;
    if (index > 0)
      this.pathCol = THREE.MathUtils.clamp(from + randInt(-2, 2), -CFG.maxCol + 1, CFG.maxCol - 1);
    const lo = Math.min(from, this.pathCol);
    const hi = Math.max(from, this.pathCol);

    for (let col = -15; col <= 15; col++) {
      const outside = Math.abs(col) > CFG.maxCol;
      let chance = outside ? 0.5 : 0.2;
      if (!outside && col >= lo && col <= hi) chance = 0;
      if (!outside && index >= 0 && index <= 2) chance = 0;
      if (index < 0) chance = outside || index < -3 ? 0.75 : 0;
      if (Math.random() >= chance) continue;
      const tree = createTree(pick([0, 1, 1, 2]));
      tree.position.x = col * CFG.tile;
      tree.rotation.y = rand(0, Math.PI * 2);
      tree.scale.setScalar(rand(0.85, 1.1));
      group.add(tree);
      if (!outside) row.blocked.add(col);
    }
  }

  private fillRoad(row: Row) {
    const { index, group } = row;
    const d = difficulty(index);
    // Разметка нужна только между двумя полосами одной дороги.
    group.add(createGround('road', this.roadLeft > 0));

    const speed = rand(CFG.speedMin, CFG.speedMax) + d * CFG.speedBonus;
    const dir = Math.random() < 0.5 ? -1 : 1;
    row.velocity = speed * dir;

    const kinds: VehicleKind[] =
      speed > 9
        ? ['car', 'sport', 'sport', 'taxi', 'van']
        : ['car', 'car', 'taxi', 'van', 'truck', 'bus'];
    const minGap = CFG.gapBase + speed * CFG.gapPerSpeed;
    const extra = lerp(CFG.gapExtraEasy, CFG.gapExtraHard, d);
    const loop = CFG.laneHalf * 2;
    const shift = rand(0, loop);

    let cursor = 0;
    for (;;) {
      const kind = pick(kinds);
      const spec = VEHICLES[kind];
      if (cursor + spec.length + minGap > loop) break;
      const mesh = createVehicle(kind, pick(spec.colors));
      if (dir < 0) mesh.rotation.y = Math.PI;
      mesh.position.y = -0.06;
      const x = ((cursor + spec.length / 2 + shift) % loop) - CFG.laneHalf;
      mesh.position.x = x;
      group.add(mesh);
      row.vehicles.push({
        mesh,
        x,
        halfLength: spec.length / 2,
        halfWidth: spec.width / 2,
      });
      cursor += spec.length + minGap + rand(0, extra);
    }
  }
}
