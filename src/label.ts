import * as THREE from 'three';
import { ROLE_NAMES, type Role } from './account';

/** Подпись над кроликом: у админа и заместителей видно, кто они. */
export const titled = (name: string, role?: Role) => (role ? `${ROLE_NAMES[role]} ${name}` : name);

/** Ник над кроликом: текст рисуется на текстуру, которая всегда повёрнута к камере. */
export function createLabel(name: string, color: string) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = '600 40px "Rubik Variable", sans-serif';
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(name).width) + 24;
  canvas.height = 60;
  // Смена размера сбрасывает настройки холста.
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#22303c';
  ctx.strokeText(name, canvas.width / 2, 32);
  ctx.fillStyle = color;
  ctx.fillText(name, canvas.width / 2, 32);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false }));
  // Ник виден и за машинами.
  label.renderOrder = 10;
  label.scale.set(canvas.width / 90, canvas.height / 90, 1);
  label.position.y = 2.45;
  return label;
}

export function disposeLabel(label: THREE.Sprite) {
  label.material.map?.dispose();
  label.material.dispose();
}
