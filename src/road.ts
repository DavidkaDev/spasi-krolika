import { CFG, levelOf } from './config';
import { VEHICLES, type VehicleKind } from './models';

/**
 * Описание ряда без графики. В общем мире его присылает сервер, для вида в меню
 * строит RoadBuilder по тем же правилам, что и server/road.go.
 */
export interface RowSpec {
  index: number;
  road: boolean;
  dashes: boolean;
  /** Скорость со знаком: плюс едет вправо, минус влево. */
  velocity: number;
  /** x: место машины в момент 0. Дальше она едет по кругу. */
  vehicles: { kind: VehicleKind; paint: number; x: number }[];
  trees: { col: number; variant: number; turn: number; scale: number }[];
  /** Колонка морковки. */
  carrot: number | null;
  /** Ряд на снежном спуске. */
  slope?: boolean;
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));
const pick = <T>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const difficulty = (index: number) => Math.min(1, Math.max(0, index / CFG.hardestRow));

/** Где машина в момент time: она ездит по кругу от -laneHalf до +laneHalf. */
export function vehicleX(x0: number, velocity: number, time: number) {
  const loop = CFG.laneHalf * 2;
  const x = (x0 + velocity * time + CFG.laneHalf) % loop;
  return (x < 0 ? x + loop : x) - CFG.laneHalf;
}

export class RoadBuilder {
  next = -CFG.rowsBehind;
  private roadLeft = 0;
  private grassLeft = 0;
  /** Колонка, в которой гарантированно есть проход между деревьями. */
  private pathCol = 0;
  /** Строится большая дорога, машины на ней медленнее. */
  private wide = false;

  build(): RowSpec {
    const index = this.next++;
    let road = false;
    if (index > 2) {
      // Конец уровня: трава, широкая дорога, трава, а следующий ряд уже новый уровень.
      const level = levelOf(index);
      const end = level * CFG.levelRows - 1;
      const start = end - (level === 1 ? CFG.highwayLanes : Math.max(...CFG.laterLanes));
      if (index === start - 1 || index === end || index % CFG.levelRows === 0) {
        this.roadLeft = 0;
        this.grassLeft = 1;
      } else if (index >= start) {
        this.roadLeft = end - index;
        this.wide = true;
      } else if (this.roadLeft === 0 && this.grassLeft === 0) {
        this.roadLeft = Math.min(
          start - 1 - index,
          level > 1
            ? pick(CFG.laterLanes)
            : randInt(1, Math.round(lerp(CFG.lanesEasy, CFG.lanesHard, difficulty(index)))),
        );
        this.grassLeft = randInt(1, 2);
        this.wide = this.roadLeft >= CFG.wideLanes;
      }
      if (this.roadLeft > 0) {
        road = true;
        this.roadLeft--;
      } else this.grassLeft--;
    }
    const row: RowSpec = { index, road, dashes: false, velocity: 0, vehicles: [], trees: [], carrot: null };
    if (road) this.fillRoad(row);
    else this.fillGrass(row);

    if (index > 1 && Math.random() < CFG.carrotChance) {
      const free: number[] = [];
      for (let c = -CFG.maxCol + 1; c < CFG.maxCol; c++) if (!row.trees.some((t) => t.col === c)) free.push(c);
      row.carrot = pick(free);
    }
    return row;
  }

  private fillGrass(row: RowSpec) {
    const { index } = row;
    // Проход плавно смещается, а все клетки между старой и новой колонкой остаются свободными.
    const from = this.pathCol;
    if (index > 0)
      this.pathCol = Math.min(CFG.maxCol - 1, Math.max(-CFG.maxCol + 1, from + randInt(-2, 2)));
    const lo = Math.min(from, this.pathCol);
    const hi = Math.max(from, this.pathCol);

    for (let col = -15; col <= 15; col++) {
      const outside = Math.abs(col) > CFG.maxCol;
      let chance = outside ? 0.5 : CFG.treeChance;
      if (!outside && ((col >= lo && col <= hi) || (index >= 0 && index <= 2) || index % CFG.levelRows === 0)) chance = 0;
      if (index < 0) chance = outside || index < -3 ? 0.75 : 0;
      if (Math.random() >= chance) continue;
      row.trees.push({ col, variant: pick([0, 1, 1, 2]), turn: rand(0, Math.PI * 2), scale: rand(0.85, 1.1) });
    }
  }

  private fillRoad(row: RowSpec) {
    const d = difficulty(row.index);
    // Разметка нужна только между двумя полосами одной дороги.
    row.dashes = this.roadLeft > 0;
    const speed = rand(CFG.speedMin, CFG.speedMax) + d * CFG.speedBonus;
    row.velocity = (Math.random() < 0.5 ? -speed : speed) * (this.wide ? CFG.wideSpeed : 1);

    const kinds: VehicleKind[] =
      speed > 9
        ? ['car', 'sport', 'sport', 'taxi', 'van']
        : ['car', 'car', 'taxi', 'van', 'truck', 'bus'];
    const minGap = CFG.gapBase + speed * CFG.gapPerSpeed;
    const extra = lerp(CFG.gapExtraEasy, CFG.gapExtraHard, d);
    const loop = CFG.laneHalf * 2;
    const shift = rand(0, loop);
    for (let cursor = 0; ; ) {
      const kind = pick(kinds);
      const { length } = VEHICLES[kind];
      if (cursor + length + minGap > loop) return;
      row.vehicles.push({ kind, paint: randInt(0, 59), x: ((cursor + length / 2 + shift) % loop) - CFG.laneHalf });
      cursor += length + minGap + rand(0, extra);
    }
  }
}
