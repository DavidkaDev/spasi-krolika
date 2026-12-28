import shared from '../server/balance.json';

/**
 * Правила, которые должны совпадать у игры и сервера, лежат в server/balance.json:
 *
 * - tile: размер клетки; maxCol: кролик ходит по колонкам от -maxCol до +maxCol
 * - hopTime: длительность прыжка, с; rabbitHalfX/Z: половины «тела» для столкновений
 * - rowsBehind: рядов позади; maxRetreat: на сколько рядов можно отступить от результата
 * - hardestRow: ряд, на котором сложность достигает максимума
 * - speedMin/Max: скорость машин; speedBonus: прибавка на максимальной сложности
 * - lanesEasy/Hard: полос подряд в начале и на максимальной сложности
 * - просвет между машинами = gapBase + скорость * gapPerSpeed + случайная добавка до gapExtra
 * - laneHalf: машины ездят по кругу от -laneHalf до +laneHalf
 * - reviveSeconds: время на выбор; maxRevives: возрождений за одну игру
 */
export const CFG = {
  ...shared,
  hopHeight: 0.9,
  /** Сколько рядов рисовать впереди. */
  rowsAhead: 19,
};
