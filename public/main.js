// ====================================
// Подключение к серверу
// ====================================
const socket = io();

// Текущий пользователь
let currentUser = null;
let myCharacter = null;
let publicCharacters = {};

// === Игровой цикл ===
let myHand = [];
let currentTurnId = null;
let isMyTurn = false;
let selectedCard = null;

// === Инвентарь, навыки, вскрытые роли ===
let allEquipment = {};      // { playerId: {weapon, car, casino, zasada} }
let allSkills = {};         // { playerId: [skill, ...] }
let mySkills = [];          // [skillId, ...]
let revealedRoles = {};     // { playerId: {type} }
let skillCost = 3;

const ROLE_NAMES = { sheriff: 'Шериф', mafia: 'Мафия', detective: 'Детектив', renegade: 'Отступник' };
const SLOT_ICONS = { weapon: '🔫', car: '🚗', casino: '🎰', zasada: '⛺' };

// Характеристики оружия для отображения (совпадают с сервером)
const WEAPON_INFO = {
  'pistolet':         { range: 2, shots: 1 },
  'pistolet-avtomat': { range: 1, shots: '∞' },
  'poluavtomat':      { range: 2, shots: 2 },
  'drobovik':         { range: 1, shots: 2 },
  'vintovka':         { range: 3, shots: 1 },
  'pulemet':          { range: 4, shots: 1 },
  'avtomat':          { range: 5, shots: 1 },
};

// ====================================
// Загрузка пользователя (Discord login)
// ====================================
const params = new URLSearchParams(window.location.search);
const session = params.get('session');

if (session) {
  localStorage.setItem('session', session);
  window.history.replaceState({}, '', '/');
}

const savedSession = localStorage.getItem('session');

if (savedSession) {
  fetch('/api/me?session=' + savedSession)
    .then(response => response.json())
    .then(data => {
      if (data.loggedIn) {
        currentUser = data.user;
        document.getElementById('loginScreen').style.display = 'none';
        document.getElementById('lobbyScreen').style.display = 'block';
        document.getElementById('userName').textContent = data.user.displayName;
        document.getElementById('userAvatar').src = data.user.avatar;
      } else {
        localStorage.removeItem('session');
      }
    });
}

// ====================================
// Кнопки
// ====================================
document.addEventListener('DOMContentLoaded', () => {

  document.getElementById('startGameBtn').addEventListener('click', () => {
    socket.emit('startGame');
  });

  document.getElementById('createGameBtn').addEventListener('click', () => {
    if (!currentUser) return alert('Сначала войди через Discord');
    socket.emit('createRoom', { user: currentUser });
  });

  document.getElementById('joinGameBtn').addEventListener('click', openJoinScreen);

  // Быстрая игра с ботами
  const quickBtn = document.getElementById('quickGameBtn');
  if (quickBtn) {
    quickBtn.addEventListener('click', () => {
      if (!currentUser) return alert('Сначала войди через Discord (или открой /bot для теста)');
      socket.emit('quickGame', { user: currentUser });
      showNotification('Собираем стол с ботами...');
    });
  }

  document.getElementById('backBtn').addEventListener('click', () => {
    socket.emit('leaveRoom');
    showScreen('lobbyScreen');
  });

  document.getElementById('joinBackBtn').addEventListener('click', () => {
    showScreen('lobbyScreen');
  });

  document.getElementById('joinConfirmBtn').addEventListener('click', tryJoinRoom);

  const codeInput = document.getElementById('codeInput');
  codeInput.addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase();
  });
  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') tryJoinRoom();
  });

  // Кнопка Закончить ход
  const btnWrap = document.querySelector('.my-button-wrap');
  if (btnWrap) {
    const endBtn = document.createElement('button');
    endBtn.id = 'endTurnBtn';
    endBtn.className = 'end-turn-btn';
    endBtn.textContent = 'Закончить ход';
    endBtn.style.display = 'none';
    endBtn.addEventListener('click', () => {
      socket.emit('endMyTurn');
    });
    btnWrap.appendChild(endBtn);

    // Кнопка обмена монет на сердце (3💰 → 1❤️)
    const heartBtn = document.createElement('button');
    heartBtn.id = 'buyHeartBtn';
    heartBtn.className = 'end-turn-btn buy-heart-btn';
    heartBtn.textContent = '3💰 → ❤️';
    heartBtn.title = 'Обменять 3 монеты на 1 сердце';
    heartBtn.style.display = 'none';
    heartBtn.addEventListener('click', () => {
      socket.emit('buyHeart');
    });
    btnWrap.appendChild(heartBtn);
  }

  const closeBtn = document.getElementById('tabletClose');
  const overlay = document.getElementById('tabletOverlay');

  if (closeBtn) closeBtn.addEventListener('click', closeTablet);

  if (overlay) {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeTablet();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeTablet();
  });

  // Обновляем масштаб планшета при ресайзе
  window.addEventListener('resize', () => {
    if (document.getElementById('tabletOverlay').classList.contains('active')) {
      updateTabletScale();
    }
  });
});

// ====================================
// Масштабирование планшета
// ====================================
// Центры кругов под фишки на картинке планшета (gameScreen.png, 1149×912), по оси Y.
// Измерены подгонкой окружности по краю каждого круга; центр по X — 87.1, радиус — 47.4
const TABLET_HEART_SLOTS = [61.9, 162.6, 264.4, 368.3, 472.0];
const TABLET_COIN_SLOTS = [623.4, 727.6, 832.9];

function updateTabletScale() {
  const wrap = document.querySelector('.tablet-img-wrap');
  const img = document.querySelector('.tablet-img');
  if (!wrap || !img) return;

  const naturalW = img.naturalWidth || 700;
  const rect = img.getBoundingClientRect();
  const scale = rect.width / naturalW;

  wrap.style.setProperty('--tablet-scale', scale.toFixed(4));
}

function ensureTabletScale() {
  const img = document.querySelector('.tablet-img');
  if (!img) return;
  if (img.complete && img.naturalWidth) {
    updateTabletScale();
  } else {
    img.onload = updateTabletScale;
    img.onerror = updateTabletScale;
  }
}

// ====================================
// События от сервера
// ====================================
socket.on('roomCreated', (room) => {
  roomAutoStart = !!room.autoStart;
  document.getElementById('roomCode').textContent = room.code;
  renderPlayers(room.players);
  showScreen('gameLobbyScreen');
});

socket.on('roomUpdate', (room) => {
  roomAutoStart = !!room.autoStart;
  document.getElementById('roomCode').textContent = room.code;
  renderPlayers(room.players);
  showScreen('gameLobbyScreen');
});

socket.on('joinError', (message) => {
  document.getElementById('joinError').textContent = message;
});

let gamePlayers = [];
let hostId = null;
let myRole = null;
let publicRoles = {};
let roomAutoStart = false; // авто-старт только у «Быстрой игры»

socket.on('rolesUpdate', (data) => {
  publicRoles = data.publicRoles || {};
  renderRolesFan(data.rolesAvailable);
  renderGameLayout();

  if (data.rolesAvailable.length === 0) {
    const fan = document.getElementById('rolesFan');
    if (fan) fan.style.display = 'none';
  }
});

socket.on('gameStarted', (data) => {
  gamePlayers = data.players;
  hostId = data.hostId;
  revealedRoles = {};
  allEquipment = {};
  allSkills = {};
  mySkills = [];
  if (typeof sfxResetLog === 'function') sfxResetLog();
  renderRolesFan(data.rolesAvailable);
  showScreen('gameScreen');
});

let playerStats = {};

socket.on('statsUpdate', (data) => {
  playerStats = data.playerStats;
  renderGameLayout();
  updateMyTabletRole();
  updateActionButtons();
});

socket.on('charactersAvailable', (data) => {
  renderCharactersFan(data.count);
});

socket.on('charactersUpdate', (data) => {
  publicCharacters = data.publicCharacters;

  if (publicCharacters[currentUser.id]) {
    myCharacter = publicCharacters[currentUser.id];
  }

  const fan = document.getElementById('charactersFan');
  if (typeof data.takenIndex === 'number') {
    const card = fan.querySelector(`[data-index="${data.takenIndex}"]`);
    if (card) card.classList.add('taken');
  }

  if (data.remaining === 0) {
    fan.style.display = 'none';
  }

  updateMyTabletRole();
});

let prevTableSkillUids = [];   // для анимации замены карты на столе
let tabletPrevSkillUids = {};  // { playerId: [uid...] } — для анимации выкладки навыка на планшет

socket.on('decksReady', (data) => {
  document.getElementById('decksArea').style.display = 'flex';
  document.getElementById('mainDeckCount').textContent = data.mainCount;
  document.getElementById('skillsDeckCount').textContent = data.skillsCount;
  if (data.skillCost) skillCost = data.skillCost;

  const container = document.getElementById('skillsOnTable');
  container.innerHTML = '';

  if (data.skillsOnTable && data.skillsOnTable.length > 0) {
    data.skillsOnTable.forEach(skill => {
      const wrap = document.createElement('div');
      wrap.className = 'skill-wrap';
      // Новая карта на месте купленной — въезжает с анимацией
      if (!prevTableSkillUids.includes(skill.uid)) {
        wrap.classList.add('skill-dealt');
      }
      wrap.title = skill.name + ' | ' + skill.ability;

      const img = document.createElement('img');
      img.src = 'img/cards/skills/' + skill.id + '.png';
      img.className = 'skill-open-card';
      img.alt = skill.name;
      img.draggable = false;
      wrap.appendChild(img);

      const price = document.createElement('div');
      price.className = 'skill-price';
      price.textContent = skillCost + ' 💰';
      wrap.appendChild(price);

      wrap.addEventListener('click', () => {
        if (!isMyTurn) {
          showNotification('Навыки можно покупать только в свой ход', 'error');
          return;
        }
        socket.emit('buySkill', { uid: skill.uid });
      });

      container.appendChild(wrap);
    });
  }

  prevTableSkillUids = (data.skillsOnTable || []).map(s => s.uid);
});

