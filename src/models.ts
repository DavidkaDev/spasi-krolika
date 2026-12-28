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

export function createTree(variant: number) {
  return mesh(
    cached(`tree-${variant}`, () => {
      const trunk = paint(new THREE.CylinderGeometry(0.14, 0.2, 0.8, 8), 0x7a5236, [0, 0.4, 0]);
      if (variant === 0)
        return [
          trunk,
          paint(new THREE.ConeGeometry(0.85, 1.3, 9), 0x2f7d4f, [0, 1.25, 0]),
          paint(new THREE.ConeGeometry(0.65, 1.1, 9), 0x38905b, [0, 1.95, 0]),
          paint(new THREE.ConeGeometry(0.42, 0.9, 9), 0x45a56a, [0, 2.6, 0]),
        ];
      if (variant === 1)
        return [
          trunk,
          ball([0.85, 0.8, 0.85], 0x5fae3e, [0, 1.45, 0]),
          ball([0.55, 0.5, 0.55], 0x74c24d, [0.25, 2.05, 0.1]),
        ];
      return [
        ball([0.75, 0.55, 0.7], 0x4d9b45, [0, 0.45, 0]),
        ball([0.45, 0.4, 0.45], 0x62b152, [0.4, 0.4, 0.3]),
        ball([0.09, 0.09, 0.09], 0xe8434f, [0.1, 0.9, 0.45]),
        ball([0.09, 0.09, 0.09], 0xe8434f, [-0.4, 0.7, 0.45]),
        ball([0.09, 0.09, 0.09], 0xe8434f, [0.5, 0.65, 0.65]),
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
export function createGround(kind: 'grassA' | 'grassB' | 'road', dashes: boolean) {
  const t = CFG.tile;
  return mesh(
    cached(`${kind}-${dashes}`, () => {
      if (kind !== 'road') {
        const c = kind === 'grassA' ? 0x8fcf5a : 0x86c653;
        const parts = [
          box([WIDTH, 0.5, t], 0x6aa945, [0, -0.25, 0]),
          box([FIELD, 0.06, t], c, [0, 0, 0]),
        ];
        // Пучки травы, чтобы поле не выглядело пустым.
        for (let i = 0; i < 6; i++) {
          const x = -FIELD / 2 + 1.6 + i * 4.3;
          parts.push(paint(new THREE.ConeGeometry(0.06, 0.22, 4), 0x5fa03c, [x, 0.12, i % 2 ? 0.7 : -0.7]));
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
