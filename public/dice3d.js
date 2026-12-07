// ====================================
// 3D-кубик на игровом поле (three.js)
// ====================================
// Кубик — настоящая 3D-модель со светом и тенью на столе. Бросок считает сервер
// физическим движком (dice-physics.js) и присылает всем готовую траекторию;
// здесь мы её только проигрываем. Свой бросок: схватить кубик мышкой или пальцем и швырнуть.
//
// Связь с main.js:
//   Dice3D.waiting(data, isMine) — кто-то должен бросить (isMine — бросаю я)
//   Dice3D.roll(data)            — кубик брошен, в data.sim траектория
//   Dice3D.hide()                — убрать кубик
//   Dice3D.drag(data)            — другой игрок держит кубик и водит им (data от сервера)
//   событие window 'dice3d-drag'  — я вожу кубиком в руке (detail уходит на сервер, его видят все)
//   событие window 'dice3d-throw' — я швырнул кубик (detail уходит на сервер)

import * as THREE from '/vendor/three/three.module.min.js';

const TABLE_DEPTH = 11.4;   // как в dice-physics.js (кубик — около 1/11 высоты стола)
const HAND_HEIGHT = 1.6;    // на такой высоте кубик в руке
const EDGE_MARGIN = 0.8;    // кубик в руке не подходит к стенке ближе
const CAMERA_TILT = THREE.MathUtils.degToRad(20); // смотрим на стол чуть сбоку
const FRAME_RATE = 30;      // кадров траектории в секунду (как пишет сервер)
const DRAG_SEND_MS = 50;    // как часто отправлять положение кубика в руке (20 раз в секунду)

// Грани кубика: порядок материалов BoxGeometry — +x, -x, +y, -y, +z, -z.
// Противоположные грани в сумме дают 7, как у настоящего кубика.
const FACE_NUMBERS = [3, 4, 1, 6, 2, 5];
const FACE_NORMAL = {
  3: [1, 0, 0], 4: [-1, 0, 0],
  1: [0, 1, 0], 6: [0, -1, 0],
  2: [0, 0, 1], 5: [0, 0, -1]
};

const PIPS = {
  1: [[1, 1]],
  2: [[0, 0], [2, 2]],
  3: [[0, 0], [1, 1], [2, 2]],
  4: [[0, 0], [2, 0], [0, 2], [2, 2]],
  5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  6: [[0, 0], [2, 0], [0, 1], [2, 1], [0, 2], [2, 2]]
};

// Текстура грани: белая грань с тонкой тёмной кромкой и чёрными точками
function faceTexture(n) {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#f7f5ef';
  g.fillRect(0, 0, size, size);
  g.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  g.lineWidth = 6;
  g.strokeRect(3, 3, size - 6, size - 6);
  g.fillStyle = '#141414';
  for (const [cx, cy] of PIPS[n]) {
    g.beginPath();
    g.arc(size * (0.25 + cx * 0.25), size * (0.25 + cy * 0.25), size * 0.085, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const st = {
  ok: false,
  renderer: null, scene: null, camera: null, light: null, floor: null, dice: null, materials: [],
  banner: null, badge: null, handle: null, fallbackBtn: null,
  aspect: 1.6,            // соотношение сторон стола, под который настроена камера
  mode: 'hidden',         // hidden | waiting | dragging | rolling | result
  grabbable: false,
  raf: null,
  hideTimer: null, countdown: null,
  play: null,             // проигрываемая траектория
  samples: [],
  waitingFor: null,       // кто сейчас бросает
  lastDragSent: 0,
  remotePos: new THREE.Vector3(),     // куда другой игрок поднёс кубик
  remoteQuat: new THREE.Quaternion(),
  bodyQuat: new THREE.Quaternion(),   // поворот «физического» кубика
  faceFix: new THREE.Quaternion()     // поворот модели, чтобы сверху оказалось выпавшее число
};

function init() {
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.className = 'dice3d-canvas';
    // three.js сам ставит холсту display: block — прячем его, пока нет броска
    renderer.domElement.style.display = 'none';
    document.body.appendChild(renderer.domElement);
    st.renderer = renderer;
  } catch (e) {
    console.warn('WebGL недоступен — кубик без 3D', e);
  }

  st.banner = document.createElement('div');
  st.banner.className = 'dice-banner';
  st.badge = document.createElement('div');
  st.badge.className = 'dice-result-badge';
  st.handle = document.createElement('div');
  st.handle.className = 'dice3d-handle';
  document.body.append(st.banner, st.badge, st.handle);

  st.handle.addEventListener('pointerdown', onPointerDown);
  st.handle.addEventListener('pointermove', onPointerMove);
  st.handle.addEventListener('pointerup', onPointerUp);
  st.handle.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('resize', () => { if (st.ok) fitCamera(st.aspect); });

  if (!st.renderer) return;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.1, 400);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3f5c, 1.1));
  const light = new THREE.DirectionalLight(0xffffff, 1.9);
  light.position.set(-6, 16, 7);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  light.shadow.bias = -0.0005;
  light.shadow.radius = 4;
  scene.add(light);
  scene.add(light.target);

  // Стол прозрачный — видно игровое поле, но на нём лежит тень кубика
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(200, 200),
    new THREE.ShadowMaterial({ opacity: 0.55 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  st.materials = FACE_NUMBERS.map(n => new THREE.MeshStandardMaterial({
    map: faceTexture(n), roughness: 0.45, metalness: 0, emissive: 0xd4a843, emissiveIntensity: 0
  }));
  const dice = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), st.materials);
  dice.castShadow = true;
  dice.position.set(0, 0.5, 0);
  scene.add(dice);

  Object.assign(st, { scene, camera, light, floor, dice, ok: true });
  fitCamera(window.innerWidth / window.innerHeight);
}