socket.on('equipmentUpdate', (data) => {
  allEquipment = data.equipment || {};
  allSkills = data.playerSkills || {};
  if (currentUser) {
    mySkills = (allSkills[currentUser.id] || []).map(s => s.id);
  }
  renderGameLayout();
  updateMyTabletRole();
});

socket.on('charactersFinalized', () => {
  const fan = document.getElementById('charactersFan');
  if (fan) fan.remove();
});

// === ИГРОВОЙ ЦИКЛ ===
socket.on('myHand', (hand) => {
  myHand = hand;
  renderHand();
});

socket.on('handsCount', (counts) => {
  updateHandsCount(counts);
});

socket.on('turnStarted', (data) => {
  currentTurnId = data.playerId;
  isMyTurn = currentUser && data.playerId === currentUser.id;
  renderTurnIndicator(data);
  if (isMyTurn) {
    socket.emit('getMyHand');
    showNotification('Ваш ход!');
    if (typeof playSfx === 'function') playSfx('turn', 0.8);
  }
  updateActionButtons();
  // Обновить руку (доступность карт)
  renderHand();
});

// Кнопки «Закончить ход» и «3💰 → ❤️» видны только в свой ход
function updateActionButtons() {
  const endBtn = document.getElementById('endTurnBtn');
  if (endBtn) endBtn.style.display = isMyTurn ? 'inline-block' : 'none';

  const heartBtn = document.getElementById('buyHeartBtn');
  if (heartBtn) {
    const st = currentUser && playerStats[currentUser.id];
    const canBuy = isMyTurn && st && st.hearts > 0 && st.hearts < st.maxHearts && st.coins >= skillCost;
    heartBtn.style.display = canBuy ? 'inline-block' : 'none';
  }

  // Поднимаем руку карт, когда появились кнопки действий — чтобы они не перекрывали карты
  const anyBtn = isMyTurn;
  document.body.classList.toggle('action-btns-visible', anyBtn);
}

socket.on('gameLog', (log) => {
  renderGameLog(log);
  if (typeof sfxOnGameLog === 'function') sfxOnGameLog(log);
});

socket.on('deckUpdate', (data) => {
  const mainCount = document.getElementById('mainDeckCount');
  if (mainCount) mainCount.textContent = data.mainCount;
});

socket.on('playError', (msg) => {
  showNotification(msg, 'error');
});

socket.on('gameEnded', (data) => {
  showGameEndModal(data);
  // Своя победа — фанфары, чужая — печальная гитара
  if (typeof playSfx === 'function') {
    const winners = Array.isArray(data.winner) ? data.winner : (data.winner ? [data.winner] : []);
    const iWon = currentUser && winners.some(w => w.id === currentUser.id);
    playSfx(iWon ? 'win' : 'lose', 0.9);
  }
});

// === Сервер прислал мою роль ===
socket.on('yourRole', (card) => {
  myRole = card;
  document.querySelectorAll('.choice-card').forEach(c => {
    if (!c.classList.contains('taken')) {
      c.classList.add('disabled');
    }
  });
  updateMyTabletRole();
});

// === Вскрытие роли погибшего ===
socket.on('roleRevealed', (data) => {
  if (data.role) {
    revealedRoles[data.playerId] = data.role;
    showNotification(`💀 ${data.playerName} — ${ROLE_NAMES[data.role.type] || data.role.type}`);
  }
  renderGameLayout();
  updateMyTabletRole();
});

// ====================================
// Рендер игрового поля
// ====================================
function renderGameLayout() {
  if (!currentUser) return;
  const me = gamePlayers.find(p => p.id === currentUser.id);
  // Порядок за столом = порядок ходов на сервере (room.players по кругу).
  // Поворачиваем список так, чтобы после меня шёл тот, кто ходит следующим.
  const myIndex = gamePlayers.findIndex(p => p.id === currentUser.id);
  const others = myIndex >= 0
    ? [...gamePlayers.slice(myIndex + 1), ...gamePlayers.slice(0, myIndex)]
    : gamePlayers.slice();

  if (me) {
    const isHost = me.id === hostId;
    document.getElementById('myAvatar').src = me.avatar;
    // Сердца и монеты на моей кнопке видны только на телефоне (mobile.css),
    // где нет колонки игроков справа
    const myStats = playerStats[me.id];
    document.getElementById('myName').innerHTML =
      me.displayName + (isHost ? ' <span class="crown">👑</span>' : '') +
      `<span class="my-stats">${renderHearts(me.id)}${myStats && myStats.coins ? ` 💰${myStats.coins}` : ''}</span>`;
    document.getElementById('myTabletBtn').onclick = () => openTablet(me);
  }

  // Ровный круг: я внизу (моя кнопка под столом), остальные — через равные углы
  // по часовой стрелке в порядке ходов: снизу → слева → сверху → справа.
  const centerArea = document.querySelector('.center-area');
  centerArea.querySelectorAll('.seat').forEach(s => s.remove());

  const total = others.length + 1;
  others.forEach((p, i) => {
    // Угол в экранных координатах (y вниз): 90° — низ, 180° — лево, 270° — верх
    const angle = (90 + (i + 1) * 360 / total) * Math.PI / 180;
    const seatEl = document.createElement('div');
    seatEl.className = 'seat active';
    seatEl.style.setProperty('--seat-x', Math.cos(angle).toFixed(4));
    seatEl.style.setProperty('--seat-y', Math.sin(angle).toFixed(4));
    centerArea.appendChild(seatEl);

    const isHost = p.id === hostId;
    const dead = playerStats[p.id] && playerStats[p.id].hearts <= 0;
    seatEl.innerHTML = `
    <div class="seat-card${dead ? ' dead' : ''}" data-player-id="${p.id}">
      <img src="${p.avatar}" alt="">
      <div class="sname">${p.displayName}${isHost ? ' <span class="crown">👑</span>' : ''}${isSheriff(p.id) ? ' 🤠' : ''}</div>
      <div class="shearts">${renderHearts(p.id)}</div>
      ${renderEquipIcons(p.id)}
      <div class="hand-count" id="hand-${p.id}"></div>
    </div>
    `;
    seatEl.querySelector('.seat-card').addEventListener('click', () => openTablet(p));
  });

  const side = document.getElementById('playersSide');
  side.innerHTML = '';

  // Полный список в порядке ходов: начиная с шерифа и дальше по часовой стрелке
  // (пока шериф не известен — начиная с меня). Я подсвечен.
  const sheriffIndex = gamePlayers.findIndex(p => isSheriff(p.id));
  const startIndex = sheriffIndex >= 0 ? sheriffIndex : Math.max(myIndex, 0);
  const allOrdered = [...gamePlayers.slice(startIndex), ...gamePlayers.slice(0, startIndex)];
  allOrdered.forEach(p => {
    const isHost = p.id === hostId;
    const isMeCard = currentUser && p.id === currentUser.id;
    const dead = playerStats[p.id] && playerStats[p.id].hearts <= 0;
    const card = document.createElement('div');
    card.className = 'player-card-side' + (dead ? ' dead' : '') + (isMeCard ? ' me' : '');
    card.dataset.playerId = p.id;
    card.innerHTML = `
    <img src="${p.avatar}" alt="">
    <div class="pinfo">
      <div class="pname">${p.displayName}${isMeCard ? ' (ты)' : ''}${isHost ? ' <span class="crown">👑</span>' : ''}${isSheriff(p.id) ? ' 🤠' : ''}</div>
      <div class="phearts">${renderHearts(p.id)}</div>
      ${renderEquipIcons(p.id)}
      <div class="hand-count" id="side-hand-${p.id}"></div>
    </div>
    `;
    card.addEventListener('click', () => openTablet(p));
    side.appendChild(card);
  });
}

// Иконки инвентаря и навыков игрока
function renderEquipIcons(playerId) {
  const eq = allEquipment[playerId];
  const skills = allSkills[playerId] || [];
  if (!eq && skills.length === 0) return '';

  let html = '<div class="sequip">';
  if (eq) {
    for (const slot of ['weapon', 'car', 'casino', 'zasada']) {
      if (eq[slot]) {
        html += `<span title="${eq[slot].name}">${SLOT_ICONS[slot]}</span>`;
      }
    }
  }
  for (const s of skills) {
    html += `<span class="sequip-skill" title="${s.name}">⭐</span>`;
  }
  html += '</div>';
  return html;
}

function updateHandsCount(counts) {
  for (const pid in counts) {
    const el = document.getElementById(`hand-${pid}`);
    const sideEl = document.getElementById(`side-hand-${pid}`);
    const text = `🎴 ${counts[pid]}`;
    if (el) el.textContent = text;
    if (sideEl) sideEl.textContent = text;
  }
}

