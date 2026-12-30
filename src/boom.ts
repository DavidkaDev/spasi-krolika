import * as THREE from 'three';
import { groundAt } from './terrain';

const PUFFS = 22;
const FIRE = [0xfff3b0, 0xffd23f, 0xff8a1f, 0xf0461e];
const SMOKE = 0x4a4f57;

/** Мультяшный взрыв, когда кролик попал под машину: огненные шары, дым и волна по дороге. */
export class Boom {
  private readonly root = new THREE.Group();
  private readonly puffs: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; way: THREE.Vector3; size: number; smoke: boolean }[] = [];
  private readonly ring = new THREE.Mesh(
    new THREE.RingGeometry(0.8, 1, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }),
  );
  private time = Infinity;

  constructor(scene: THREE.Scene) {
    const ball = new THREE.IcosahedronGeometry(1, 2);
    for (let i = 0; i < PUFFS; i++) {
      const smoke = i % 3 === 0;
      const mesh = new THREE.Mesh(ball, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, color: smoke ? SMOKE : FIRE[i % FIRE.length] }));
      mesh.renderOrder = smoke ? 1 : 2;
      this.puffs.push({ mesh, way: new THREE.Vector3(), size: 1, smoke });
      this.root.add(mesh);
    }
    this.root.add(this.ring);
    this.root.visible = false;
    scene.add(this.root);
  }

  start(at: THREE.Vector3) {
    this.time = 0;
    this.root.position.set(at.x, groundAt(at.z) + 0.1, at.z);
    this.root.visible = true;
    for (const p of this.puffs) {
      const angle = Math.random() * Math.PI * 2;
      const far = Math.random() * (p.smoke ? 1.9 : 1.5);
      p.way.set(Math.cos(angle) * far, 0.5 + Math.random() * (p.smoke ? 3 : 1.7), Math.sin(angle) * far);
      p.size = (p.smoke ? 0.55 : 0.4) + Math.random() * 0.55;
    }
    this.update(0);
  }

  clear() {
    this.time = Infinity;
    this.root.visible = false;
  }

  update(dt: number) {
    if (!this.root.visible) return;
    this.time += dt;
    let alive = false;
    for (const { mesh, way, size, smoke } of this.puffs) {
      const f = this.time / (smoke ? 1.1 : 0.65);
      mesh.visible = f < 1;
      if (f >= 1) continue;
      alive = true;
      const out = 1 - (1 - f) ** 3;
      mesh.position.copy(way).multiplyScalar(out);
      mesh.scale.setScalar(size * (0.35 + out));
      mesh.material.opacity = smoke ? (1 - f) * 0.75 : 1 - f ** 3;
    }
    const f = Math.min(1, this.time / 0.5);
    this.ring.scale.setScalar(0.5 + (1 - (1 - f) ** 2) * 4.5);
    this.ring.material.opacity = (1 - f) * 0.8;
    this.root.visible = alive;
  }
}
