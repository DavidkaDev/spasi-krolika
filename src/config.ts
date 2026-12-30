import shared from '../server/balance.json';

/**
 * Правила, которые должны совпадать у игры и сервера, лежат в server/balance.json:
 *
 * - tile: размер клетки; maxCol: кролик ходит по колонкам от -maxCol до +maxCol
 * - hopTime: длительность прыжка, с; rabbitHalfX/Z: половины «тела» для столкновений
 * - rowsBehind: рядов позади кролика
 * - hardestRow: ряд, на котором сложность достигает максимума
 * - levelRows: рядов в одном уровне; первый заканчивается большой дорогой, highwayLanes полос
 * - laterLanes: сколько полос бывает у дорог со второго уровня; самой широкой уровень заканчивается
 * - wideLanes: с какого числа полос дорога большая; wideSpeed: скорость машин на ней по сравнению с обычной
 * - slopeRows: рядов в снежном спуске между уровнями
 * - speedMin/Max: скорость машин; speedBonus: прибавка на максимальной сложности
 * - lanesEasy/Hard: полос подряд на первом уровне: в начале и на максимальной сложности
 * - просвет между машинами = gapBase + скорость * gapPerSpeed + случайная добавка до gapExtra
 * - laneHalf: машины ездят по кругу от -laneHalf до +laneHalf
 * - treeChance: как часто деревья стоят на поле, где ходит кролик
 * - reviveSeconds: время на выбор; maxRevives: возрождений за забег
 */
export const CFG = {
  ...shared,
  hopHeight: 0.9,
  /** Сколько рядов рисовать впереди. */
  rowsAhead: 24,
};

/** Уровень, которому принадлежит ряд: первый начинается у старта. */
export const levelOf = (row: number) => Math.floor(Math.max(0, row) / CFG.levelRows) + 1;