// Камера смотрит на стол чуть сбоку и подбирает расстояние так, чтобы стол занял экран:
// тогда невидимые стенки стола совпадают с краями экрана
function fitCamera(aspect) {
  st.aspect = aspect;
  const W = window.innerWidth, H = window.innerHeight;
  st.renderer.setSize(W, H, false);
  st.camera.aspect = W / H;

  const depth = TABLE_DEPTH, width = depth * aspect;
  const place = (d) => {
    st.camera.position.set(0, d * Math.cos(CAMERA_TILT), d * Math.sin(CAMERA_TILT));
    st.camera.lookAt(0, 0, 0);
    st.camera.updateProjectionMatrix();
    st.camera.updateMatrixWorld();
  };
  // Расстояние, на котором весь стол такой ширины помещается на экран (подбор делением пополам)
  const fitDistance = (tableWidth) => {
    const corners = [];
    for (const x of [-tableWidth / 2, tableWidth / 2]) {
      for (const z of [-depth / 2, depth / 2]) {
        corners.push(new THREE.Vector3(x, 0, z), new THREE.Vector3(x, 1, z));
      }
    }
    let lo = 5, hi = 200;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      place(mid);
      const fits = corners.every(c => {
        const p = c.clone().project(st.camera);
        return Math.abs(p.x) <= 0.98 && Math.abs(p.y) <= 0.98;
      });
      if (fits) hi = mid; else lo = mid;
    }
    return hi;
  };
  let dist = fitDistance(width);
  // Стол бросающего другой формы (например, он на компьютере, а я на телефоне) — целиком он
  // уменьшил бы кубик до крошки. Не даём кубику стать меньше 75% обычного: края стола
  // тогда чуть выходят за экран, зато кубик хорошо видно
  const ownDist = fitDistance(depth * (W / H));
  dist = Math.min(dist, ownDist / 0.75);
  place(dist);

  const r = Math.max(width, depth) / 2 + 2;
  const sc = st.light.shadow.camera;
  sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r;
  sc.near = 1; sc.far = 60;
  sc.updateProjectionMatrix();
  render();
}

function render() {
  if (!st.ok) return;
  st.dice.quaternion.multiplyQuaternions(st.bodyQuat, st.faceFix);
  st.renderer.render(st.scene, st.camera);
  placeHandle();
}

function screenOf(v) {
  const p = v.clone().project(st.camera);
  return { x: (p.x + 1) / 2 * window.innerWidth, y: (1 - p.y) / 2 * window.innerHeight };
}

