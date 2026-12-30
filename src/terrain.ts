import { CFG } from './config';

/** Зимой уровни заканчиваются снежным спуском. Есть ли он, говорит сервер. */
export const terrain = { slopes: false };

/** На сколько новый уровень ниже прежнего. */
const DROP = 5.5;
export const SLOPE_ANGLE = Math.atan(DROP / (CFG.slopeRows * CFG.tile));

/** Высота земли в ряду; ряд может быть дробным. */
export function groundY(row: number) {
  if (!terrain.slopes || row <= 0) return 0;
  const level = Math.floor(row / CFG.levelRows);
  const from = CFG.levelRows - CFG.slopeRows - 0.5;
  const part = Math.min(1, Math.max(0, (row - level * CFG.levelRows - from) / CFG.slopeRows));
  return -DROP * (level + part);
}
export const groundAt = (z: number) => groundY(-z / CFG.tile);

/** Вершина спуска: отсюда кролик сам сбегает на новый уровень. */
export const isSlopeTop = (row: number) =>
  terrain.slopes && row > 0 && row % CFG.levelRows === CFG.levelRows - CFG.slopeRows - 1;