function renderTurnIndicator(data) {
  let indicator = document.getElementById('turnIndicator');
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.id = 'turnIndicator';
    indicator.className = 'turn-indicator';
    document.body.appendChild(indicator); // за пределами игрового поля — не перекрывает игроков
  }

  const player = gamePlayers.find(p => p.id === data.playerId);
  indicator.innerHTML = `
    <span class="turn-icon">⏳</span>
    Ход: <strong>${player?.displayName || '...'}</strong>
    ${isMyTurn ? '<span class="my-turn-badge">ВАШ ХОД</span>' : ''}
  `;

  document.querySelectorAll('.seat-card, .player-card-side').forEach(el => {
    el.classList.remove('active-turn');
  });

  if (data.playerId) {
    document.querySelectorAll(`[data-player-id="${data.playerId}"]`).forEach(el => {
      el.classList.add('active-turn');
    });
  }
}

function renderHand() {
  let handEl = document.getElementById('myHand');
  if (!handEl) {
    handEl = document.createElement('div');
    handEl.id = 'myHand';
    handEl.className = 'my-hand';
    document.querySelector('.game-screen').appendChild(handEl);
  }

  handEl.innerHTML = '';

  if (!isMyTurn) {
    handEl.classList.add('disabled');
  } else {
    handEl.classList.remove('disabled');
  }

  myHand.forEach(card => {
    const div = document.createElement('div');
    div.className = 'hand-card';
    div.dataset.uid = card.uid;
    div.innerHTML = `
      <img src="img/cards/main/${card.id}.png" alt="${card.name}" draggable="false">
      <span class="card-name">${card.name}</span>
    `;

    if (isMyTurn) {
      div.addEventListener('click', () => {
        selectCard(card, div);
      });
    }

    handEl.appendChild(div);
  });
}

// ====================================
// Розыгрыш карты: режимы и цели
// ====================================

// Какие режимы доступны для карты с учётом персонажа и навыков
function getCardModes(card) {
  const charId = myCharacter ? myCharacter.id : null;
  const modes = [];

  if (card.id === 'vystrel') {
    modes.push({ mode: 'normal', label: '🔫 Выстрел', needsTarget: true });
    if (mySkills.includes('myuzik-holl')) {
      modes.push({ mode: 'asBar', label: '🍺 Сыграть как Бар', needsTarget: false });
    }
  } else if (card.id === 'bar') {
    modes.push({ mode: 'normal', label: '🍺 Бар (+1 жизнь)', needsTarget: false });
    if (mySkills.includes('myuzik-holl')) {
      modes.push({ mode: 'asVystrel', label: '🔫 Сыграть как Выстрел', needsTarget: true });
    }
  } else if (card.id === 'mimo') {
    modes.push({ mode: 'normal', label: '💨 Сбросить', needsTarget: false });
    if (mySkills.includes('myuzik-holl')) {
      modes.push({ mode: 'asBar', label: '🍺 Сыграть как Бар', needsTarget: false });
    }
  } else if (card.id === 'vorovstvo') {
    modes.push({ mode: 'normal', label: '🖐 Воровство', needsTarget: true });
    if (charId === 'white-ross') {
      modes.push({ mode: 'asVystrel', label: '🔫 Как Выстрел (Белый Росс)', needsTarget: true });
      modes.push({ mode: 'asMimo', label: '💨 Как Мимо (Белый Росс)', needsTarget: false });
    }
  } else if (card.id === 'vzryv') {
    // Взрыв действует на ВСЕХ владельцев автомобилей — цель не нужна
    modes.push({ mode: 'normal', label: card.name, needsTarget: false });
  } else if (card.id === 'konfiskaciya') {
    modes.push({ mode: 'normal', label: card.name, needsTarget: true });
  } else {
    modes.push({ mode: 'normal', label: card.name, needsTarget: false });
  }

  return modes;
}

function selectCard(card, element) {
  removeSelectors();
  document.querySelectorAll('.hand-card').forEach(el => el.classList.remove('selected'));

  const modes = getCardModes(card);

  if (modes.length === 1) {
    const m = modes[0];
    if (m.needsTarget) {
      selectedCard = card;
      element.classList.add('selected');
      showTargetSelector(card, m.mode);
    } else {
      socket.emit('playCard', { cardUid: card.uid, mode: m.mode });
    }
    return;
  }

  // Несколько режимов — показываем выбор
  selectedCard = card;
  element.classList.add('selected');
  showModeSelector(card, modes);
}

function showModeSelector(card, modes) {
  removeSelectors();

  const selector = document.createElement('div');
  selector.id = 'modeSelector';
  selector.className = 'target-selector';
  selector.innerHTML = `<div class="target-label">Как сыграть «${card.name}»?</div>`;

  modes.forEach(m => {
    const btn = document.createElement('button');
    btn.className = 'target-btn';
    btn.textContent = m.label;
    btn.onclick = () => {
      selector.remove();
      if (m.needsTarget) {
        showTargetSelector(card, m.mode);
      } else {
        socket.emit('playCard', { cardUid: card.uid, mode: m.mode });
        clearCardSelection();
      }
    };
    selector.appendChild(btn);
  });

  const cancel = document.createElement('button');
  cancel.className = 'target-btn cancel';
  cancel.textContent = 'Отмена';
  cancel.onclick = () => {
    selector.remove();
    clearCardSelection();
  };
  selector.appendChild(cancel);

  document.querySelector('.game-screen').appendChild(selector);
}

function showTargetSelector(card, mode) {
  removeSelectors();

  const aliveOthers = gamePlayers.filter(p =>
    p.id !== currentUser.id && (!playerStats[p.id] || playerStats[p.id].hearts > 0)
  );

  const selector = document.createElement('div');
  selector.id = 'targetSelector';
  selector.className = 'target-selector';
  selector.innerHTML = '<div class="target-label">Выберите цель:</div>';

  aliveOthers.forEach(p => {
    const btn = document.createElement('button');
    btn.className = 'target-btn';
    btn.innerHTML = `<img src="${p.avatar}" width="32">${p.displayName}`;
    btn.onclick = () => {
      selector.remove();
      // Конфискация — второй шаг: выбрать, какое снаряжение сбросить
      if (card.id === 'konfiskaciya' && mode === 'normal') {
        showEquipSlotSelector(card, p);
        return;
      }
      socket.emit('playCard', { cardUid: selectedCard.uid, targetId: p.id, mode: mode });
      clearCardSelection();
    };
    selector.appendChild(btn);
  });

  // Особый выстрел Малого Флемми — бьёт всех без автомобиля
  if (card.id === 'vystrel' && mode === 'normal' && myCharacter && myCharacter.id === 'little-flemmy') {
    const flemmyBtn = document.createElement('button');
    flemmyBtn.className = 'target-btn flemmy-btn';
    flemmyBtn.innerHTML = '💥 Особый выстрел: всем без автомобиля';
    flemmyBtn.onclick = () => {
      socket.emit('playCard', { cardUid: selectedCard.uid, mode: 'flemmy' });
      selector.remove();
      clearCardSelection();
    };
    selector.appendChild(flemmyBtn);
  }

  const cancel = document.createElement('button');
  cancel.className = 'target-btn cancel';
  cancel.textContent = 'Отмена';
  cancel.onclick = () => {
    selector.remove();
    clearCardSelection();
  };
  selector.appendChild(cancel);

  document.querySelector('.game-screen').appendChild(selector);
}

// Выбор слота снаряжения для конфискации
function showEquipSlotSelector(card, target) {
  removeSelectors();

  const eq = allEquipment[target.id] || {};
  const filled = ['weapon', 'car', 'casino', 'zasada'].filter(slot => eq[slot]);

  if (filled.length === 0) {
    showNotification(`У ${target.displayName} нет снаряжения на планшете`, 'error');
    clearCardSelection();
    return;
  }

  const selector = document.createElement('div');
  selector.id = 'targetSelector';
  selector.className = 'target-selector';
  selector.innerHTML = `<div class="target-label">Что конфисковать у ${target.displayName}?</div>`;

  filled.forEach(slot => {
    const btn = document.createElement('button');
    btn.className = 'target-btn';
    btn.innerHTML = `${SLOT_ICONS[slot]} ${eq[slot].name}`;
    btn.onclick = () => {
      socket.emit('playCard', { cardUid: card.uid, targetId: target.id, mode: 'normal', equipSlot: slot });
      selector.remove();
      clearCardSelection();
    };
    selector.appendChild(btn);
  });

  const cancel = document.createElement('button');
  cancel.className = 'target-btn cancel';
  cancel.textContent = 'Отмена';
  cancel.onclick = () => {
    selector.remove();
    clearCardSelection();
  };
  selector.appendChild(cancel);

  document.querySelector('.game-screen').appendChild(selector);
}

function removeSelectors() {
  const t = document.getElementById('targetSelector');
  if (t) t.remove();
  const m = document.getElementById('modeSelector');
  if (m) m.remove();
}

function clearCardSelection() {
  document.querySelectorAll('.hand-card').forEach(el => el.classList.remove('selected'));
  selectedCard = null;
}

