import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import balance from '../server/balance.json';
import { CFG } from './config';

/**
 * Каждая модель собирается из примитивов и склеивается в одну геометрию с цветами
 * в вершинах. Поэтому машина или дерево стоит одного draw call.
 */
export const paintMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });

type Vec3 = [number, number, number];

function paint(source: THREE.BufferGeometry, color: number, pos: Vec3, scale: Vec3 = [1, 1, 1]) {
  const geo = source.index ? source.toNonIndexed() : source;
  geo.deleteAttribute('uv');
  geo.clearGroups();
  geo.scale(...scale);
  geo.translate(...pos);
  const c = new THREE.Color(color);
  const count = geo.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) c.toArray(colors, i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

const box = (size: Vec3, color: number, pos: Vec3) =>
  paint(new THREE.BoxGeometry(...size), color, pos);

const soft = (size: Vec3, color: number, pos: Vec3, radius = 0.12) =>
  paint(new RoundedBoxGeometry(size[0], size[1], size[2], 2, radius), color, pos);

const ball = (radius: Vec3, color: number, pos: Vec3) =>
  paint(new THREE.SphereGeometry(1, 12, 8), color, pos, radius);

function merge(parts: THREE.BufferGeometry[]) {
  const geo = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  geo.computeBoundingSphere();
  return geo;
}

function mesh(geo: THREE.BufferGeometry, cast = true, receive = true) {
  const m = new THREE.Mesh(geo, paintMaterial);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

// ---------- Машины ----------

const GLASS = 0x24384a;
const TYRE = 0x1d1f24;
const HUB = 0xc9ced6;
const LAMP = 0xfff3c4;
const TAIL = 0xe0342b;

function wheels(xs: number[], width: number, r = 0.3) {
  const parts: THREE.BufferGeometry[] = [];
  for (const x of xs) {
    for (const side of [-1, 1]) {
      const z = side * (width / 2 - 0.08);
      parts.push(
        paint(new THREE.CylinderGeometry(r, r, 0.22, 14).rotateX(Math.PI / 2), TYRE, [x, r, z]),
        paint(new THREE.CylinderGeometry(r * 0.5, r * 0.5, 0.25, 10).rotateX(Math.PI / 2), HUB, [x, r, z]),
      );
    }
  }
  return parts;
}

function lamps(front: number, back: number, y: number, z: number) {
  return [-z, z].flatMap((side) => [
    box([0.06, 0.16, 0.26], LAMP, [front, y, side]),
    box([0.06, 0.16, 0.26], TAIL, [back, y, side]),
  ]);
}

/** Модели смотрят в сторону +X. */
const builders = {
  car: (c: number) => [
    soft([2.7, 0.55, 1.3], c, [0, 0.55, 0]),
    soft([1.45, 0.55, 1.12], GLASS, [-0.15, 1.02, 0]),
    soft([1.15, 0.12, 1.1], c, [-0.15, 1.29, 0], 0.05),
    ...lamps(1.34, -1.34, 0.6, 0.42),
    ...wheels([0.85, -0.85], 1.3),
  ],
  taxi: () => [
    soft([2.8, 0.55, 1.3], 0xffc21a, [0, 0.55, 0]),
    soft([1.5, 0.55, 1.12], GLASS, [-0.1, 1.02, 0]),
    soft([1.2, 0.12, 1.1], 0xffc21a, [-0.1, 1.29, 0], 0.05),
    box([0.3, 0.2, 0.6], 0xffffff, [-0.1, 1.44, 0]),
    ...[-0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9].flatMap((x, i) =>
      [-0.655, 0.655].map((z) => box([0.3, 0.12, 0.02], i % 2 ? 0xffffff : 0x1d1f24, [x, 0.62, z])),
    ),
    ...lamps(1.39, -1.39, 0.6, 0.42),
    ...wheels([0.88, -0.88], 1.3),
  ],
  sport: (c: number) => [
    soft([2.9, 0.42, 1.34], c, [0, 0.46, 0]),
    soft([1.2, 0.4, 1.08], GLASS, [-0.25, 0.8, 0]),
    box([2.6, 0.03, 0.26], 0xffffff, [0.1, 0.675, 0]),
    box([0.3, 0.06, 1.3], TYRE, [-1.3, 0.92, 0]),
    box([0.08, 0.28, 0.08], TYRE, [-1.3, 0.78, 0.45]),
    box([0.08, 0.28, 0.08], TYRE, [-1.3, 0.78, -0.45]),
    ...lamps(1.44, -1.44, 0.5, 0.45),
    ...wheels([0.95, -0.95], 1.34),
  ],
  van: (c: number) => [
    soft([3.3, 1.35, 1.36], c, [0, 1, 0], 0.18),
    soft([0.5, 0.5, 1.2], GLASS, [1.44, 1.25, 0]),
    box([0.7, 0.42, 1.38], GLASS, [0.75, 1.28, 0]),
    box([3.1, 0.14, 1.38], 0xffffff, [-0.05, 0.75, 0]),
    ...lamps(1.64, -1.64, 0.62, 0.45),
    ...wheels([1.05, -1.05], 1.36),
  ],
  truck: (c: number) => [
    box([5.4, 0.22, 1.1], 0x3a3f49, [0, 0.55, 0]),
    soft([1.35, 1.55, 1.36], c, [2.05, 1.35, 0], 0.16),
    box([0.1, 0.55, 1.16], GLASS, [2.7, 1.65, 0]),
    box([0.6, 0.45, 1.38], GLASS, [2.2, 1.65, 0]),
    soft([3.95, 1.95, 1.4], 0xf2efe6, [-0.75, 1.65, 0], 0.06),
    box([3.97, 0.28, 1.42], c, [-0.75, 1.2, 0]),
    ...lamps(2.74, -2.74, 0.78, 0.45),
    ...wheels([2.05, -1.1, -1.95], 1.36, 0.36),
  ],
  bus: (c: number) => [
    soft([6, 1.8, 1.42], c, [0, 1.35, 0], 0.18),
    box([5.2, 0.58, 1.44], GLASS, [-0.1, 1.65, 0]),
    ...[-2, -1.05, -0.1, 0.85, 1.8].map((x) => box([0.12, 0.6, 1.46], c, [x, 1.65, 0])),
    box([0.1, 0.85, 1.2], GLASS, [2.97, 1.6, 0]),
    box([1.6, 0.16, 0.9], 0xffffff, [-0.6, 2.3, 0]),
    ...lamps(3, -3, 0.75, 0.48),
    ...wheels([1.9, -1.9], 1.42, 0.36),
  ],
};

export type VehicleKind = keyof typeof builders;

/** Размеры машин общие с сервером, цвета нужны только здесь. */
export const VEHICLES: Record<VehicleKind, { length: number; width: number; colors: number[] }> = {
  car: { ...balance.vehicles.car, colors: [0xe4483b, 0x2f7de1, 0xf4f1ea, 0x35a887, 0xef8a2c] },
  taxi: { ...balance.vehicles.taxi, colors: [0xffc21a] },
  sport: { ...balance.vehicles.sport, colors: [0xd81f45, 0x6a3de8, 0x14b8a6] },
  van: { ...balance.vehicles.van, colors: [0x4e9fd1, 0xe8734a, 0x7a9a3b] },
  truck: { ...balance.vehicles.truck, colors: [0x2563b8, 0xc93a2e, 0x2f8f5b] },
  bus: { ...balance.vehicles.bus, colors: [0xe03e36, 0x2f74c0, 0xf0a21c] },
};

const cache = new Map<string, THREE.BufferGeometry>();
function cached(key: string, build: () => THREE.BufferGeometry[]) {
  let geo = cache.get(key);
  if (!geo) cache.set(key, (geo = merge(build())));
  return geo;
}

export function createVehicle(kind: VehicleKind, color: number) {
  return mesh(cached(`${kind}-${color}`, () => builders[kind](color)));
}

// ---------- Природа и дорога ----------

interface Theme {
  sky: number;
  /** Две полосы поля, его края и пучки травы. */
  field: [number, number];
  edge: number;
  tuft: number;
  /** Ёлка снизу вверх, крона дерева, куст, ягоды. */
  fir: [number, number, number];
  crown: [number, number];
  bush: [number, number];
  berry: number;
  cactus?: boolean;
  /** Идёт снег. */
  snow?: boolean;
}

/** Виды уровней: лето, осень, зима, пустыня, страна сладостей. Дальше по кругу. */
const THEMES: Theme[] = [
  {
    sky: 0xbfe6f5, field: [0x8fcf5a, 0x86c653], edge: 0x6aa945, tuft: 0x5fa03c,
    fir: [0x2f7d4f, 0x38905b, 0x45a56a], crown: [0x5fae3e, 0x74c24d], bush: [0x4d9b45, 0x62b152], berry: 0xe8434f,
  },
  {
    sky: 0xf7d9b0, field: [0xdcb350, 0xd2a746], edge: 0xb58a37, tuft: 0xa9772c,
    fir: [0x4d7a45, 0x5c8a4c, 0x6d9a55], crown: [0xd9601f, 0xf08a2c], bush: [0xb8431f, 0xd05a28], berry: 0xffd23f,
  },
  {
    sky: 0xd5e4f3, field: [0xdde9f4, 0xd0dfed], edge: 0xb5c9dc, tuft: 0x9db7ce,
    fir: [0x3c7a6b, 0x9fc4c4, 0xf4f9fd], crown: [0xc9dcea, 0xf4f9fd], bush: [0xb9cfe0, 0xeaf3fa], berry: 0xd42f33, snow: true,
  },
  {
    sky: 0xfbe3b4, field: [0xf0d08a, 0xe8c67c], edge: 0xd2aa5e, tuft: 0xb98f45,
    fir: [0x3f8f55, 0x4aa163, 0x58b371], crown: [0x4a9a58, 0x5bae68], bush: [0xb07f4f, 0xc49563], berry: 0xf06292, cactus: true,
  },
  {
    sky: 0xf9d3ea, field: [0xf6b6d6, 0xf0a9cc], edge: 0xd986b2, tuft: 0xffffff,
    fir: [0x8e6bd8, 0xa583e6, 0xbd9ff2], crown: [0x55c4d8, 0x86dcea], bush: [0xffd45c, 0xffe28f], berry: 0xe5383b,
  },
];
const SUMMER = 0;
const WINTER = 2;
/** Декабрь, январь и февраль: игра начинается со снежной зимы, а лето стоит на её месте. */
const isWinter = [11, 0, 1].includes(new Date().getMonth());

function themeNumber(level: number) {
  const number = (level - 1) % THEMES.length;
  if (isWinter && number === SUMMER) return WINTER;
  if (isWinter && number === WINTER) return SUMMER;
  return number;
}

/** Цвет неба и земли до горизонта на этом уровне и идёт ли снег. */
export function skyOf(level: number) {
  const { sky, edge, snow = false } = THEMES[themeNumber(level)];
  return { sky, edge, snow };
}

export function createTree(variant: number, level = 1) {
  const number = themeNumber(level);
  const { fir, crown, bush, berry, cactus } = THEMES[number];
  return mesh(
    cached(`tree-${variant}-${number}`, () => {
      if (cactus && variant < 2) {
        const arm = (side: number, y: number) => [
          paint(new THREE.CapsuleGeometry(0.16, 0.35, 4, 8).rotateZ(Math.PI / 2), crown[0], [side * 0.42, y, 0]),
          paint(new THREE.CapsuleGeometry(0.16, 0.5, 4, 8), crown[1], [side * 0.66, y + 0.3, 0]),
        ];
        return [
          paint(new THREE.CapsuleGeometry(0.3, variant ? 1.2 : 1.8, 6, 10), crown[0], [0, variant ? 0.85 : 1.15, 0]),
          ...arm(1, 0.85),
          ...(variant ? [] : arm(-1, 1.2)),
          ball([0.13, 0.1, 0.13], berry, [0, variant ? 1.78 : 2.38, 0]),
        ];
      }
      const trunk = paint(new THREE.CylinderGeometry(0.14, 0.2, 0.8, 8), 0x7a5236, [0, 0.4, 0]);
      if (variant === 0)
        return [
          trunk,
          paint(new THREE.ConeGeometry(0.85, 1.3, 9), fir[0], [0, 1.25, 0]),
          paint(new THREE.ConeGeometry(0.65, 1.1, 9), fir[1], [0, 1.95, 0]),
          paint(new THREE.ConeGeometry(0.42, 0.9, 9), fir[2], [0, 2.6, 0]),
        ];
      if (variant === 1)
        return [
          trunk,
          ball([0.85, 0.8, 0.85], crown[0], [0, 1.45, 0]),
          ball([0.55, 0.5, 0.55], crown[1], [0.25, 2.05, 0.1]),
        ];
      return [
        ball([0.75, 0.55, 0.7], bush[0], [0, 0.45, 0]),
        ball([0.45, 0.4, 0.45], bush[1], [0.4, 0.4, 0.3]),
        ball([0.09, 0.09, 0.09], berry, [0.1, 0.9, 0.45]),
        ball([0.09, 0.09, 0.09], berry, [-0.4, 0.7, 0.45]),
        ball([0.09, 0.09, 0.09], berry, [0.5, 0.65, 0.65]),
      ];
    }),
  );
}
export function createCarrot() {
  return mesh(
    cached('carrot', () => [
      paint(new THREE.ConeGeometry(0.24, 0.9, 10).rotateX(Math.PI), 0xff7a1a, [0, 0.55, 0]),
      ball([0.24, 0.12, 0.24], 0xff7a1a, [0, 1, 0]),
      ...[-0.12, 0, 0.12].map((x) =>
        paint(new THREE.ConeGeometry(0.07, 0.45, 6).rotateZ(-x * 3), 0x3fae49, [x, 1.28, 0]),
      ),
    ]),
  );
}

const WIDTH = 130;
const FIELD = (CFG.maxCol * 2 + 1) * CFG.tile;

/** Полоса земли: игровая зона светлее, недоступные края темнее. */
export function createGround(kind: 'grassA' | 'grassB' | 'road', dashes: boolean, level = 1) {
  const t = CFG.tile;
  const number = themeNumber(level);
  const { field, edge, tuft } = THEMES[number];
  return mesh(
    // Асфальт на всех уровнях одинаковый.
    cached(kind === 'road' ? `road-${dashes}` : `${kind}-${number}`, () => {
      if (kind !== 'road') {
        const parts = [
          box([WIDTH, 0.5, t], edge, [0, -0.25, 0]),
          box([FIELD, 0.06, t], field[kind === 'grassA' ? 0 : 1], [0, 0, 0]),
        ];
        // Пучки травы, чтобы поле не выглядело пустым.
        for (let i = 0; i < 6; i++) {
          const x = -FIELD / 2 + 1.6 + i * 4.3;
          parts.push(paint(new THREE.ConeGeometry(0.06, 0.22, 4), tuft, [x, 0.12, i % 2 ? 0.7 : -0.7]));
        }
        return parts;
      }
      const parts = [
        box([WIDTH, 0.5, t], 0x3c414c, [0, -0.33, 0]),
        box([FIELD, 0.04, t], 0x4b515e, [0, -0.07, 0]),
      ];
      if (dashes) {
        for (let x = -WIDTH / 2; x < WIDTH / 2; x += 3)
          parts.push(box([1.4, 0.03, 0.1], 0xe9e6da, [x, -0.045, -t / 2]));
      }
      return parts;
    }),
    false,
  );
}

/** Ряд снежной горки: на любом уровне она белая, со стрелкой вниз и флажками по краям. */
export function createSlope(index: number) {
  const t = CFG.tile;
  const odd = index % 2;
  return mesh(
    cached(`slope-${odd}`, () => {
      const parts = [
        box([WIDTH, 0.5, t], 0xc9dbe8, [0, -0.25, 0]),
        box([FIELD, 0.06, t], odd ? 0xffffff : 0xe6f1fa, [0, 0, 0]),
      ];
      for (const x of [-8, 0, 8])
        for (const side of [-1, 1])
          parts.push(paint(new THREE.BoxGeometry(1.5, 0.03, 0.34).rotateY(side * 0.6), 0x5aa9e6, [x + side * 0.58, 0.045, 0]));
      for (const side of [-1, 1]) {
        const x = side * (FIELD / 2 + 0.3);
        parts.push(ball([0.7, 0.45, 1.15], 0xffffff, [x + side * 0.6, 0.05, 0]));
        parts.push(paint(new THREE.CylinderGeometry(0.06, 0.06, 1.5, 6), 0xfffaf0, [x, 0.75, 0]));
        parts.push(box([0.6, 0.4, 0.05], odd ? 0xd42f33 : 0x2f7de1, [x + side * 0.33, 1.3, 0]));
      }
      return parts;
    }),
  );
}

/** Черта в клетку и флаги: здесь начинается новый уровень. Кролика они не заслоняют. */
export function createFinish() {
  return mesh(
    cached('finish', () => {
      const parts = [box([FIELD, 0.03, 1.4], 0xffffff, [0, 0.03, 0])];
      const size = 0.7;
      for (let i = 0; i * size < FIELD - 0.1; i++)
        parts.push(box([size, 0.03, size], 0x22303a, [(i + 0.5) * size - FIELD / 2, 0.036, i % 2 ? 0.35 : -0.35]));
      for (const side of [-1, 1]) {
        const x = side * (FIELD / 2 + 0.5);
        parts.push(paint(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 8), 0xfffaf0, [x, 1.7, 0]));
        parts.push(box([1.3, 0.8, 0.06], 0xd42f33, [x + side * 0.7, 2.9, 0]));
      }
      return parts;
    }),
  );
}
// ---------- Костюмы ----------

const GOLD = 0xffc93c;

/** Воротник вокруг шеи: у каждого костюма свой цвет. */
const collar = (color: number, thick = 0.085) =>
  paint(new THREE.TorusGeometry(0.27, thick, 8, 18).rotateX(Math.PI / 2 - 0.35), color, [0, 0.73, -0.13]);

/** Плащ лежит на спине и спускается к хвосту. */
const cape = (color: number, width: number, length: number) =>
  paint(new RoundedBoxGeometry(width, 0.07, length, 2, 0.03).rotateX(0.5), color, [0, 0.82, 0.42]);

/** Купол шапки между ушами. */
const dome = (color: number, size: Vec3, pos: Vec3) =>
  paint(new THREE.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), color, pos, size);

