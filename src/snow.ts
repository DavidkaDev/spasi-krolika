import * as THREE from 'three';

const COUNT = 1600;
/** Снег идёт в коробке вокруг камеры: ширина, высота, глубина. */
const BOX = [44, 15, 44];
const wrap = (value: number, size: number) => ((value % size) + size) % size;

/** Снегопад зимнего уровня. На остальных уровнях его нет совсем. */
export class Snow {
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly seeds = Float32Array.from({ length: COUNT * 4 }, () => Math.random());
  private time = 0;

  constructor(scene: THREE.Scene) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.arc(16, 16, 14, 0, Math.PI * 2);
    ctx.fill();

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
    this.points = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({
        size: 0.26, map: new THREE.CanvasTexture(canvas), transparent: true, opacity: 0, depthWrite: false, fog: false,
      }),
    );
    // Снежинки всегда вокруг камеры, проверять их видимость незачем.
    this.points.frustumCulled = false;
    this.points.visible = false;
    scene.add(this.points);
  }

  update(dt: number, on: boolean, center: THREE.Vector3) {
    const { material, geometry } = this.points;
    material.opacity = Math.max(0, Math.min(0.95, material.opacity + (on ? dt : -dt * 2)));
    this.points.visible = material.opacity > 0;
    if (!this.points.visible) return;

    this.time += dt;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const [w, h, d] = BOX;
    for (let i = 0; i < COUNT; i++) {
      const [a, b, c, e] = this.seeds.subarray(i * 4, i * 4 + 4);
      // Снежинка держится за своё место на дороге, а не едет вместе с камерой.
      const x = a * w + Math.sin(this.time * (0.6 + e) + b * 6) * 0.5;
      position.setXYZ(
        i,
        center.x - w / 2 + wrap(x - center.x, w),
        center.y + wrap(b * h - this.time * (1.6 + e * 1.4), h),
        center.z - d * 0.7 + wrap(c * d - center.z, d),
      );
    }
    position.needsUpdate = true;
  }
}
