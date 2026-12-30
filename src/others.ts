import type * as THREE from 'three';
import type { RabbitView } from './online';
import { titled } from './label';
import { Rabbit } from './rabbit';

/** Кролики других игроков. */
export class Others {
  private readonly list = new Map<number, Rabbit>();

  constructor(private scene: THREE.Scene) {}

  get size() {
    return this.list.size;
  }

  get(id: number) {
    return this.list.get(id);
  }

  apply(view: RabbitView) {
    let rabbit = this.list.get(view.id);
    if (!rabbit) {
      rabbit = new Rabbit(this.scene, false);
      rabbit.setName(titled(view.name ?? '', view.role), view.role ? '#ff9d8a' : '#fff');
      rabbit.wear(view.costume ?? 'classic');
      if (view.color) rabbit.paint(view.color);
      rabbit.place(view.col, view.row, view.dir);
      this.list.set(view.id, rabbit);
    } else if (!view.hit) {
      rabbit.hop(view.dir, rabbit.col === view.col && rabbit.row === view.row, view);
    }
    if (view.hit) rabbit.hit(view.hit);
  }

  remove(id: number) {
    this.list.get(id)?.dispose();
    this.list.delete(id);
  }

  clear() {
    for (const id of [...this.list.keys()]) this.remove(id);
  }

  update(dt: number) {
    for (const rabbit of this.list.values()) rabbit.update(dt);
  }
}