/** Детали поверх кролика. Ключи совпадают с server/costumes.json. */
const COSTUMES: Record<string, () => THREE.BufferGeometry[]> = {
  // Красный шарф: кролика хорошо видно среди машин.
  classic: () => [collar(0xe5383b), soft([0.16, 0.34, 0.08], 0xe5383b, [0.27, 0.6, 0.12], 0.03)],

  cap: () => [
    collar(0x2f7de1, 0.06),
    dome(0x2f7de1, [0.34, 0.24, 0.34], [0, 1.13, -0.3]),
    soft([0.44, 0.05, 0.34], 0x1f5fb5, [0, 1.15, -0.68], 0.02),
    ball([0.05, 0.04, 0.05], 0xffffff, [0, 1.38, -0.3]),
  ],

  builder: () => [
    ball([0.43, 0.41, 0.42], 0xff7a1a, [0, 0.52, 0.12]),
    paint(new THREE.TorusGeometry(0.42, 0.035, 6, 24), 0xf4f1b0, [0, 0.52, 0.12]),
    dome(0xffd21f, [0.37, 0.3, 0.38], [0, 1.12, -0.28]),
    paint(new THREE.CylinderGeometry(0.44, 0.44, 0.05, 20), 0xffd21f, [0, 1.13, -0.3]),
    soft([0.09, 0.08, 0.66], 0xe8b400, [0, 1.38, -0.28], 0.03),
  ],

  hero: () => [
    cape(0xe02f3a, 0.66, 0.92),
    collar(GOLD, 0.06),
    // Маска: полоса вокруг глаз.
    paint(new THREE.CylinderGeometry(0.365, 0.365, 0.15, 20, 1, false), 0x2a50c8, [0, 1.02, -0.26]),
    ball([0.075, 0.075, 0.03], 0xffffff, [-0.15, 1.02, -0.6]),
    ball([0.075, 0.075, 0.03], 0xffffff, [0.15, 1.02, -0.6]),
    ball([0.035, 0.05, 0.02], 0x2a2430, [-0.15, 1.02, -0.63]),
    ball([0.035, 0.05, 0.02], 0x2a2430, [0.15, 1.02, -0.63]),
  ],

  astronaut: () => [
    ball([0.44, 0.44, 0.45], 0xdfe6ee, [0, 0.52, 0.12]),
    collar(0x8794a3, 0.1),
    soft([0.5, 0.5, 0.26], 0xf7f9fb, [0, 0.78, 0.46], 0.08),
    soft([0.13, 0.42, 0.13], 0xff7a1a, [-0.17, 0.8, 0.62], 0.05),
    soft([0.13, 0.42, 0.13], 0xff7a1a, [0.17, 0.8, 0.62], 0.05),
    box([0.03, 0.4, 0.03], 0x8794a3, [0.2, 1.15, 0.42]),
    ball([0.06, 0.06, 0.06], 0xe5383b, [0.2, 1.38, 0.42]),
  ],

  chef: () => [
    ball([0.43, 0.41, 0.42], 0xffffff, [0, 0.52, 0.12]),
    collar(0xe5383b, 0.07),
    paint(new THREE.CylinderGeometry(0.24, 0.22, 0.24, 18), 0xffffff, [0, 1.36, -0.3]),
    ...[[-0.14, 0.05], [0.14, 0.05], [0, -0.14], [0, 0.1]].map(([x, z]) => ball([0.19, 0.17, 0.19], 0xffffff, [x, 1.56, -0.3 + z])),
  ],

  cowboy: () => [
    collar(0xd42f33, 0.08),
    paint(new THREE.CylinderGeometry(0.52, 0.52, 0.05, 24), 0x8a5a2b, [0, 1.2, -0.3], [1, 1, 0.85]),
    paint(new THREE.CylinderGeometry(0.2, 0.28, 0.3, 18), 0x9c6833, [0, 1.36, -0.3]),
    paint(new THREE.CylinderGeometry(0.285, 0.29, 0.07, 18), 0x3b2414, [0, 1.25, -0.3]),
  ],

  bee: () => [
    ball([0.43, 0.43, 0.52], 0xffcf2e, [0, 0.51, 0.13]),
    ...[-0.12, 0.12, 0.34].map((z) => paint(new THREE.TorusGeometry(z === 0.12 ? 0.42 : 0.375, 0.05, 6, 24), 0x2a2430, [0, 0.51, z])),
    ball([0.3, 0.04, 0.2], 0xe4f6ff, [-0.38, 0.98, 0.2]),
    ball([0.3, 0.04, 0.2], 0xe4f6ff, [0.38, 0.98, 0.2]),
    ...[-0.07, 0.07].flatMap((x) => [
      box([0.03, 0.26, 0.03], 0x2a2430, [x, 1.36, -0.42]),
      ball([0.06, 0.06, 0.06], 0xffcf2e, [x, 1.5, -0.42]),
    ]),
  ],

  santa: () => [
    ball([0.44, 0.43, 0.46], 0xd42f33, [0, 0.52, 0.13]),
    paint(new THREE.TorusGeometry(0.42, 0.06, 6, 24), 0x2a2430, [0, 0.52, 0.12]),
    collar(0xffffff, 0.11),
    paint(new THREE.CylinderGeometry(0.29, 0.29, 0.12, 18), 0xffffff, [0, 1.25, -0.3]),
    paint(new THREE.ConeGeometry(0.26, 0.55, 18).rotateX(0.35), 0xd42f33, [0, 1.52, -0.21]),
    ball([0.1, 0.1, 0.1], 0xffffff, [0, 1.79, -0.1]),
    ball([0.23, 0.2, 0.12], 0xffffff, [0, 0.74, -0.52]),
  ],

  pirate: () => [
    collar(0x2a2430, 0.08),
    dome(0x23232b, [0.35, 0.26, 0.35], [0, 1.13, -0.3]),
    soft([0.95, 0.2, 0.1], 0x23232b, [0, 1.24, -0.55], 0.04),
    ball([0.09, 0.08, 0.03], 0xffffff, [0, 1.26, -0.61]),
    // Повязка на глазу.
    ball([0.1, 0.11, 0.05], 0x23232b, [0.19, 1.02, -0.54]),
    paint(new THREE.TorusGeometry(0.36, 0.02, 6, 24).rotateX(Math.PI / 2).rotateZ(0.12), 0x23232b, [0, 1.03, -0.27]),
    soft([0.07, 0.07, 0.62], 0xcfd6dc, [0.42, 0.45, 0.1], 0.02),
    soft([0.2, 0.05, 0.06], GOLD, [0.42, 0.45, 0.32], 0.02),
  ],

  ninja: () => [
    ball([0.43, 0.42, 0.5], 0x2b2f3a, [0, 0.51, 0.13]),
    paint(new THREE.TorusGeometry(0.41, 0.045, 6, 24), 0xd42f33, [0, 0.51, 0.1]),
    ball([0.38, 0.2, 0.36], 0x2b2f3a, [0, 0.8, -0.26]),
    paint(new THREE.CylinderGeometry(0.345, 0.355, 0.1, 20), 0xd42f33, [0, 1.14, -0.26]),
    soft([0.08, 0.05, 0.4], 0xd42f33, [-0.08, 1.12, 0.2], 0.02),
    soft([0.08, 0.05, 0.32], 0xd42f33, [0.08, 1.06, 0.18], 0.02),
    paint(new RoundedBoxGeometry(0.07, 0.07, 0.95, 2, 0.02).rotateX(0.35).rotateY(0.6), 0x14161c, [0, 0.98, 0.3]),
  ],

  dino: () => [
    ball([0.44, 0.44, 0.53], 0x4fb85a, [0, 0.51, 0.14]),
    dome(0x4fb85a, [0.38, 0.32, 0.38], [0, 1.08, -0.22]),
    paint(new THREE.ConeGeometry(0.2, 0.7, 12).rotateX(Math.PI / 2), 0x4fb85a, [0, 0.42, 0.9]),
    ...([[1.42, -0.24, 0.13], [1.25, 0.06, 0.13], [1, 0.22, 0.15], [0.94, 0.48, 0.15], [0.66, 0.76, 0.11]] as Vec3[]).map(([y, z, r]) =>
      paint(new THREE.ConeGeometry(r, r * 2, 4), 0xffb52e, [0, y, z], [0.45, 1, 1]),
    ),
  ],

  wizard: () => [
    cape(0x3a3fa8, 0.74, 0.95),
    collar(GOLD, 0.06),
    paint(new THREE.CylinderGeometry(0.46, 0.46, 0.05, 24), 0x3a3fa8, [0, 1.2, -0.3]),
    paint(new THREE.ConeGeometry(0.29, 0.85, 18), 0x4b51c9, [0, 1.63, -0.3]),
    paint(new THREE.CylinderGeometry(0.285, 0.295, 0.08, 18), GOLD, [0, 1.26, -0.3]),
    ball([0.05, 0.05, 0.03], GOLD, [0.08, 1.5, -0.5]),
    ball([0.05, 0.05, 0.03], GOLD, [-0.06, 1.66, -0.12]),
    ball([0.05, 0.05, 0.03], GOLD, [0.1, 1.5, -0.1]),
    box([0.05, 0.9, 0.05], 0x7a5236, [0.5, 0.6, -0.1]),
    ball([0.1, 0.1, 0.1], 0x6fe3ff, [0.5, 1.1, -0.1]),
  ],

  robot: () => [
    soft([0.82, 0.72, 0.86], 0xaeb9c6, [0, 0.55, 0.14], 0.1),
    soft([0.4, 0.24, 0.06], 0x24384a, [0, 0.72, 0.58], 0.03),
    ball([0.05, 0.05, 0.03], 0x5cf08a, [-0.1, 0.72, 0.62]),
    ball([0.05, 0.05, 0.03], 0xffcf4a, [0.03, 0.72, 0.62]),
    ball([0.05, 0.05, 0.03], 0xff5a4d, [0.14, 0.72, 0.62]),
    collar(0x6b7785, 0.1),
    soft([0.56, 0.16, 0.5], 0xaeb9c6, [0, 1.26, -0.26], 0.05),
    box([0.04, 0.3, 0.04], 0x6b7785, [0, 1.46, -0.26]),
    ball([0.08, 0.08, 0.08], 0xff5a4d, [0, 1.65, -0.26]),
  ],

  angel: () => [
    collar(0xffffff, 0.09),
    ...[-1, 1].flatMap((side) => [
      paint(new THREE.SphereGeometry(1, 12, 8).rotateZ(side * 0.5), 0xffffff, [side * 0.5, 0.98, 0.25], [0.42, 0.12, 0.2]),
      paint(new THREE.SphereGeometry(1, 12, 8).rotateZ(side * 0.2), 0xeaf4ff, [side * 0.46, 0.84, 0.36], [0.32, 0.1, 0.16]),
    ]),
    paint(new THREE.TorusGeometry(0.24, 0.04, 8, 24).rotateX(Math.PI / 2), GOLD, [0, 1.75, -0.28]),
  ],

  king: () => [
    cape(0x7b2cbf, 0.74, 0.95),
    paint(new RoundedBoxGeometry(0.8, 0.1, 0.13, 2, 0.04).rotateX(0.5), 0xffffff, [0, 0.6, 0.83]),
    collar(0xffffff, 0.11),
    paint(new THREE.CylinderGeometry(0.25, 0.23, 0.16, 18), GOLD, [0, 1.31, -0.3]),
    ...[0, 1, 2, 3, 4, 5].flatMap((i) => {
      const a = (i / 6) * Math.PI * 2;
      const [x, z] = [Math.sin(a) * 0.21, -0.3 - Math.cos(a) * 0.21];
      return [
        paint(new THREE.ConeGeometry(0.075, 0.2, 6), GOLD, [x, 1.46, z]),
        ball([0.035, 0.035, 0.035], 0xe5383b, [x, 1.56, z]),
      ];
    }),
  ],
};

