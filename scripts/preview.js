/**
 * Рисует картинку-превью для ссылок (public/og.jpg) из самой игры.
 * Запустите `npm run dev`, откройте игру, выполните в консоли браузера:
 *
 *   const { drawPreview } = await import('/scripts/preview.js');
 *   document.body.append(await drawPreview(game));
 *
 * и сохраните картинку правой кнопкой в public/og.jpg.
 */
const W = 1200;
const H = 630;

export async function drawPreview(game) {
  const { createVehicle } = await import('/src/models.ts');
  await document.fonts.load('800 100px "Rubik Variable"', 'Спасёшь?');
  const { scene, camera, renderer, rabbit, sun, world } = game;
  renderer.setAnimationLoop(null);

  // Дорога из нескольких полос, кролик на ближней, на него едет грузовик.
  const rows = [3, 4, 5, 6, 7, 8, 9].map((index, i) => ({
    index, road: i < 3 || i > 4, dashes: i < 2 || i === 5, velocity: 0, vehicles: [], carrot: null,
    trees: i > 2 && i < 5 ? [-9, -6, -3, 2, 5].map((col, n) => ({ col, variant: n % 3, turn: n, scale: 1 })) : [],
  }));
  const grass = (index) => ({ index, road: false, dashes: false, velocity: 0, vehicles: [], carrot: null, trees: [] });
  world.reset({ rows: [grass(0), grass(1), grass(2), ...rows, ...Array.from({ length: 14 }, (_, i) => grass(10 + i))], center: 5 });
  const add = (mesh, x, row, turn = 0) => {
    mesh.position.set(x, -0.06, -row * 2);
    mesh.rotation.y = turn;
    scene.add(mesh);
  };
  const truck = createVehicle('truck', 0xc93a2e);
  truck.scale.setScalar(1.3);
  add(truck, -4.4, 3);
  add(createVehicle('taxi', 0xffc21a), -7.5, 4);
  add(createVehicle('car', 0x35a887), -9, 5, Math.PI);
  rabbit.place(0, 3);
  rabbit.setName(null, '');
  rabbit.root.visible = true;
  rabbit.position.set(1, 0.55, -5.8);
  rabbit.root.rotation.set(-0.1, Math.PI * 1.18, 0.1);
  rabbit.root.scale.setScalar(1.35);

  sun.target.position.set(0, 0, -7);
  sun.position.set(8, 26, 12);
  camera.clearViewOffset();
  camera.aspect = W / H;
  camera.fov = 44;
  camera.updateProjectionMatrix();
  camera.position.set(3.4, 1.9, 0.6);
  camera.lookAt(-1.7, 2.05, -6.6);
  renderer.setPixelRatio(2);
  renderer.setSize(W, H, false);
  renderer.render(scene, camera);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  g.drawImage(renderer.domElement, 0, 0, W, H);

  const text = (value, x, y, size, color) => {
    g.font = `800 ${size}px "Rubik Variable"`;
    g.lineJoin = 'round';
    g.lineWidth = size * 0.2;
    g.strokeStyle = '#22303a';
    g.strokeText(value, x, y);
    g.fillStyle = color;
    g.fillText(value, x, y);
  };
  g.save();
  g.translate(44, 156);
  g.rotate(-0.035);
  text('СПАСЁШЬ ЕГО?', 0, 0, 124, '#ffd23f');
  g.restore();
  text('Один неверный прыжок, и всё', 52, 218, 40, '#fff');

  const logo = new Image();
  logo.src = '/logo.svg';
  await logo.decode();
  g.drawImage(logo, W - 262, H - 196, 236, 175);

  // Кнопка «Играть».
  g.fillStyle = '#97191d';
  g.beginPath();
  g.roundRect(48, H - 108, 330, 84, 24);
  g.fill();
  g.fillStyle = '#d42f33';
  g.beginPath();
  g.roundRect(48, H - 118, 330, 84, 24);
  g.fill();
  g.fillStyle = '#fff';
  g.beginPath();
  g.moveTo(84, H - 98);
  g.lineTo(84, H - 54);
  g.lineTo(120, H - 76);
  g.fill();
  g.font = '800 44px "Rubik Variable"';
  g.fillText('Играть', 142, H - 60);

  const image = new Image(W, H);
  image.src = canvas.toDataURL('image/jpeg', 0.86);
  await image.decode();
  return image;
}