function renderGameLog(log) {
  let logEl = document.getElementById('gameLog');
  if (!logEl) {
    logEl = document.createElement('div');
    logEl.id = 'gameLog';
    logEl.className = 'game-log';
    // На телефоне лог свёрнут в одну строку — тап раскрывает/сворачивает
    logEl.addEventListener('click', () => {
      logEl.classList.toggle('expanded');
      logEl.scrollTop = logEl.scrollHeight; // в свёрнутом виде видна последняя запись
    });
    document.querySelector('.game-screen').appendChild(logEl);
  }

  logEl.innerHTML = log.map(entry => `
    <div class="log-entry">${entry.message}</div>
  `).join('');

  logEl.scrollTop = logEl.scrollHeight;
}

// Маленькое подтверждение с кнопками Да/Нет
function showConfirm(msg, onYes) {
  document.querySelectorAll('.confirm-pop').forEach(el => el.remove());
  const pop = document.createElement('div');
  pop.className = 'confirm-pop';
  pop.innerHTML = `
    <div class="confirm-text">${msg}</div>
    <div class="confirm-btns">
      <button class="confirm-btn yes">Да</button>
      <button class="confirm-btn no">Нет</button>
    </div>
  `;
  document.body.appendChild(pop);
  pop.querySelector('.yes').onclick = () => { pop.remove(); onYes(); };
  pop.querySelector('.no').onclick = () => pop.remove();
}

function showNotification(msg, type = 'info') {
  const existing = document.querySelector('.notification');
  if (existing) existing.remove();

  const notif = document.createElement('div');
  notif.className = `notification ${type}`;
  notif.textContent = msg;
  document.body.appendChild(notif);
  setTimeout(() => notif.remove(), 3000);
}

function showGameEndModal(data) {
  const existing = document.querySelector('.game-end-overlay');
  if (existing) return;

  const modal = document.createElement('div');
  modal.className = 'game-end-overlay';
  modal.innerHTML = `
    <div class="game-end-modal">
      <h1>Игра окончена</h1>
      <p class="game-end-message">${data.message}</p>
      <button onclick="location.reload()" class="action-btn">Вернуться в меню</button>
    </div>
  `;
  document.body.appendChild(modal);
}

// ====================================
// Функции
// ====================================
function showScreen(id) {
  const screens = ['loginScreen', 'lobbyScreen', 'gameLobbyScreen', 'joinScreen', 'gameScreen'];
  screens.forEach(s => {
    const el = document.getElementById(s);
    if (s === id) {
      if (s === 'gameScreen') {
        el.classList.add('active');
        el.style.display = '';
      } else {
        el.style.display = 'block';
      }
    } else {
      el.classList.remove('active');
      el.style.display = 'none';
    }
  });
}

function openJoinScreen() {
  document.getElementById('codeInput').value = '';
  document.getElementById('joinError').textContent = '';
  showScreen('joinScreen');
  document.getElementById('codeInput').focus();
}

function tryJoinRoom() {
  const code = document.getElementById('codeInput').value.trim().toUpperCase();
  const errorEl = document.getElementById('joinError');

  if (code.length !== 4) {
    errorEl.textContent = 'Код должен состоять из 4 букв';
    return;
  }

  errorEl.textContent = '';
  socket.emit('joinRoom', { code, user: currentUser });
}

function renderPlayers(players) {
  const grid = document.getElementById('playersGrid');
  grid.innerHTML = '';

  const totalSlots = Math.max(4, players.length);

  for (let i = 0; i < totalSlots; i++) {
    const slot = document.createElement('div');

    if (players[i]) {
      slot.className = 'player-slot';
      slot.innerHTML = `
        <img src="${players[i].avatar}" alt="Аватар">
        <div>
          <span class="slot-number">#${i + 1}</span>
          <div class="player-name">${players[i].displayName}${players[i].isBot ? ' 🤖' : ''}</div>
        </div>
      `;
    } else {
      slot.className = 'player-slot empty';
      slot.innerHTML = `Свободное место #${i + 1}`;
    }

    grid.appendChild(slot);
  }

  const MIN_PLAYERS = 4;
  const startBtn = document.getElementById('startGameBtn');
  const startHint = document.getElementById('startHint');
  const startWrap = document.querySelector('.start-game-wrap');

  const isHost = players[0] && currentUser && players[0].id === currentUser.id;

  startWrap.style.display = 'block';

  if (roomAutoStart) {
    // Быстрая игра — стартует автоматически
    startBtn.style.display = 'none';
    startHint.textContent = 'Игра с ботами начнётся автоматически...';
  } else if (isHost) {
    startBtn.style.display = '';

    if (players.length < MIN_PLAYERS) {
      startBtn.disabled = true;
      startBtn.classList.add('btn-disabled');
      startHint.textContent = `Нужно минимум ${MIN_PLAYERS} игрока (сейчас ${players.length}) — добавь ботов 🤖`;
    } else {
      startBtn.disabled = false;
      startBtn.classList.remove('btn-disabled');
      startHint.textContent = '';
    }
  } else {
    startBtn.style.display = 'none';
    startHint.textContent = 'Ожидаем когда хост начнёт игру...';
  }

  // Кнопки управления ботами — только у хоста обычной комнаты
  let botControls = document.getElementById('botControls');
  const showBotControls = isHost && !roomAutoStart;
  if (showBotControls && !botControls) {
    botControls = document.createElement('div');
    botControls.id = 'botControls';
    botControls.className = 'bot-controls';

    const addBtn = document.createElement('button');
    addBtn.className = 'bot-ctrl-btn';
    addBtn.textContent = '🤖 Добавить бота';
    addBtn.addEventListener('click', () => socket.emit('addBot'));
    botControls.appendChild(addBtn);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'bot-ctrl-btn';
    removeBtn.textContent = '✖ Убрать бота';
    removeBtn.addEventListener('click', () => {
      const lastBot = [...players].reverse().find(p => p.isBot);
      if (lastBot) socket.emit('removeBot', { botId: lastBot.id });
    });
    botControls.appendChild(removeBtn);

    startWrap.appendChild(botControls);
  }
  if (botControls) {
    botControls.style.display = showBotControls ? 'flex' : 'none';
    if (showBotControls) {
      const botsCount = players.filter(p => p.isBot).length;
      botControls.children[0].disabled = players.length >= 8;
      botControls.children[1].disabled = botsCount === 0;
    }
  }
}

function renderCharactersFan(count) {
  const fan = document.getElementById('charactersFan');
  if (!fan) return;
  fan.innerHTML = '';
  fan.style.display = 'flex';

  for (let i = 0; i < count; i++) {
    const div = document.createElement('div');
    div.className = 'character-card';
    div.dataset.index = i;

    const img = document.createElement('img');
    img.src = 'img/cards/characters/back.png';
    img.className = 'card-face';
    img.draggable = false;
    div.appendChild(img);

    div.addEventListener('click', () => {
      if (myCharacter) return;
      socket.emit('pickCharacter', { index: parseInt(div.dataset.index) });
      div.classList.add('taken');
    });

    fan.appendChild(div);
  }
}

function isSheriff(playerId) {
  return publicRoles[playerId] && publicRoles[playerId].type === 'sheriff';
}