// Невидимая «ручка» поверх кубика ловит мышь/палец, чтобы весь экран оставался кликабельным
function placeHandle() {
  if (!st.grabbable || !st.ok) return;
  const c = screenOf(st.dice.position);
  const edge = screenOf(st.dice.position.clone().add(new THREE.Vector3(0.5, 0, 0)));
  const size = Math.max(72, Math.abs(edge.x - c.x) * 2 * 1.8);
  Object.assign(st.handle.style, {
    left: (c.x - size / 2) + 'px', top: (c.y - size / 2) + 'px',
    width: size + 'px', height: size + 'px'
  });
}

function loop(now) {
  st.raf = null;
  if (st.mode === 'hidden') return;
  if (st.mode === 'rolling') stepPlayback(now);
  if (st.mode === 'remote') {
    // Кубик в чужой руке: плавно догоняем присланное положение
    st.dice.position.lerp(st.remotePos, 0.35);
    st.bodyQuat.slerp(st.remoteQuat, 0.35);
  }
  if (st.grabbable && st.mode === 'waiting') {
    // Подсветка «возьми меня»
    const k = 0.12 + 0.1 * Math.sin(now / 220);
    for (const m of st.materials) m.emissiveIntensity = k;
  }
  render();
  st.raf = requestAnimationFrame(loop);
}

function startLoop() {
  if (!st.raf) st.raf = requestAnimationFrame(loop);
}

function setGlow(on) {
  for (const m of st.materials) m.emissiveIntensity = on ? 0.15 : 0;
}

function setBanner(title, hint) {
  st.banner.innerHTML = '';
  const t = document.createElement('div');
  t.className = 'dice-banner-title';
  t.textContent = title;
  st.banner.appendChild(t);
  if (hint) {
    const h = document.createElement('div');
    h.className = 'dice-banner-hint';
    h.textContent = hint;
    st.banner.appendChild(h);
  }
  st.banner.classList.add('active');
  return st.banner;
}

function clearTimers() {
  clearTimeout(st.hideTimer);
  clearInterval(st.countdown);
}

function setGrabbable(on) {
  st.grabbable = on;
  st.handle.classList.toggle('active', on && st.ok);
  setGlow(false);
}

function show() {
  if (st.ok) st.renderer.domElement.style.display = 'block';
}

function hide() {
  clearTimers();
  st.mode = 'hidden';
  setGrabbable(false);
  if (st.ok) st.renderer.domElement.style.display = 'none';
  st.banner.classList.remove('active');
  st.badge.classList.remove('visible');
  if (st.fallbackBtn) { st.fallbackBtn.remove(); st.fallbackBtn = null; }
}

function throwOut(detail) {
  window.dispatchEvent(new CustomEvent('dice3d-throw', { detail }));
}

// Кто-то должен бросить: кубик лежит на столе. Бросающий может схватить его и швырнуть.
function waiting(data, isMine) {
  clearTimers();
  st.waitingFor = data.playerId;
  st.badge.classList.remove('visible');
  if (st.fallbackBtn) { st.fallbackBtn.remove(); st.fallbackBtn = null; }

  if (st.ok) {
    fitCamera(window.innerWidth / window.innerHeight);
    // Кубик лежит там, где лёг в прошлый раз (если он на этом столе), иначе — в центре
    const lim = clampToTable(st.dice.position.clone());
    st.dice.position.set(lim.x, 0.5, lim.z);
    show();
    st.mode = 'waiting';
    startLoop();
  }
  setGrabbable(isMine);

  if (isMine) {
    const banner = setBanner('🎲 Хватай кубик и бросай!', `${data.reason}: ${data.hint || ''}`);
    const timerEl = document.createElement('div');
    timerEl.className = 'dice-banner-hint';
    banner.appendChild(timerEl);
    let left = Math.ceil((data.timeout || 15000) / 1000);
    const showLeft = () => { timerEl.textContent = `⏱ ${left} — потом кубик бросится сам`; };
    showLeft();
    st.countdown = setInterval(() => {
      left--;
      if (left <= 0) { clearInterval(st.countdown); timerEl.textContent = ''; return; }
      showLeft();
    }, 1000);

    // Без 3D — простая кнопка
    if (!st.ok) {
      st.fallbackBtn = document.createElement('button');
      st.fallbackBtn.className = 'dice-fallback-btn';
      st.fallbackBtn.textContent = '🎲 Бросить кубик';
      st.fallbackBtn.onclick = () => {
        st.fallbackBtn.remove(); st.fallbackBtn = null;
        throwOut({ x: 0.5, y: 0.5, vx: 1.5, vy: 0.5, h: HAND_HEIGHT, aspect: 1.6, spin: 0 });
      };
      banner.appendChild(st.fallbackBtn);
    }
    if (typeof window.playSfx === 'function') window.playSfx('alert', 0.6);
  } else {
    setBanner(`🎲 ${data.playerName} бросает кубик…`, `${data.reason}: ${data.hint || ''}`);
  }
}

