import * as THREE from 'three';
import { groundAt } from './terrain';

interface Bit {
  mesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshLambertMaterial>;
  velocity: THREE.Vector3;
  life: number;
}

/** Небольшой постоянный набор кубиков: пыль, крошки моркови, удар. */
export class Particles {
  private readonly bits: Bit[] = [];
  private cursor = 0;

  constructor(scene: THREE.Scene, size = 48) {
    const geometry = new THREE.BoxGeometry(0.16, 0.16, 0.16);
    for (let i = 0; i < size; i++) {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial());
      mesh.visible = false;
      scene.add(mesh);
      this.bits.push({ mesh, velocity: new THREE.Vector3(), life: 0 });
    }
  }

  burst(at: THREE.Vector3, color: number, count: number, power: number) {
    for (let i = 0; i < count; i++) {
      const bit = this.bits[this.cursor++ % this.bits.length];
      const angle = Math.random() * Math.PI * 2;
      const speed = power * (0.4 + Math.random() * 0.6);
      bit.velocity.set(Math.cos(angle) * speed, speed * 1.1, Math.sin(angle) * speed);
      bit.mesh.position.set(at.x, at.y + 0.2, at.z);
      bit.mesh.material.color.setHex(color);
      bit.mesh.visible = true;
      bit.life = 1;
    }
  }

  clear() {
    for (const bit of this.bits) {
      bit.life = 0;
      bit.mesh.visible = false;
    }
  }

  update(dt: number) {
    for (const bit of this.bits) {
      if (bit.life <= 0) continue;
      bit.life -= dt * 1.8;
      bit.velocity.y -= 16 * dt;
      bit.mesh.position.addScaledVector(bit.velocity, dt);
      bit.mesh.position.y = Math.max(bit.mesh.position.y, groundAt(bit.mesh.position.z) + 0.08);
      bit.mesh.scale.setScalar(Math.max(0.01, bit.life));
      bit.mesh.visible = bit.life > 0;
    }
  }
}
