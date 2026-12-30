import * as THREE from 'three';
import { CFG, levelOf } from './config';
import { VEHICLES, createCarrot, createFinish, createGround, createSlope, createTree, createVehicle } from './models';
import { SLOPE_ANGLE, groundY } from './terrain';
import { RoadBuilder, vehicleX, type RowSpec } from './road';

export interface Vehicle {
  mesh: THREE.Mesh;
  x0: number;
  x: number;
  halfLength: number;
  halfWidth: number;
}

export interface Row {
  index: number;
  road: boolean;
  group: THREE.Group;
  blocked: Set<number>;
  carrot: { col: number; mesh: THREE.Mesh } | null;
  velocity: number;
  vehicles: Vehicle[];
}

export const rowZ = (index: number) => -index * CFG.tile;

export class World {
  readonly rows = new Map<number, Row>();
  private specs = new Map<number, RowSpec>();
  /** null: ряды присылает сервер. */
  private builder: RoadBuilder | null = null;
  /** Ряды, где морковки сейчас нет. */
  private eaten = new Set<number>();
  private center = 0;
  private time = 0;

  constructor(private scene: THREE.Scene) {}

  /** Начинает новую дорогу: общую с сервера или, если рядов нет, свою для вида в меню. */
  reset(online?: { rows: RowSpec[]; center: number }) {
    for (const row of this.rows.values()) this.scene.remove(row.group);
    this.rows.clear();
    this.specs.clear();
    this.eaten.clear();
    this.builder = online ? null : new RoadBuilder();
    if (online) this.add(online.rows);
    this.ensure(online?.center ?? 0);
  }

  add(rows: RowSpec[]) {
    for (const row of rows) this.specs.set(row.index, row);
    this.ensure(this.center);
  }

  /** Рисует ряды вокруг ряда center и убирает далёкие. Описания остаются: назад можно вернуться. */
  ensure(center: number) {
    this.center = center;
    const last = center + CFG.rowsAhead;
    while (this.builder && this.builder.next <= last) {
      const spec = this.builder.build();
      this.specs.set(spec.index, spec);
    }
    for (const [index, row] of this.rows) {
      if (index >= center - CFG.rowsBehind && index <= last) continue;
      this.scene.remove(row.group);
      this.rows.delete(index);
    }
    for (let index = center - CFG.rowsBehind; index <= last; index++) {
      const spec = this.specs.get(index);
      if (spec && !this.rows.has(index)) this.draw(spec);
    }
  }

  /** Дорога держится вокруг кролика, куда бы он ни шёл. */
  follow(row: number) {
    if (row !== this.center) this.ensure(row);
  }

  isBlocked(col: number, index: number) {
    return Math.abs(col) > CFG.maxCol || (this.rows.get(index)?.blocked.has(col) ?? true);
  }

  takeCarrot(col: number, index: number) {
    if (this.rows.get(index)?.carrot?.col !== col) return false;
    this.hideCarrot(index);
    return true;
  }

  hideCarrot(index: number) {
    this.eaten.add(index);
    const row = this.rows.get(index);
    if (!row?.carrot) return;
    row.group.remove(row.carrot.mesh);
    row.carrot = null;
  }

  growCarrot(index: number) {
    this.eaten.delete(index);
    const col = this.specs.get(index)?.carrot ?? null;
    const row = this.rows.get(index);
    if (row && !row.carrot && col !== null) this.plant(row, col);
  }

  /** Машины стоят там, где должны быть в момент time. */
  update(time: number) {
    this.time = time;
    for (const row of this.rows.values()) {
      for (const v of row.vehicles) v.mesh.position.x = v.x = vehicleX(v.x0, row.velocity, time);
      if (row.carrot) {
        row.carrot.mesh.rotation.y = time * 2.2;
        row.carrot.mesh.position.y = 0.12 + Math.sin(time * 3 + row.index) * 0.1;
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

  private draw(spec: RowSpec) {
    const { index, road, velocity } = spec;
    const group = new THREE.Group();
    group.position.set(0, groundY(index), rowZ(index));
    if (spec.slope) {
      // Ряд наклонён вперёд и чуть длиннее, чтобы на спуске не было щелей.
      group.rotation.x = -SLOPE_ANGLE;
      group.scale.z = 1 / Math.cos(SLOPE_ANGLE);
    }
    const level = levelOf(index);
    if (spec.slope) group.add(createSlope(index));
    else group.add(createGround(road ? 'road' : index % 2 === 0 ? 'grassA' : 'grassB', spec.dashes, level));
    if (index > 0 && index % CFG.levelRows === 0) group.add(createFinish());
    const row: Row = { index, road, group, velocity, blocked: new Set(), carrot: null, vehicles: [] };

    if (spec.slope) for (let c = -CFG.maxCol; c <= CFG.maxCol; c++) row.blocked.add(c);
    for (const { col, variant, turn, scale } of spec.trees) {
      // Спуски бывают только зимой, а первый уровень зимой снежный.
      const tree = createTree(variant, spec.slope ? 1 : level);
      tree.position.x = col * CFG.tile;
      tree.rotation.y = turn;
      tree.scale.setScalar(scale);
      group.add(tree);
      if (Math.abs(col) <= CFG.maxCol) row.blocked.add(col);
    }

    for (const { kind, paint, x: x0 } of spec.vehicles) {
      const { length, width, colors } = VEHICLES[kind];
      const mesh = createVehicle(kind, colors[paint % colors.length]);
      if (velocity < 0) mesh.rotation.y = Math.PI;
      const x = vehicleX(x0, velocity, this.time);
      mesh.position.set(x, -0.06, 0);
      group.add(mesh);
      row.vehicles.push({ mesh, x0, x, halfLength: length / 2, halfWidth: width / 2 });
    }

    if (spec.carrot !== null && !this.eaten.has(index)) this.plant(row, spec.carrot);
    this.rows.set(index, row);
    this.scene.add(group);
  }

  private plant(row: Row, col: number) {
    const mesh = createCarrot();
    mesh.position.x = col * CFG.tile;
    row.group.add(mesh);
    row.carrot = { col, mesh };
  }
}