function openTablet(player) {
  document.getElementById('tabletAvatar').src = player.avatar;
  document.getElementById('tabletName').textContent = player.displayName;

  const roleCard = document.getElementById('tabletRoleCard');
  const roleImg = document.getElementById('tabletRoleImg');
  const roleOverlay = document.getElementById('tabletRoleOverlay');
  roleCard.className = 'tablet-role-card';
  roleOverlay.classList.remove('visible');
  roleOverlay.src = '';

  const isMe = currentUser && player.id === currentUser.id;
  const playerPublic = publicRoles[player.id];
  const revealed = revealedRoles[player.id];

  const showRoleFace = (type) => {
    roleCard.classList.add('visible', 'flipped', 'role-' + type);
    roleImg.src = 'img/cards/role-' + type + '.png';
    roleOverlay.src = 'img/cards/role-' + type + '1.png';
    roleOverlay.classList.add('visible');
  };

  if (isMe && myRole) {
    // Моя карта — лицом
    showRoleFace(myRole.type);
  } else if (revealed && revealed.type) {
    // Роль вскрыта после гибели игрока
    showRoleFace(revealed.type);
  } else if (playerPublic && playerPublic.hasRole) {
    if (playerPublic.type === 'sheriff') {
      // Шериф открыт всем
      showRoleFace('sheriff');
    } else {
      // Закрытая роль — рубашкой (без overlay)
      roleCard.classList.add('visible');
      roleImg.src = 'img/back-roles.png';
    }
  } else {
    roleImg.src = '';
  }

  const stats = playerStats[player.id];
  const heartsEl = document.getElementById('tabletHearts');
  const coinsEl = document.getElementById('tabletCoins');

  heartsEl.innerHTML = '';
  coinsEl.innerHTML = '';

  // Фишки как в настольной игре: красные сердца и золотые монеты лежат в кругах
  // на левой рейке планшета. Потерянное сердце — пустой круг.
  if (stats) {
    for (let i = 0; i < stats.hearts; i++) {
      const heart = document.createElement('span');
      heart.className = 'token token-heart';
      heart.style.setProperty('--slot-y', TABLET_HEART_SLOTS[i]);
      heartsEl.appendChild(heart);
    }
    for (let i = 0; i < Math.min(stats.coins, TABLET_COIN_SLOTS.length); i++) {
      const coin = document.createElement('span');
      coin.className = 'token token-coin';
      coin.style.setProperty('--slot-y', TABLET_COIN_SLOTS[i]);
      coinsEl.appendChild(coin);
    }
  }

  const charCard = document.getElementById('tabletCharacterCard');
  const charImg = document.getElementById('tabletCharacterImg');
  charCard.classList.remove('visible');

  const charOfPlayer = publicCharacters[player.id];
  if (charOfPlayer) {
    charCard.classList.add('visible');
    charImg.src = 'img/cards/characters/' + charOfPlayer.id + '.png';
  }

  // Инвентарь и навыки игрока — раскладываем по зонам планшета
  const inv1 = document.getElementById('tabletInv1'); // оружие
  const inv2 = document.getElementById('tabletInv2'); // машина
  const inv3 = document.getElementById('tabletInv3'); // засада + казино
  const skillsBox = document.getElementById('tabletSkills');
  if (inv1 && inv2 && inv3 && skillsBox) {
    inv1.innerHTML = '';
    inv2.innerHTML = '';
    inv3.innerHTML = '';
    skillsBox.innerHTML = '';

    const eq = allEquipment[player.id];
    const canDiscard = isMe && isMyTurn; // сбрасывать можно только свои карты и в свой ход
    if (eq) {
      const slotZone = { weapon: inv1, car: inv2, zasada: inv3, casino: inv3 };
      for (const slot of ['weapon', 'car', 'casino', 'zasada']) {
        if (eq[slot]) {
          const zone = slotZone[slot];
          const wi = WEAPON_INFO[eq[slot].id];
          // Оружие — с характеристиками: дальность (точное число, без прибавок) и лимит выстрелов
          if (wi) {
            const wrap = document.createElement('div');
            wrap.className = 'te-weapon-wrap';
            const img = document.createElement('img');
            img.src = 'img/cards/main/' + eq[slot].id + '.png';
            img.className = 'te-card';
            img.draggable = false;
            const badge = document.createElement('div');
            badge.className = 'te-weapon-badge';
            badge.textContent = `🎯${wi.range} 🔫${wi.shots}`;
            wrap.title = `${eq[slot].name} | Дальность: ${wi.range} | Выстрелов за ход: ${wi.shots}`;
            wrap.appendChild(img);
            wrap.appendChild(badge);
            if (canDiscard) {
              wrap.classList.add('te-discardable');
              wrap.title += ' | Клик — сбросить';
              wrap.addEventListener('click', () => {
                showConfirm(`Сбросить «${eq[slot].name}» в отбой?`, () => {
                  socket.emit('discardEquipment', { slot });
                });
              });
            }
            zone.appendChild(wrap);
          } else {
            const img = document.createElement('img');
            img.src = 'img/cards/main/' + eq[slot].id + '.png';
            img.className = 'te-card';
            img.title = eq[slot].name;
            img.draggable = false;
            if (canDiscard) {
              img.classList.add('te-discardable');
              img.title += ' | Клик — сбросить';
              img.addEventListener('click', () => {
                showConfirm(`Сбросить «${eq[slot].name}» в отбой?`, () => {
                  socket.emit('discardEquipment', { slot });
                });
              });
            }
            zone.appendChild(img);
          }
        }
      }
    }
    const skills = allSkills[player.id] || [];
    for (const s of skills) {
      const img = document.createElement('img');
      img.src = 'img/cards/skills/' + s.id + '.png';
      img.className = 'te-card te-skill';
      // Анимация выкладки нового навыка на планшет
      if (!tabletPrevSkillUids[player.id] || !tabletPrevSkillUids[player.id].includes(s.uid)) {
        img.classList.add('te-skill-dealt');
      }
      img.title = s.name + ' | ' + s.ability;
      img.draggable = false;
      skillsBox.appendChild(img);
    }
    tabletPrevSkillUids[player.id] = skills.map(s => s.uid);
  }

  document.getElementById('tabletOverlay').classList.add('active');

  // ВАЖНО: масштабируем планшет после открытия
  ensureTabletScale();
}

function updateMyTabletRole() {
  if (document.getElementById('tabletOverlay').classList.contains('active')) {
    const name = document.getElementById('tabletName').textContent;
    const player = gamePlayers.find(p => p.displayName === name);
    if (player) openTablet(player);
  }
}

function closeTablet() {
  document.getElementById('tabletOverlay').classList.remove('active');
}

function renderRolesFan(roles) {
  const fan = document.getElementById('rolesFan');
  if (!fan) return;

  const existingIds = Array.from(fan.querySelectorAll('.choice-card'))
    .map(el => el.dataset.cardId);

  if (existingIds.length === 0) {
    roles.forEach(card => {
      const div = document.createElement('div');
      div.className = 'choice-card';
      div.dataset.cardId = card.id;

      const img = document.createElement('img');
      img.src = 'img/back-roles.png';
      img.className = 'card-face';
      img.draggable = false;
      div.appendChild(img);

      div.addEventListener('click', () => {
        if (myRole) return;
        socket.emit('pickRole', { cardId: card.id });
      });

      fan.appendChild(div);
    });
    return;
  }

  const stillAvailable = roles.map(c => c.id);
  fan.querySelectorAll('.choice-card').forEach(el => {
    const id = el.dataset.cardId;
    if (!stillAvailable.includes(id) && !el.classList.contains('taken')) {
      el.classList.add('taken');
    }
  });
}

function renderHearts(playerId) {
  const stats = playerStats[playerId];
  if (!stats) return '';

  let html = '';
  for (let i = 0; i < stats.maxHearts; i++) {
    if (i < stats.hearts) {
      html += '<span class="heart">❤️</span>';
    } else {
      html += '<span class="heart lost">🖤</span>';
    }
  }
  return html;
}

// ====================================
// Диалог защиты «Потратить карту?»
// ====================================
let defenseTimerInterval = null;

socket.on('defensePrompt', (data) => {
  showDefenseDialog(data);
  if (typeof playSfx === 'function') playSfx('alert', 0.8);
});

function closeDefenseDialog() {
  if (defenseTimerInterval) {
    clearInterval(defenseTimerInterval);
    defenseTimerInterval = null;
  }
  const overlay = document.getElementById('defenseOverlay');
  if (overlay) overlay.remove();
}

function sendDefenseResponse(payload) {
  socket.emit('defenseResponse', payload);
  closeDefenseDialog();
}

function showDefenseDialog(data) {
  closeDefenseDialog(); // на случай, если предыдущий ещё висит
  removeSelectors();

  const overlay = document.createElement('div');
  overlay.id = 'defenseOverlay';
  overlay.className = 'defense-overlay';

  const modal = document.createElement('div');
  modal.className = 'defense-modal';

  const title = document.createElement('div');
  title.className = 'defense-title';
  title.textContent = data.title || 'Потратить карту?';
  modal.appendChild(title);

  const timerEl = document.createElement('div');
  timerEl.className = 'defense-timer';
  modal.appendChild(timerEl);

  const optionsBox = document.createElement('div');
  optionsBox.className = 'defense-options';
  modal.appendChild(optionsBox);

  (data.options || []).forEach(opt => {
    const btn = document.createElement('button');
    btn.className = 'defense-btn';
    btn.textContent = opt.label;
    btn.onclick = () => {
      if (opt.kind === 'muzykant') {
        showMuzykantStep(modal, opt);
      } else {
        sendDefenseResponse({ option: opt.id });
      }
    };
    optionsBox.appendChild(btn);
  });

  const passBtn = document.createElement('button');
  passBtn.className = 'defense-btn defense-pass';
  passBtn.textContent = 'Пропустить';
  passBtn.onclick = () => sendDefenseResponse({ pass: true });
  modal.appendChild(passBtn);

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  // Обратный отсчёт
  let secondsLeft = Math.ceil((data.timeout || 15000) / 1000);
  timerEl.textContent = `⏱ ${secondsLeft}`;
  defenseTimerInterval = setInterval(() => {
    secondsLeft--;
    if (secondsLeft <= 0) {
      closeDefenseDialog(); // сервер сам засчитает отказ по таймауту
      return;
    }
    timerEl.textContent = `⏱ ${secondsLeft}`;
  }, 1000);
}

// Музыкант: выбрать 2 карты из руки, затем — на кого перевести выстрел
function showMuzykantStep(modal, opt) {
  const title = modal.querySelector('.defense-title');
  const optionsBox = modal.querySelector('.defense-options');
  optionsBox.innerHTML = '';
  title.textContent = '🎵 Музыкант: выберите 2 карты для сброса';

  const picked = new Set();

  const cardsBox = document.createElement('div');
  cardsBox.className = 'defense-cards';

  myHand.forEach(card => {
    const c = document.createElement('div');
    c.className = 'defense-card';
    c.innerHTML = `<img src="img/cards/main/${card.id}.png" alt="${card.name}" draggable="false"><span>${card.name}</span>`;
    c.onclick = () => {
      if (picked.has(card.uid)) {
        picked.delete(card.uid);
        c.classList.remove('selected');
      } else if (picked.size < 2) {
        picked.add(card.uid);
        c.classList.add('selected');
      }
      confirmBtn.disabled = picked.size !== 2;
    };
    cardsBox.appendChild(c);
  });
  optionsBox.appendChild(cardsBox);

  const confirmBtn = document.createElement('button');
  confirmBtn.className = 'defense-btn';
  confirmBtn.textContent = 'Далее: выбрать цель';
  confirmBtn.disabled = true;
  confirmBtn.onclick = () => showMuzykantTargetStep(modal, opt, Array.from(picked));
  optionsBox.appendChild(confirmBtn);
}