// --- Захват и бросок ---
const raycaster = new THREE.Raycaster();
const handPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -HAND_HEIGHT);

function clampToTable(v) {
  const halfW = TABLE_DEPTH * st.aspect / 2 - EDGE_MARGIN;
  const halfD = TABLE_DEPTH / 2 - EDGE_MARGIN;
  v.x = Math.min(halfW, Math.max(-halfW, v.x));
  v.z = Math.min(halfD, Math.max(-halfD, v.z));
  return v;
}

// Точка стола (на высоте руки) под указателем
function pointerToTable(e) {
  const ndc = new THREE.Vector2(
    e.clientX / window.innerWidth * 2 - 1,
    -(e.clientY / window.innerHeight) * 2 + 1
  );
  raycaster.setFromCamera(ndc, st.camera);
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(handPlane, hit)) return null;
  return clampToTable(hit);
}

function onPointerDown(e) {
  if (!st.grabbable || st.mode !== 'waiting') return;
  e.preventDefault();
  try { st.handle.setPointerCapture(e.pointerId); } catch (err) { /* без захвата тоже работает */ }
  st.mode = 'dragging';
  setGlow(false);
  const p = pointerToTable(e) || st.dice.position.clone();
  st.dice.position.set(p.x, HAND_HEIGHT, p.z);
  st.samples = [{ t: performance.now(), x: p.x, z: p.z }];
  sendDrag(true);
}

function onPointerMove(e) {
  if (st.mode !== 'dragging') return;
  const p = pointerToTable(e);
  if (!p) return;
  const dx = p.x - st.dice.position.x, dz = p.z - st.dice.position.z;
  st.dice.position.set(p.x, HAND_HEIGHT, p.z);
  // Кубик в руке поворачивается вслед за движением
  const roll = new THREE.Quaternion().setFromEuler(new THREE.Euler(dz * 0.6, 0, -dx * 0.6));
  st.bodyQuat.premultiply(roll);
  const now = performance.now();
  st.samples.push({ t: now, x: p.x, z: p.z });
  while (st.samples.length > 2 && now - st.samples[0].t > 100) st.samples.shift();
  sendDrag(false);
}

// Положение кубика в руке — всем остальным игрокам (не чаще DRAG_SEND_MS)
function sendDrag(force) {
  const now = performance.now();
  if (!force && now - st.lastDragSent < DRAG_SEND_MS) return;
  st.lastDragSent = now;
  const width = TABLE_DEPTH * st.aspect;
  window.dispatchEvent(new CustomEvent('dice3d-drag', {
    detail: {
      x: st.dice.position.x / width + 0.5,
      y: st.dice.position.z / TABLE_DEPTH + 0.5,
      aspect: st.aspect,
      q: [st.bodyQuat.x, st.bodyQuat.y, st.bodyQuat.z, st.bodyQuat.w]
    }
  }));
}

// Другой игрок держит кубик: показываем его в той же точке стола, приподнятым
function drag(d) {
  if (!st.ok || d.playerId !== st.waitingFor) return;
  if (st.mode !== 'waiting' && st.mode !== 'remote') return;
  if (Math.abs(d.aspect - st.aspect) > 0.01) fitCamera(d.aspect);
  const width = TABLE_DEPTH * st.aspect;
  st.remotePos.set((d.x - 0.5) * width, HAND_HEIGHT, (d.y - 0.5) * TABLE_DEPTH);
  st.remoteQuat.set(d.q[0], d.q[1], d.q[2], d.q[3]).normalize();
  if (st.mode === 'waiting') {
    // Первое движение: кубик «взяли в руку»
    st.mode = 'remote';
    const title = st.banner.querySelector('.dice-banner-title');
    if (title) title.textContent = title.textContent.replace('бросает кубик…', 'взял(а) кубик и замахивается…');
  }
  startLoop();
}

