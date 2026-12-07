// ====================================
// Физика броска кубика (cannon-es)
// ====================================
// Бросок считается один раз на сервере, а всем игрокам рассылается готовая траектория —
// так кубик у всех летит одинаково, а результат подкрутить нельзя.
//
// Мир: стол — плоскость y = 0, вокруг стола четыре невидимые стенки (по краям экрана).
// Глубина стола TABLE_DEPTH, ширина = глубина × соотношение сторон экрана бросающего.
// Кубик — куб со стороной 1.

const CANNON = require('cannon-es');

const TABLE_DEPTH = 11.4;
const DICE_HALF = 0.5;
const STEP = 1 / 120;          // шаг физики
const FRAME_EVERY = 4;         // в траекторию пишем каждый 4-й шаг (30 кадров в секунду)
const MAX_TIME = 5;            // дольше кубик не катается
const MAX_SPEED = 32;          // предел скорости броска (единиц в секунду)

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round3 = v => Math.round(v * 1000) / 1000;

// toss: x, y — откуда брошен (0..1 по ширине и глубине стола), vx, vy — скорость
// (в долях ширины/глубины стола в секунду), h — высота, aspect — соотношение сторон стола, spin — закрутка
function simulateDiceThrow(toss) {
  const aspect = clamp(toss.aspect || 1.6, 0.4, 2.6);
  const depth = TABLE_DEPTH;
  const width = depth * aspect;

  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -40, 0), allowSleep: true });
  world.solver.iterations = 20;

  const diceMat = new CANNON.Material('dice');
  const tableMat = new CANNON.Material('table');
  const wallMat = new CANNON.Material('wall');
  world.addContactMaterial(new CANNON.ContactMaterial(diceMat, tableMat, { friction: 0.3, restitution: 0.35 }));
  world.addContactMaterial(new CANNON.ContactMaterial(diceMat, wallMat, { friction: 0.1, restitution: 0.55 }));

  // Стол
  const floor = new CANNON.Body({ mass: 0, material: tableMat, shape: new CANNON.Plane() });
  floor.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  world.addBody(floor);

  // Невидимые стенки по краям стола (плоскости бесконечные — кубик не вылетит)
  const walls = [
    { pos: [-width / 2, 0, 0], rotY: Math.PI / 2 },   // левая, смотрит вправо
    { pos: [width / 2, 0, 0], rotY: -Math.PI / 2 },   // правая, смотрит влево
    { pos: [0, 0, -depth / 2], rotY: 0 },             // дальняя, смотрит к нам
    { pos: [0, 0, depth / 2], rotY: Math.PI }         // ближняя, смотрит от нас
  ];
  for (const w of walls) {
    const wall = new CANNON.Body({ mass: 0, material: wallMat, shape: new CANNON.Plane() });
    wall.position.set(...w.pos);
    wall.quaternion.setFromEuler(0, w.rotY, 0);
    world.addBody(wall);
  }

  // Кубик
  const dice = new CANNON.Body({
    mass: 1,
    material: diceMat,
    shape: new CANNON.Box(new CANNON.Vec3(DICE_HALF, DICE_HALF, DICE_HALF)),
    linearDamping: 0.05,
    angularDamping: 0.08,
    allowSleep: true,
    sleepSpeedLimit: 0.15,
    sleepTimeLimit: 0.35
  });
  const margin = 0.8;
  dice.position.set(
    clamp((toss.x - 0.5) * width, -width / 2 + margin, width / 2 - margin),
    clamp(toss.h || 1.6, 0.8, 6),
    clamp((toss.y - 0.5) * depth, -depth / 2 + margin, depth / 2 - margin)
  );

  let vx = (toss.vx || 0) * width;
  let vz = (toss.vy || 0) * depth;
  const speed = Math.hypot(vx, vz);
  if (speed > MAX_SPEED) { vx *= MAX_SPEED / speed; vz *= MAX_SPEED / speed; }
  dice.velocity.set(vx, 2 + Math.random() * 2, vz);

  // Закрутка: кубик кувыркается в сторону полёта, плюс немного случайного вращения
  const spin = toss.spin || 0;
  dice.angularVelocity.set(
    vz * 0.9 + (Math.random() - 0.5) * 8,
    spin * 6 + (Math.random() - 0.5) * 4,
    -vx * 0.9 + (Math.random() - 0.5) * 8
  );
  dice.quaternion.setFromEuler(Math.random() * Math.PI * 2, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2);
  world.addBody(dice);

  // Прогоняем физику и записываем траекторию
  const frames = [];
  const record = (t) => {
    const p = dice.position, q = dice.quaternion;
    frames.push([round3(t), round3(p.x), round3(p.y), round3(p.z), round3(q.x), round3(q.y), round3(q.z), round3(q.w)]);
  };
  record(0);
  let t = 0;
  let steps = 0;
  while (t < MAX_TIME) {
    world.step(STEP);
    t += STEP;
    steps++;
    if (steps % FRAME_EVERY === 0) record(t);
    if (t > 0.5 && dice.sleepState === CANNON.Body.SLEEPING) break;
  }
  if (steps % FRAME_EVERY !== 0) record(t);

  // Какая сторона кубика (в его собственных осях) смотрит вверх
  const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  let up = axes[2];
  let best = -Infinity;
  for (const a of axes) {
    const v = dice.quaternion.vmult(new CANNON.Vec3(...a));
    if (v.y > best) { best = v.y; up = a; }
  }

  return { frames, up, aspect, depth, duration: round3(t) };
}

module.exports = { simulateDiceThrow, TABLE_DEPTH };