function showMuzykantTargetStep(modal, opt, cardUids) {
  const title = modal.querySelector('.defense-title');
  const optionsBox = modal.querySelector('.defense-options');
  optionsBox.innerHTML = '';
  title.textContent = '🎵 На кого перевести выстрел?';

  (opt.targets || []).forEach(t => {
    const btn = document.createElement('button');
    btn.className = 'target-btn';
    btn.innerHTML = `<img src="${t.avatar}" width="32">${t.name}`;
    btn.onclick = () => {
      sendDefenseResponse({ option: 'muzykant', cardUids: cardUids, redirectTo: t.id });
    };
    optionsBox.appendChild(btn);
  });
}

// ====================================
// Конец хода: выбор лишних карт для сброса (лимит руки = числу сердец)
// ====================================
let discardTimerInterval = null;

function closeDiscardDialog() {
  if (discardTimerInterval) {
    clearInterval(discardTimerInterval);
    discardTimerInterval = null;
  }
  const overlay = document.getElementById('discardOverlay');
  if (overlay) overlay.remove();
}

socket.on('discardPrompt', (data) => {
  closeDiscardDialog();
  removeSelectors();
  if (typeof playSfx === 'function') playSfx('alert', 0.8);

  const count = data.count;
  const picked = new Set();

  const overlay = document.createElement('div');
  overlay.id = 'discardOverlay';
  overlay.className = 'defense-overlay';

  const modal = document.createElement('div');
  modal.className = 'defense-modal';

  const title = document.createElement('div');
  title.className = 'defense-title';
  title.textContent = `🃏 Сбросьте карт: ${count}`;
  modal.appendChild(title);

  const hint = document.createElement('div');
  hint.className = 'defense-timer';
  hint.textContent = `В руке может остаться не больше карт, чем сердец (${data.limit})`;
  modal.appendChild(hint);

  const timerEl = document.createElement('div');
  timerEl.className = 'defense-timer';
  modal.appendChild(timerEl);

  const cardsBox = document.createElement('div');
  cardsBox.className = 'defense-cards';
  modal.appendChild(cardsBox);

  const confirmBtn = document.createElement('button');
  confirmBtn.className = 'defense-btn';
  confirmBtn.disabled = true;

  const updateConfirm = () => {
    confirmBtn.disabled = picked.size !== count;
    confirmBtn.textContent = `Сбросить (${picked.size}/${count})`;
  };

  (data.hand || []).forEach(card => {
    const c = document.createElement('div');
    c.className = 'defense-card';
    c.innerHTML = `<img src="img/cards/main/${card.id}.png" alt="${card.name}" draggable="false"><span>${card.name}</span>`;
    c.onclick = () => {
      if (picked.has(card.uid)) {
        picked.delete(card.uid);
        c.classList.remove('selected');
      } else if (picked.size < count) {
        picked.add(card.uid);
        c.classList.add('selected');
      }
      updateConfirm();
    };
    cardsBox.appendChild(c);
  });

  confirmBtn.onclick = () => {
    if (picked.size !== count) return;
    socket.emit('discardChoice', { uids: Array.from(picked) });
    closeDiscardDialog();
  };
  updateConfirm();
  modal.appendChild(confirmBtn);

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  // Обратный отсчёт: по таймауту сервер сбросит лишние карты сам
  let secondsLeft = Math.ceil((data.timeout || 30000) / 1000);
  timerEl.textContent = `⏱ ${secondsLeft}`;
  discardTimerInterval = setInterval(() => {
    secondsLeft--;
    if (secondsLeft <= 0) {
      closeDiscardDialog();
      return;
    }
    timerEl.textContent = `⏱ ${secondsLeft}`;
  }, 1000);
});

// Ход перешёл дальше — окно выбора сброса больше не нужно
socket.on('turnStarted', closeDiscardDialog);
socket.on('gameEnded', closeDiscardDialog);

// ====================================
// 3D игральный кубик на игровом поле
// ====================================
// Кубик лежит прямо на поле. Тот, кто бросает, хватает его мышкой (на телефоне — пальцем)
// и швыряет: кубик падает на стол, отскакивает, катится, отскакивает от краёв экрана и ложится.
// Результат решает сервер: он рассылает всем, откуда и с какой скоростью брошен кубик
// (в долях экрана) и что выпало. Траектория у всех считается одинаково,
// а в конце кубик поворачивается нужной гранью.

// Углы поворота куба для каждой грани (1..6): [rotateX, rotateY]
const DICE_FACE_ANGLES = {
  1: [0, 0],
  2: [-90, 0],
  3: [0, -90],
  4: [0, 90],
  5: [90, 0],
  6: [0, 180]
};

// Камера смотрит на стол чуть сбоку — видна верхняя грань и бок кубика
const DICE_CAMERA_TILT = 24;

// Откуда падает свет (сверху-слева-спереди) — грани освещены по-разному, кубик выглядит объёмным
const DICE_LIGHT = (() => {
  const v = [-0.5, -0.8, 0.9];
  const l = Math.hypot(...v);
  return v.map(c => c / l);
})();

// Нормали граней кубика до поворота (ось y в CSS смотрит вниз, z — на зрителя)
const DICE_FACE_NORMALS = {
  front: [0, 0, 1], back: [0, 0, -1],
  right: [1, 0, 0], left: [-1, 0, 0],
  top: [0, -1, 0], bottom: [0, 1, 0]
};

// Физика броска (шаг фиксированный — чтобы у всех игроков кубик катился одинаково).
// Высоты и скорости по вертикали даны для кубика 84px и масштабируются под его размер.
const DICE_SIM = {
  dt: 1 / 120,
  duration: 2.2,      // сколько секунд длится бросок
  settleFrom: 1.45,   // с этого момента кубик доворачивается на выпавшую грань
  gravity: 2600,      // ускорение падения
  restitution: 0.42,  // сколько вертикальной скорости остаётся после удара о стол
  minHop: 90,         // слабее этого кубик уже не подпрыгивает, а ложится
  hitSlow: 0.82,      // удар о стол гасит и горизонтальную скорость
  friction: 1.9,      // торможение, когда кубик катится по столу
  airDrag: 0.35,      // торможение в воздухе
  bounce: 0.62,       // сколько скорости остаётся после удара о край экрана
  rollDeg: 1.35,      // градусов поворота на пиксель пути (кубик катится, а не скользит)
  airSpin: 1.25,      // в воздухе кубик крутится чуть быстрее
  handZ: 70,          // высота кубика в руке
  handVz: 260,        // при броске из руки кубик слегка подлетает
  autoZ: 140,         // бросок бота: кубик влетает сверху
  autoVz: 120,
  margin: 6           // отступ от края экрана
};

function diceFaceHTML(n) {
  // Точки на грани кубика
  const dots = {
    1: [[50, 50]],
    2: [[28, 28], [72, 72]],
    3: [[25, 25], [50, 50], [75, 75]],
    4: [[30, 30], [70, 30], [30, 70], [70, 70]],
    5: [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]],
    6: [[30, 25], [70, 25], [30, 50], [70, 50], [30, 75], [70, 75]]
  };
  return (dots[n] || []).map(([x, y]) =>
    `<span class="dice-dot" style="left:${x}%;top:${y}%"></span>`
  ).join('');
}

function buildDiceCube() {
  const cube = document.createElement('div');
  cube.className = 'dice-cube';
  // Сердцевина: три перекрещенные пластины закрывают просветы в скруглённых углах граней
  for (const cls of ['core-xy', 'core-xz', 'core-yz']) {
    const core = document.createElement('div');
    core.className = 'dice-core ' + cls;
    cube.appendChild(core);
  }
  // Порядок граней: front(1) top(2) right(3) left(4) bottom(5) back(6)
  const faces = [
    ['front', 1], ['top', 2], ['right', 3],
    ['left', 4], ['bottom', 5], ['back', 6]
  ];
  for (const [cls, n] of faces) {
    const f = document.createElement('div');
    f.className = 'dice-face ' + cls;
    f.dataset.face = cls;
    f.innerHTML = diceFaceHTML(n);
    cube.appendChild(f);
  }
  return cube;
}

const tableDice = {
  layer: null, el: null, cam: null, cube: null, faces: [], shadow: null, badge: null, banner: null,
  x: 0, y: 0, z: 0, rx: 0, ry: 0, placed: false,
  raf: null, hideTimer: null, countdown: null,
  grabbable: false, dragging: false, samples: [], grabDX: 0, grabDY: 0
};

function diceSize() {
  return window.innerWidth < 600 ? 62 : 84;
}

// Высоты и вертикальные скорости — пропорционально размеру кубика
function diceZScale() {
  return diceSize() / 84;
}