function onPointerUp() {
  if (st.mode !== 'dragging') return;
  const width = TABLE_DEPTH * st.aspect;
  const s = st.samples;
  const first = s[0], last = s[s.length - 1];
  const dt = Math.max(0.016, (last.t - first.t) / 1000);
  let vx = (last.x - first.x) / dt;
  let vz = (last.z - first.z) / dt;
  // Просто нажали или едва сдвинули — кубик всё равно бросается, в случайную сторону
  if (Math.hypot(vx, vz) < 3) {
    const a = Math.random() * Math.PI * 2;
    vx = Math.cos(a) * 9;
    vz = Math.sin(a) * 9;
  }
  st.mode = 'waiting-server';
  setGrabbable(false);
  clearInterval(st.countdown);
  setBanner('🎲 Бросок!', '');
  throwOut({
    x: st.dice.position.x / width + 0.5,
    y: st.dice.position.z / TABLE_DEPTH + 0.5,
    vx: vx / width,
    vy: vz / TABLE_DEPTH,
    h: HAND_HEIGHT,
    aspect: st.aspect,
    spin: Math.random() * 2 - 1
  });
}

// --- Проигрывание броска ---
function roll(data) {
  clearTimers();
  setGrabbable(false);
  st.badge.classList.remove('visible');
  if (st.fallbackBtn) { st.fallbackBtn.remove(); st.fallbackBtn = null; }
  setBanner(`🎲 ${data.playerName} — ${data.reason}`, data.hint || '');
  if (typeof window.playSfx === 'function') window.playSfx('dice', 0.9);

  const sim = data.sim;
  if (!st.ok || !sim || !sim.frames || sim.frames.length === 0) {
    // Без 3D: просто показать результат, когда кубик «лёг»
    st.hideTimer = setTimeout(() => showResult(data), ((sim && sim.duration) || 1.5) * 1000);
    return;
  }

  fitCamera(sim.aspect);
  // Модель поворачиваем так, чтобы в конце сверху оказалась грань с выпавшим числом
  st.faceFix.setFromUnitVectors(
    new THREE.Vector3(...FACE_NORMAL[data.result]),
    new THREE.Vector3(...sim.up)
  );
  st.play = { frames: sim.frames, start: performance.now(), data };
  st.mode = 'rolling';
  show();
  startLoop();
}

const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
function stepPlayback(now) {
  const { frames, start, data } = st.play;
  // Время кадра от браузера может быть чуть раньше момента старта — не даём ему уйти в минус
  const t = Math.max(0, (now - start) / 1000);
  const last = frames[frames.length - 1];
  if (t >= last[0]) {
    st.dice.position.set(last[1], last[2], last[3]);
    st.bodyQuat.set(last[4], last[5], last[6], last[7]);
    st.mode = 'result';
    showResult(data);
    return;
  }
  let i = Math.min(frames.length - 2, Math.floor(t * FRAME_RATE));
  while (i > 0 && frames[i][0] > t) i--;
  while (i < frames.length - 2 && frames[i + 1][0] <= t) i++;
  const a = frames[i], b = frames[i + 1];
  const k = Math.min(1, Math.max(0, (t - a[0]) / Math.max(1e-6, b[0] - a[0])));
  st.dice.position.set(a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k);
  qa.set(a[4], a[5], a[6], a[7]);
  qb.set(b[4], b[5], b[6], b[7]);
  st.bodyQuat.slerpQuaternions(qa, qb, k);
}

function showResult(data) {
  setBanner(
    `🎲 ${data.playerName} — ${data.reason}: выпало ${data.result}`,
    data.fortuna ? `Фортуна: выпало ${data.rolls.join(' и ')}, берётся ${data.result}` : (data.hint || '')
  );
  st.badge.textContent = data.result;
  if (st.ok) {
    render();
    // Значок — над кубиком, не закрывая его верхнюю грань
    const top = screenOf(st.dice.position.clone().add(new THREE.Vector3(0, 0.5, -0.6)));
    const p = { x: top.x, y: top.y - 8 };
    st.badge.style.left = p.x + 'px';
    st.badge.style.top = p.y + 'px';
  } else {
    st.badge.style.left = '50%';
    st.badge.style.top = '50%';
  }
  st.badge.classList.add('visible');
  st.hideTimer = setTimeout(hide, 1600);
}

init();
window.Dice3D = { waiting, roll, hide, drag };