// ---------- Кролик ----------

/** shadow: тень рисуется отдельным проходом, поэтому у чужих кроликов её нет. */
export function createRabbit(shadow = true) {
  // Мех белый в геометрии, а цвет даёт свой материал: так кролика можно покрасить в любой цвет.
  const fur = paintMaterial.clone();
  const FUR = 0xffffff;
  const SHADE = 0xede7e0;
  const PINK = 0xf59bab;
  const DARK = 0x2a2430;

  const root = new THREE.Group();
  /** body наклоняется и сплющивается; root двигается по миру. */
  const body = new THREE.Group();
  root.add(body);

  // Кролик смотрит в сторону -Z (вперёд).
  body.add(
    mesh(
      cached('rabbit', () => [
        ball([0.4, 0.42, 0.5], FUR, [0, 0.5, 0.12]),
        ball([0.36, 0.34, 0.34], FUR, [0, 0.95, -0.26]),
        ball([0.13, 0.09, 0.2], SHADE, [-0.2, 0.1, -0.22]),
        ball([0.13, 0.09, 0.2], SHADE, [0.2, 0.1, -0.22]),
        ball([0.15, 0.13, 0.28], SHADE, [-0.27, 0.13, 0.26]),
        ball([0.15, 0.13, 0.28], SHADE, [0.27, 0.13, 0.26]),
      ]),
      shadow,
    ),
  );

  // Мордочка и хвост не красятся: они лежат в одной геометрии с костюмом.
  const face = () => [
    ball([0.17, 0.17, 0.17], 0xffffff, [0, 0.52, 0.62]),
    ball([0.2, 0.13, 0.12], 0xffffff, [0, 0.86, -0.54]),
    ball([0.06, 0.045, 0.05], PINK, [0, 0.93, -0.66]),
    ...[-0.19, 0.19].flatMap((x) => [
      ball([0.08, 0.1, 0.05], 0xffffff, [x, 1.02, -0.505]),
      ball([0.055, 0.075, 0.05], DARK, [x, 1.02, -0.525]),
    ]),
  ];

  const earGeo = cached('rabbit-ear', () => [
    ball([0.1, 0.38, 0.07], FUR, [0, 0.34, 0]),
    ball([0.055, 0.28, 0.04], PINK, [0, 0.34, -0.045]),
  ]);
  const ears = [-1, 1].map((side) => {
    const ear = mesh(earGeo, shadow);
    ear.position.set(side * 0.15, 1.2, -0.2);
    ear.rotation.z = -side * 0.14;
    body.add(ear);
    return ear;
  });

  const costume = new THREE.Mesh(undefined, paintMaterial);
  costume.castShadow = shadow;
  costume.receiveShadow = true;
  body.add(costume);
  const wear = (id: string) => {
    const build = COSTUMES[id] ?? COSTUMES.classic;
    costume.geometry = cached(`costume-${id}`, () => [...face(), ...build()]);
  };
  wear('classic');

  for (const part of [body.children[0], ...ears]) (part as THREE.Mesh).material = fur;
  const paintFur = (color: string) => fur.color.set(color);
  paintFur('#fbf7f0');

  return { root, body, ears, wear, paint: paintFur, dispose: () => fur.dispose() };
}