function ensureTableDice() {
  if (tableDice.layer) return;
  const layer = document.createElement('div');
  layer.className = 'dice-layer';

  // Тень лежит на столе отдельно от кубика — по ней видно, высоко ли он
  const shadow = document.createElement('div');
  shadow.className = 'dice-shadow';

  const el = document.createElement('div');
  el.className = 'table-dice';
  const cam = document.createElement('div');
  cam.className = 'dice-cam';
  const cube = buildDiceCube();
  cam.appendChild(cube);
  const badge = document.createElement('div');
  badge.className = 'dice-result-badge';
  el.append(cam, badge);
  layer.append(shadow, el);

  const banner = document.createElement('div');
  banner.className = 'dice-banner';

  document.body.append(layer, banner);
  Object.assign(tableDice, {
    layer, el, cam, cube, shadow, badge, banner,
    faces: [...cube.querySelectorAll('.dice-face')]
  });

  el.addEventListener('pointerdown', onDicePointerDown);
  el.addEventListener('pointermove', onDicePointerMove);
  el.addEventListener('pointerup', onDicePointerUp);
  el.addEventListener('pointercancel', onDicePointerUp);
}

// Поворот вектора так же, как CSS поворачивает кубик: rotateX(наклон камеры) rotateX(rx) rotateY(ry)
function rotateDiceNormal(n, rx, ry) {
  const rad = Math.PI / 180;
  let [x, y, z] = n;
  let c = Math.cos(ry * rad), s = Math.sin(ry * rad);
  [x, z] = [x * c + z * s, -x * s + z * c];
  for (const a of [rx, DICE_CAMERA_TILT]) {
    c = Math.cos(a * rad); s = Math.sin(a * rad);
    [y, z] = [y * c - z * s, y * s + z * c];
  }
  return [x, y, z];
}

// Нарисовать кубик и его тень в текущем положении
function renderTableDice() {
  const d = tableDice;
  const s = diceSize();
  const z = Math.max(0, d.z);
  d.el.style.setProperty('--dice-size', s + 'px');
  d.el.style.transform = `translate3d(${d.x - s / 2}px, ${d.y - s / 2}px, ${z}px)`;
  d.cube.style.transform = `rotateX(${d.rx}deg) rotateY(${d.ry}deg)`;

  // Свет на гранях: чем прямее грань смотрит на свет, тем она светлее
  for (const f of d.faces) {
    const n = rotateDiceNormal(DICE_FACE_NORMALS[f.dataset.face], d.rx, d.ry);
    const lit = Math.max(0, n[0] * DICE_LIGHT[0] + n[1] * DICE_LIGHT[1] + n[2] * DICE_LIGHT[2]);
    f.style.filter = `brightness(${(0.55 + 0.55 * lit).toFixed(3)})`;
  }

  // Тень: на столе под кубиком; чем выше кубик, тем дальше, больше и размытее тень
  const h = z / s;
  d.shadow.style.width = s + 'px';
  d.shadow.style.height = s + 'px';
  d.shadow.style.transform =
    `translate(${d.x - s / 2 + s * 0.1 + z * 0.35}px, ${d.y - s / 2 + s * 0.22 + z * 0.55}px) scale(${1 + h * 0.35})`;
  // Стол тёмный — тень делаем плотной, чтобы её было видно и в полёте
  d.shadow.style.opacity = String(Math.max(0.45, 0.95 - h * 0.35));
  d.shadow.style.filter = `blur(${(2 + h * 7).toFixed(1)}px)`;
}

function clampDiceToScreen(pos) {
  const half = diceSize() / 2 + DICE_SIM.margin;
  pos.x = Math.min(window.innerWidth - half, Math.max(half, pos.x));
  pos.y = Math.min(window.innerHeight - half, Math.max(half, pos.y));
}

function stopDiceMotion() {
  cancelAnimationFrame(tableDice.raf);
  tableDice.raf = null;
  clearTimeout(tableDice.hideTimer);
  clearInterval(tableDice.countdown);
}

function hideTableDice() {
  stopDiceMotion();
  if (!tableDice.layer) return;
  tableDice.layer.classList.remove('active');
  tableDice.banner.classList.remove('active');
  setDiceGrabbable(false);
}

function setDiceGrabbable(on) {
  tableDice.grabbable = on;
  tableDice.dragging = false;
  tableDice.el.classList.toggle('grabbable', on);
  tableDice.layer.classList.toggle('grab-mode', on);
  tableDice.el.classList.remove('dragging');
}

function setDiceBanner(title, hint) {
  const b = tableDice.banner;
  b.innerHTML = '';
  const t = document.createElement('div');
  t.className = 'dice-banner-title';
  t.textContent = title;
  b.appendChild(t);
  if (hint) {
    const h = document.createElement('div');
    h.className = 'dice-banner-hint';
    h.textContent = hint;
    b.appendChild(h);
  }
  b.classList.add('active');
  return b;
}

// Кто-то должен бросить: кубик лежит на столе (там, где лёг в прошлый раз, или в центре).
// Бросающий может схватить его и швырнуть, остальные ждут.
function showDiceWaiting(data) {
  ensureTableDice();
  stopDiceMotion();
  tableDice.badge.classList.remove('visible');
  tableDice.layer.classList.add('active');

  if (!tableDice.placed) {
    tableDice.x = window.innerWidth / 2;
    tableDice.y = window.innerHeight / 2;
    tableDice.placed = true;
  }
  clampDiceToScreen(tableDice);
  tableDice.z = 0;
  renderTableDice();

  const isMine = currentUser && data.playerId === currentUser.id && !data.auto;
  setDiceGrabbable(isMine);

  if (isMine) {
    const banner = setDiceBanner('🎲 Хватай кубик и бросай!', `${data.reason}: ${data.hint || ''}`);
    const timerEl = document.createElement('div');
    timerEl.className = 'dice-banner-hint';
    banner.appendChild(timerEl);
    let secondsLeft = Math.ceil((data.timeout || 15000) / 1000);
    const showLeft = () => { timerEl.textContent = `⏱ ${secondsLeft} — потом кубик бросится сам`; };
    showLeft();
    tableDice.countdown = setInterval(() => {
      secondsLeft--;
      if (secondsLeft <= 0) { clearInterval(tableDice.countdown); timerEl.textContent = ''; return; }
      showLeft();
    }, 1000);
    if (typeof playSfx === 'function') playSfx('alert', 0.6);
  } else {
    setDiceBanner(`🎲 ${data.playerName} бросает кубик…`, `${data.reason}: ${data.hint || ''}`);
  }
}

// --- Захват и бросок кубика мышкой или пальцем ---
function onDicePointerDown(e) {
  if (!tableDice.grabbable) return;
  e.preventDefault();
  try { tableDice.el.setPointerCapture(e.pointerId); } catch (err) { /* без захвата тоже работает */ }
  tableDice.dragging = true;
  tableDice.el.classList.add('dragging');
  tableDice.grabDX = e.clientX - tableDice.x;
  tableDice.grabDY = e.clientY - tableDice.y;
  tableDice.samples = [{ t: performance.now(), x: tableDice.x, y: tableDice.y }];
  tableDice.z = DICE_SIM.handZ * diceZScale(); // кубик поднят над столом
  renderTableDice();
}

function onDicePointerMove(e) {
  if (!tableDice.dragging) return;
  const pos = { x: e.clientX - tableDice.grabDX, y: e.clientY - tableDice.grabDY };
  clampDiceToScreen(pos); // и в руке кубик не уходит за экран
  // Кубик в руке поворачивается вслед за движением
  tableDice.rx -= (pos.y - tableDice.y) * 0.8;
  tableDice.ry += (pos.x - tableDice.x) * 0.8;
  tableDice.x = pos.x;
  tableDice.y = pos.y;
  const now = performance.now();
  tableDice.samples.push({ t: now, x: pos.x, y: pos.y });
  // Для скорости броска нужны только последние ~100 мс движения
  while (tableDice.samples.length > 2 && now - tableDice.samples[0].t > 100) tableDice.samples.shift();
  renderTableDice();
}

function onDicePointerUp() {
  if (!tableDice.dragging) return;
  tableDice.dragging = false;
  tableDice.el.classList.remove('dragging');

  const W = window.innerWidth, H = window.innerHeight;
  const s = tableDice.samples;
  const first = s[0], last = s[s.length - 1];
  const dt = Math.max(0.016, (last.t - first.t) / 1000);
  let vx = (last.x - first.x) / dt;
  let vy = (last.y - first.y) / dt;

  // Просто нажали или едва сдвинули — кубик всё равно бросается, в случайную сторону
  if (Math.hypot(vx, vy) < 250) {
    const a = Math.random() * Math.PI * 2;
    const speed = 0.9 * Math.min(W, H);
    vx = Math.cos(a) * speed;
    vy = Math.sin(a) * speed;
  }

  setDiceGrabbable(false);
  stopDiceMotion();
  clearInterval(tableDice.countdown);
  setDiceBanner('🎲 Бросок!', '');

  socket.emit('throwDice', {
    x: tableDice.x / W,
    y: tableDice.y / H,
    vx: vx / W,
    vy: vy / H,
    spin: Math.random() * 2 - 1
  });
}

// Ближайший к текущему угол, равный целевому с точностью до полного оборота
function nearestAngle(current, target) {
  return target + 360 * Math.round((current - target) / 360);
}

// Кубик брошен: у всех игроков он падает и катится по одной траектории и ложится нужной гранью
function showDiceRoll(data) {
  ensureTableDice();
  stopDiceMotion();
  setDiceGrabbable(false);
  tableDice.badge.classList.remove('visible');
  tableDice.layer.classList.add('active');
  setDiceBanner(`🎲 ${data.playerName} — ${data.reason}`, data.hint || '');

  const W = window.innerWidth, H = window.innerHeight;
  const toss = data.toss || { x: 0.5, y: 0.5, vx: 1.5, vy: 0.4, spin: 0, auto: true };
  const half = diceSize() / 2 + DICE_SIM.margin;
  const zs = diceZScale();
  const st = {
    x: toss.x * W, y: toss.y * H,
    vx: toss.vx * W, vy: toss.vy * H,
    // Из руки кубик вылетает с небольшой высоты, у бота — влетает сверху
    z: (toss.auto ? DICE_SIM.autoZ : DICE_SIM.handZ) * zs,
    vz: (toss.auto ? DICE_SIM.autoVz : DICE_SIM.handVz) * zs,
    onTable: false,
    rx: tableDice.rx, ry: tableDice.ry,
    t: 0, settle: null
  };
  const [faceX, faceY] = DICE_FACE_ANGLES[data.result] || [0, 0];

  const step = (dt) => {
    st.t += dt;

    // Падение и отскоки от стола
    if (!st.onTable) {
      st.vz -= DICE_SIM.gravity * zs * dt;
      st.z += st.vz * dt;
      if (st.z <= 0) {
        st.z = 0;
        if (-st.vz > DICE_SIM.minHop * zs) {
          st.vz = -st.vz * DICE_SIM.restitution;
          st.vx *= DICE_SIM.hitSlow;
          st.vy *= DICE_SIM.hitSlow;
        } else {
          st.vz = 0;
          st.onTable = true;
        }
      }
    }

    // Торможение: о стол сильнее, в воздухе слабее
    const k = Math.exp(-(st.onTable ? DICE_SIM.friction : DICE_SIM.airDrag) * dt);
    st.vx *= k;
    st.vy *= k;
    st.x += st.vx * dt;
    st.y += st.vy * dt;

    // Отскок от краёв экрана — кубик не вылетает за поле
    if (st.x < half) { st.x = 2 * half - st.x; st.vx = Math.abs(st.vx) * DICE_SIM.bounce; }
    if (st.x > W - half) { st.x = 2 * (W - half) - st.x; st.vx = -Math.abs(st.vx) * DICE_SIM.bounce; }
    if (st.y < half) { st.y = 2 * half - st.y; st.vy = Math.abs(st.vy) * DICE_SIM.bounce; }
    if (st.y > H - half) { st.y = 2 * (H - half) - st.y; st.vy = -Math.abs(st.vy) * DICE_SIM.bounce; }

    if (st.t < DICE_SIM.settleFrom) {
      // Катится (в воздухе — крутится чуть быстрее): поворот пропорционален пройденному пути
      const spin = DICE_SIM.rollDeg * (st.onTable ? 1 : DICE_SIM.airSpin);
      st.rx -= st.vy * dt * spin;
      st.ry += st.vx * dt * spin * (1 + 0.15 * (toss.spin || 0));
    } else {
      // Доворачивается на выпавшую грань
      if (!st.settle) {
        st.settle = {
          rx0: st.rx, ry0: st.ry,
          rx1: nearestAngle(st.rx, faceX), ry1: nearestAngle(st.ry, faceY)
        };
      }
      const p = Math.min(1, (st.t - DICE_SIM.settleFrom) / (DICE_SIM.duration - DICE_SIM.settleFrom));
      const e = p * p * (3 - 2 * p);
      st.rx = st.settle.rx0 + (st.settle.rx1 - st.settle.rx0) * e;
      st.ry = st.settle.ry0 + (st.settle.ry1 - st.settle.ry0) * e;
    }
  };

  if (typeof playSfx === 'function') playSfx('dice', 0.9);

  const total = Math.round(DICE_SIM.duration / DICE_SIM.dt);
  let done = 0;
  const startTime = performance.now();
  const tick = (now) => {
    const want = Math.min(total, Math.floor((now - startTime) / 1000 / DICE_SIM.dt));
    while (done < want) { step(DICE_SIM.dt); done++; }
    tableDice.x = st.x;
    tableDice.y = st.y;
    tableDice.z = st.z;
    tableDice.rx = st.rx;
    tableDice.ry = st.ry;
    renderTableDice();

    if (done < total) {
      tableDice.raf = requestAnimationFrame(tick);
      return;
    }
    // Кубик лёг — показываем, что выпало
    tableDice.raf = null;
    tableDice.z = 0;
    renderTableDice();
    tableDice.badge.textContent = data.result;
    tableDice.badge.classList.add('visible');
    setDiceBanner(
      `🎲 ${data.playerName} — ${data.reason}: выпало ${data.result}`,
      data.fortuna ? `Фортуна: выпало ${data.rolls.join(' и ')}, берётся ${data.result}` : (data.hint || '')
    );
    tableDice.hideTimer = setTimeout(hideTableDice, 1600);
  };
  tableDice.raf = requestAnimationFrame(tick);
}

socket.on('diceWaiting', showDiceWaiting);
socket.on('diceRoll', showDiceRoll);
socket.on('gameEnded', hideTableDice);

// ====================================
// Увеличенный просмотр карты при наведении
// ====================================
// Картинки карт — фото, их текст в мелком размере не читается.
// Наводим на любую карту (рука, стол, планшет) — рядом показывается крупная копия.
// На телефоне и планшете — долгое нажатие на карту, крупная копия по центру экрана.
(function setupCardZoom() {
  const zoom = document.createElement('div');
  zoom.className = 'card-zoom';
  zoom.innerHTML = '<img alt=""><div class="card-zoom-name"></div>';
  document.body.appendChild(zoom);
  const zoomImg = zoom.querySelector('img');
  const zoomName = zoom.querySelector('.card-zoom-name');
  let currentImg = null;
  let centered = false; // показ по центру экрана (сенсорный режим)

  // Карта = картинка из img/cards/, кроме рубашек
  function cardImgFrom(target) {
    const img = target.closest('img') || target.closest('.hand-card')?.querySelector('img');
    if (!img) return null;
    const src = img.getAttribute('src') || '';
    if (!src.includes('img/cards/') || /back[^/]*\.png$/.test(src)) return null;
    return img;
  }

  function place(img) {
    const w = zoom.offsetWidth;
    const h = zoom.offsetHeight;
    if (centered) {
      zoom.style.left = Math.max(8, (window.innerWidth - w) / 2) + 'px';
      zoom.style.top = Math.max(8, (window.innerHeight - h) / 2) + 'px';
      return;
    }
    const r = img.getBoundingClientRect();
    const gap = 14;
    // Справа от карты, если влезает, иначе слева; сверху — если карта в нижней части экрана
    let left = r.right + gap;
    if (left + w > window.innerWidth - 8) left = r.left - gap - w;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = r.top + r.height / 2 - h / 2;
    if (r.top > window.innerHeight * 0.55) top = r.top - h - gap;
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    zoom.style.left = left + 'px';
    zoom.style.top = top + 'px';
  }

  function show(img) {
    currentImg = img;
    const name = img.alt || img.closest('.hand-card')?.querySelector('.card-name')?.textContent || '';
    zoomName.textContent = name;
    zoomName.style.display = name ? '' : 'none';
    if (zoomImg.getAttribute('src') !== img.getAttribute('src')) {
      zoomImg.onload = () => { if (currentImg === img) place(img); };
      zoomImg.src = img.getAttribute('src');
    }
    zoom.classList.add('visible');
    place(img);
  }

  function hide() {
    currentImg = null;
    zoom.classList.remove('visible');
  }

  if (window.matchMedia('(hover: hover)').matches) {
    document.addEventListener('mouseover', (e) => {
      if (centered) return;
      const img = cardImgFrom(e.target);
      if (img) { if (img !== currentImg) show(img); }
      else if (currentImg) hide();
    });
    document.addEventListener('mousedown', () => { if (!centered) hide(); });
  }
  window.addEventListener('scroll', () => { if (!centered) hide(); }, true);

  // --- Сенсорный экран: долгое нажатие (0.45 с) показывает карту, отпустил — скрылась ---
  let pressTimer = null;
  let startX = 0, startY = 0;
  let suppressClick = false;

  function cancelPress() {
    clearTimeout(pressTimer);
    pressTimer = null;
  }

  document.addEventListener('touchstart', (e) => {
    const img = cardImgFrom(e.target);
    if (!img || e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    cancelPress();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      centered = true;
      suppressClick = true; // это был просмотр, а не тап по карте
      show(img);
      if (navigator.vibrate) navigator.vibrate(15);
    }, 450);
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!pressTimer) return;
    const t = e.touches[0];
    if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) cancelPress();
  }, { passive: true });

  function endTouch() {
    cancelPress();
    if (centered) {
      centered = false;
      hide();
      // Не все браузеры шлют click после долгого нажатия — не глушим следующий настоящий тап
      setTimeout(() => { suppressClick = false; }, 400);
    }
  }
  document.addEventListener('touchend', endTouch);
  document.addEventListener('touchcancel', endTouch);

  // После долгого нажатия браузер всё равно шлёт click — гасим его, чтобы карта не разыгралась
  document.addEventListener('click', (e) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  // Без системного меню «Сохранить картинку» на долгом нажатии
  document.addEventListener('contextmenu', (e) => {
    if (cardImgFrom(e.target)) e.preventDefault();
  });
})();
