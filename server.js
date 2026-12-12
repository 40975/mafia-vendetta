// Подключаем всё необходимое
const express = require('express');
const axios = require('axios');
const http = require('http');
const { Server } = require('socket.io');
require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const { simulateDiceThrow } = require('./dice-physics');
const accounts = require('./accounts');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Берём ключи Discord из .env файла
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const REDIRECT_URI = process.env.REDIRECT_URI || 'http://localhost:3000/callback';

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.warn('⚠️  DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET не заданы!');
  console.warn('⚠️  Создай файл .env рядом с server.js (смотри .env.example) и перезапусти сервер.');
  console.warn('⚠️  Вход через Discord работать не будет, но вход по почте и быстрая игра с ботами — будут.');
}

// Ключи Google из .env (Google Cloud Console → APIs & Services → Credentials → OAuth client ID)
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/callback/google';

if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  console.warn('⚠️  GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET не заданы — вход через Google работать не будет.');
}

// Хранилища (аккаунты и сессии входа — в accounts.js)
const rooms = {};

// === Персонажи (действуют автоматически, карта не тратится) ===
const CHARACTERS = [
  { id: 'tomas-morelo',    name: 'Томас Морело',        ability: 'Если против вас используют карту кража или конфискация, вы сами выбираете, какую карту отдать.' },
  { id: 'white-ross',      name: 'Белый Росс',          ability: 'Может играть карту кража как выстрел или мимо.' },
  { id: 'living-joe',      name: 'Живущий Джо',         ability: 'Бросайте кубик в начале каждого своего хода – если выпадет 6, добавьте 1 здоровье.' },
  { id: 'louie-usurer',    name: 'Луи Ростовщик',     ability: 'В начале каждого хода бросьте кубик. Если выпадет 5 или 6, возьмите 1 монету.' },
  { id: 'jackie-oldman',   name: 'Джеки Старик',      ability: 'Когда против вас используют карту выстрел, можете сбросить две любые карты с руки, чтобы избежать его.' },
  { id: 'mad-dog',         name: 'Бешеный Пес',       ability: 'Каждый раз, когда вы играете выстрел, все игроки в зоне поражения (кроме цели) бросают кубик. Каждый, кто выкинет 1, теряет 1 жизнь (можно защититься мимо или засадой).' },
  { id: 'gentle-don',      name: 'Мягкий Дон',          ability: 'Все игроки находятся для вас на расстоянии на 1 ближе обычного.' },
  { id: 'little-flemmy',   name: 'Малый Флемми',        ability: 'Один раз за свой ход, вы можете сыграть выстрел особым образом: он наносит 1 вред всем, у кого нет автомобиля (можно защититься мимо или засадой).' },
  { id: 'lucky-charlie',   name: 'Счастливчик Чарли', ability: 'Каждый раз, когда теряете здоровье, берите две карты из основного колоды.' },
  { id: 'nicky-king',      name: 'Никки Король',      ability: 'Если вы используете карту выстрел, бросьте кубик. Если выпадет 5 или 6, противник теряет 1 здоровье дополнительно.' },
  { id: 'marco-marino',    name: 'Марко Марино',        ability: 'Когда против вас используют карту выстрел, бросьте кубик. Если выпало 5 или 6, здоровье не вычитается.' },
  { id: 'tony-fox',        name: 'Тони Лис',            ability: 'Если в свой ход вы не сыграли ни одной карты с руки, возьмите в конце хода еще 2 карты.' },
  { id: 'capo-corrado',    name: 'Капо Коррадо',        ability: 'Находится от других игроков на 1 дальше обычного.' }
];

// === Оружие: дальность и лимит выстрелов за ход (по книжке правил) ===
const WEAPONS = {
  'pistolet':         { range: 2, maxShots: 1 },
  'pistolet-avtomat': { range: 1, maxShots: Infinity },
  'poluavtomat':      { range: 2, maxShots: 2 },
  'drobovik':         { range: 1, maxShots: 2 },
  'vintovka':         { range: 3, maxShots: 1 },
  'pulemet':          { range: 4, maxShots: 1 },
  'avtomat':          { range: 5, maxShots: 1 },
};

// === Куда кладётся карта инвентаря ===
const EQUIP_SLOTS = {
  'avtomobil': 'car', 'avtomobil2a': 'car', 'avtomobil2b': 'car',
  'kazino': 'casino', 'zasada': 'zasada',
  'pistolet': 'weapon', 'drobovik': 'weapon', 'pistolet-avtomat': 'weapon',
  'avtomat': 'weapon', 'poluavtomat': 'weapon', 'vintovka': 'weapon', 'pulemet': 'weapon',
};

const SLOT_NAMES = { weapon: 'оружие', car: 'автомобиль', casino: 'казино', zasada: 'засада' };

const SKILL_COST = 3;    // цена навыка / одного сердца в монетах
const MAX_COINS = 3;     // лимит монет у игрока
const MAX_INVENTORY = 3; // лимит карт инвентаря на планшете

function equipmentCount(eq) {
  if (!eq) return 0;
  return ['weapon', 'car', 'casino', 'zasada'].filter(s => eq[s]).length;
}

// Начислить монеты с учётом лимита; возвращает сколько реально начислено
function addCoins(stats, amount) {
  const before = stats.coins;
  stats.coins = Math.min(MAX_COINS, stats.coins + amount);
  return stats.coins - before;
}
const DEFENSE_TIMEOUT = 15000; // время на решение «потратить карту?»
const DISCARD_TIMEOUT = 30000; // время на выбор лишних карт для сброса в конце хода
const DICE_TIMEOUT = 15000;    // время, чтобы бросить кубик самому (потом бросится автоматически)
const DICE_RESULT_MS = 1100;   // после того как кубик лёг, результат виден столько, прежде чем игра продолжится
const DICE_MAX_SPEED = 6;      // предел скорости броска (в долях стола в секунду)
const BOT_DICE_DELAY = 900;    // пауза перед броском бота

const ROLE_NAMES = { sheriff: 'Шериф', mafia: 'Мафия', detective: 'Детектив', renegade: 'Отступник' };

// Ценность карт (для Томаса Морело — он отдаёт наименее ценную)
const CARD_VALUE = {
  'kush': 1, 'perestrelka': 2, 'vzryv': 3, 'vystrel': 4,
  'mimo': 6, 'tuz': 6, 'bar': 5,
  'vorovstvo': 7, 'konfiskaciya': 7,
  'zasada': 9, 'kazino': 9, 'avtomobil': 10, 'avtomobil2a': 10, 'avtomobil2b': 10,
  'pistolet': 12, 'drobovik': 13, 'pistolet-avtomat': 14, 'poluavtomat': 14,
  'vintovka': 15, 'pulemet': 16, 'avtomat': 16,
};

const BOT_NAMES = ['Сэм Кольт', 'Гремучий Джо', 'Роза', 'Бутч Кэссиди', 'Док Холидей', 'Молли', 'Фрэнк Джеймс', 'Лоло'];

// Отдаём HTML страницу
app.use(express.static('public'));
app.use(express.json({ limit: '10kb' }));
// three.js для 3D-кубика — прямо из установленного пакета
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three', 'build')));

// ====================================
// Discord OAuth: вход
// ====================================
app.get('/login', (req, res) => {
  if (!CLIENT_ID) {
    return res.status(500).send('Ошибка сервера: не настроен DISCORD_CLIENT_ID. Заполни файл .env (смотри .env.example) и перезапусти сервер.');
  }
  const discordLoginUrl = 'https://discord.com/api/oauth2/authorize'
    + '?client_id=' + CLIENT_ID
    + '&redirect_uri=' + encodeURIComponent(REDIRECT_URI)
    + '&response_type=code'
    + '&scope=identify';

  res.redirect(discordLoginUrl);
});

// ====================================
// Discord OAuth: возврат
// ====================================
app.get('/callback', async (req, res) => {
  const code = req.query.code;
  if (!code) return res.send('Ошибка: Discord не дал код авторизации');

  try {
    const tokenResponse = await axios.post(
      'https://discord.com/api/oauth2/token',
      new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: REDIRECT_URI,
      }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );

    const accessToken = tokenResponse.data.access_token;

    const userResponse = await axios.get('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    const discordUser = userResponse.data;
    const user = {
      id: discordUser.id,
      username: discordUser.username,
      displayName: discordUser.global_name || discordUser.username,
      avatar: discordUser.avatar
        ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png`
        : `https://cdn.discordapp.com/embed/avatars/0.png`,
    };
    const sessionId = accounts.createSession(user);

    console.log(`Игрок вошёл (Discord): ${user.displayName}`);
    res.redirect('/?session=' + sessionId);

  } catch (error) {
    console.error('Ошибка авторизации:', error.response?.data || error.message);
    res.send('Ошибка при входе через Discord.');
  }
});

// ====================================
// Google OAuth: вход и возврат
// ====================================
// state — случайная метка запроса: Google возвращает её обратно, и мы принимаем
// только свои метки (защита от подделанного входа). Метка живёт 10 минут.
const googleStates = new Map();

app.get('/login/google', (req, res) => {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    return res.status(500).send('Вход через Google не настроен: впиши GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET в файл .env и перезапусти сервер.');
  }
  const state = crypto.randomBytes(16).toString('hex');
  googleStates.set(state, Date.now() + 10 * 60 * 1000);
  for (const [s, exp] of googleStates) if (exp < Date.now()) googleStates.delete(s);

  const url = 'https://accounts.google.com/o/oauth2/v2/auth'
    + '?client_id=' + encodeURIComponent(GOOGLE_CLIENT_ID)
    + '&redirect_uri=' + encodeURIComponent(GOOGLE_REDIRECT_URI)
    + '&response_type=code'
    + '&scope=' + encodeURIComponent('openid email profile')
    + '&state=' + state
    + '&prompt=select_account';
  res.redirect(url);
});

app.get('/callback/google', async (req, res) => {
  const { code, state } = req.query;
  const exp = state && googleStates.get(state);
  if (!exp || exp < Date.now()) return res.redirect('/?authError=' + encodeURIComponent('Вход через Google устарел — попробуйте ещё раз'));
  googleStates.delete(state);
  if (!code) return res.redirect('/?authError=' + encodeURIComponent('Вход через Google отменён'));

  try {
    const tokenResponse = await axios.post(
      'https://oauth2.googleapis.com/token',
      new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code: String(code),
        redirect_uri: GOOGLE_REDIRECT_URI,
      }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );

    const info = (await axios.get('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenResponse.data.access_token}` },
    })).data;

    const name = String(info.name || (info.email || 'Игрок').split('@')[0]).slice(0, 30);
    const user = {
      id: 'google_' + info.sub,
      username: (info.email || name).split('@')[0],
      displayName: name,
      avatar: info.picture || accounts.letterAvatar(name),
    };
    const sessionId = accounts.createSession(user);
    console.log(`Игрок вошёл (Google): ${user.displayName}`);
    res.redirect('/?session=' + sessionId);
  } catch (error) {
    console.error('Ошибка входа через Google:', error.response?.data || error.message);
    res.redirect('/?authError=' + encodeURIComponent('Не удалось войти через Google'));
  }
});

// ====================================
// Регистрация и вход по почте и паролю
// ====================================
function clientKey(req, email) {
  return (req.ip || 'ip') + '|' + String(email || '').trim().toLowerCase();
}

app.post('/api/register', (req, res) => {
  const { email, password, displayName } = req.body || {};
  if (accounts.tooManyAttempts(clientKey(req, ''))) {
    return res.status(429).json({ error: 'Слишком много попыток — подождите 10 минут' });
  }
  const result = accounts.register(email, password, displayName);
  if (result.error) {
    accounts.noteFailedAttempt(clientKey(req, ''));
    return res.status(400).json({ error: result.error });
  }
  console.log(`Новый аккаунт: ${result.user.displayName}`);
  res.json({ session: accounts.createSession(result.user) });
});

app.post('/api/login', (req, res) => {
  const { email, password } = req.body || {};
  const key = clientKey(req, email);
  if (accounts.tooManyAttempts(key)) {
    return res.status(429).json({ error: 'Слишком много попыток — подождите 10 минут' });
  }
  const result = accounts.login(email, password);
  if (result.error) {
    accounts.noteFailedAttempt(key);
    return res.status(401).json({ error: result.error });
  }
  console.log(`Игрок вошёл (почта): ${result.user.displayName}`);
  res.json({ session: accounts.createSession(result.user) });
});

app.post('/api/logout', (req, res) => {
  accounts.endSession((req.body || {}).session);
  res.json({ ok: true });
});

// Какие способы входа настроены на сервере — экран входа прячет ненастроенные
app.get('/api/auth-config', (req, res) => {
  res.json({
    discord: !!(CLIENT_ID && CLIENT_SECRET),
    google: !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
  });
});

// ====================================
// API: данные игрока по sessionId
// ====================================
app.get('/api/me', (req, res) => {
  const user = accounts.getSessionUser(req.query.session);
  if (!user) {
    return res.json({ loggedIn: false });
  }
  res.json({ loggedIn: true, user });
});

// ====================================
// Socket.IO — реальное время
// ====================================
io.on('connection', (socket) => {
  console.log('Подключился:', socket.id);

  // Создать комнату
  socket.on('createRoom', ({ user }) => {
    const code = generateRoomCode();
    rooms[code] = {
      code: code,
      hostId: user.id,
      players: [user],
      autoStart: false, // авто-старт только у быстрой игры
    };

    socket.join(code);
    socket.data.roomCode = code;
    socket.data.user = user;

    console.log(`Создана комната ${code} игроком ${user.displayName}`);
    socket.emit('roomCreated', rooms[code]);
  });

  // Быстрая игра: комната с ботами, авто-старт
  socket.on('quickGame', ({ user }) => {
    if (!user) return;
    if (socket.data.roomCode) leaveCurrentRoom(socket);

    const code = generateRoomCode();
    const room = {
      code: code,
      hostId: user.id,
      players: [user],
      bots: [],
      autoStart: true,
    };
    rooms[code] = room;

    // Добавляем ботов до 5 игроков
    for (let i = 0; i < 4; i++) {
      addBotToRoom(room);
    }

    socket.join(code);
    socket.data.roomCode = code;
    socket.data.user = user;

    console.log(`Быстрая игра: комната ${code}, ${user.displayName} + 4 бота`);
    socket.emit('roomCreated', room);

    // Авто-старт через 2 секунды
    setTimeout(() => {
      if (rooms[code] && !rooms[code].gameStarted) initiateGame(code);
    }, 2000);
  });

  // Хост добавляет бота в обычную комнату
  socket.on('addBot', () => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code]) return;

    const room = rooms[code];
    if (room.gameStarted) return;
    // user мог не сохраниться (пере-подключение) — восстанавливаем по roomCode
    if (!user) {
      user = room.players.find(p => !p.isBot) || null;
      if (user) socket.data.user = user;
    }
    if (!user || room.hostId !== user.id) return;
    if (room.players.length >= 8) return;

    addBotToRoom(room);
    io.to(code).emit('roomUpdate', room);
  });

  // Хост убирает бота из комнаты
  socket.on('removeBot', ({ botId }) => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code] || !user) return;

    const room = rooms[code];
    if (room.gameStarted) return;
    if (room.hostId !== user.id) return;

    const idx = room.players.findIndex(p => p.id === botId && p.isBot);
    if (idx === -1) return;
    room.players.splice(idx, 1);
    if (room.bots) room.bots = room.bots.filter(id => id !== botId);
    io.to(code).emit('roomUpdate', room);
  });

  // Присоединиться к комнате
  socket.on('joinRoom', ({ code, user }) => {
    const room = rooms[code];
    if (!room) {
      socket.emit('joinError', 'Комната с таким кодом не найдена');
      return;
    }
    if (room.gameStarted) {
      socket.emit('joinError', 'Игра в этой комнате уже началась');
      return;
    }

    if (!room.players.find(p => p.id === user.id)) {
      room.players.push(user);
    }

    socket.join(code);
    socket.data.roomCode = code;
    socket.data.user = user;

    console.log(`${user.displayName} зашёл в комнату ${code}`);
    io.to(code).emit('roomUpdate', room);
  });

  // Выйти из комнаты
  socket.on('leaveRoom', () => {
    leaveCurrentRoom(socket);
  });

  // Отключение
  socket.on('disconnect', () => {
    console.log('Отключился:', socket.id);
    leaveCurrentRoom(socket);
  });

  socket.on('startGame', () => {
    const code = socket.data.roomCode;
    if (!code || !rooms[code]) return;

    const room = rooms[code];
    if (room.hostId !== socket.data.user.id) return;
    if (room.gameStarted) return;

    // Минимум 4 игрока для старта (боты считаются)
    if (room.players.length < 4) {
      socket.emit('playError', `Для старта нужно минимум 4 игрока (сейчас ${room.players.length}). Добавь ботов!`);
      return;
    }

    initiateGame(code);
  });

  socket.on('pickRole', ({ cardId }) => {
    const user = socket.data.user;
    const code = socket.data.roomCode;
    if (!code || !user) return;
    pickRoleFor(code, user.id, cardId);
  });

  socket.on('pickCharacter', ({ index }) => {
    const user = socket.data.user;
    const code = socket.data.roomCode;
    if (!code || !user) return;
    pickCharacterFor(code, user.id, index);
  });

  // === ИГРОВОЙ ЦИКЛ ===
  socket.on('getMyHand', () => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code] || !user) return;
    const room = rooms[code];
    if (room.playerHands && room.playerHands[user.id]) {
      socket.emit('myHand', room.playerHands[user.id]);
    }
  });

  socket.on('playCard', ({ cardUid, targetId, mode, equipSlot }) => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !user) return;

    const result = playCardFromHand(code, user.id, cardUid, targetId, mode, equipSlot);
    if (!result.ok) {
      socket.emit('playError', result.error);
    }
  });

  // Ответ на диалог защиты («потратить карту?»)
  socket.on('defenseResponse', (data) => {
    const user = socket.data.user;
    const code = socket.data.roomCode;
    if (!code || !user) return;
    handleDefenseResponse(code, user.id, data || {});
  });

  // Купить карту навыка со стола за монеты
  socket.on('buySkill', ({ uid }) => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !user) return;

    const result = buySkillFor(code, user.id, uid);
    if (!result.ok) {
      socket.emit('playError', result.error);
    }
  });

  // Обменять 3 монеты на 1 сердце
  socket.on('buyHeart', () => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !user) return;

    const result = buyHeartFor(code, user.id);
    if (!result.ok) {
      socket.emit('playError', result.error);
    }
  });

  socket.on('endMyTurn', () => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code] || !user) return;

    const room = rooms[code];
    if (room.gameOver) return;
    if (roomBusy(room)) return; // ждём решения по защите, броска кубика или выбора сброса
    if (!room.players[room.turnIndex] || room.players[room.turnIndex].id !== user.id) return;

    endTurn(code);
  });

  // Игрок держит кубик и водит им — показываем это всем остальным вживую
  socket.on('diceDrag', (d) => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code] || !user || !d) return;

    const pending = rooms[code].pendingDice;
    if (!pending || pending.playerId !== user.id) return;
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
    const q = Array.isArray(d.q) && d.q.length === 4 ? d.q.map(num) : [0, 0, 0, 1];
    socket.to(code).volatile.emit('diceDrag', {
      playerId: user.id,
      x: Math.min(1, Math.max(0, num(d.x))),
      y: Math.min(1, Math.max(0, num(d.y))),
      aspect: Math.min(2.6, Math.max(0.4, num(d.aspect) || 1.6)),
      q
    });
  });

  // Игрок сам швырнул кубик по полю: откуда и с какой скоростью
  socket.on('throwDice', (throwData) => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code] || !user) return;

    const pending = rooms[code].pendingDice;
    if (pending && pending.playerId === user.id) pending.roll(throwData || null);
  });

  // Игрок выбрал, какие лишние карты сбросить в конце хода
  socket.on('discardChoice', ({ uids } = {}) => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code] || !user) return;

    const room = rooms[code];
    if (!room.pendingDiscard || room.pendingDiscard.playerId !== user.id) return;
    resolveDiscard(code, Array.isArray(uids) ? uids : null);
  });

  // Сброс карты инвентаря с планшета (только в свой ход)
  socket.on('discardEquipment', ({ slot }) => {
    const code = socket.data.roomCode;
    const user = socket.data.user;
    if (!code || !rooms[code] || !user) return;

    const room = rooms[code];
    if (!room.gameStarted || room.gameOver) return;
    if (roomBusy(room)) return;
    if (!room.players[room.turnIndex] || room.players[room.turnIndex].id !== user.id) return;
    if (!['weapon', 'car', 'casino', 'zasada'].includes(slot)) return;

    const eq = room.equipment[user.id];
    if (!eq || !eq[slot]) return;

    const player = room.players.find(p => p.id === user.id);
    const card = eq[slot];
    eq[slot] = null;
    room.discardPile.push(card);
    addToLog(code, `${player.displayName} сбрасывает ${SLOT_NAMES[slot]}: ${card.name}`);
    broadcastEquipment(code);
    socket.emit('discardEquipOk', { slot });
  });
});

// ====================================
// Вспомогательные функции
// ====================================

function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
}

function buildRolesDeck(playersCount) {
  const setup = {
    4: ['sheriff', 'renegade', 'mafia', 'mafia'],
    5: ['sheriff', 'renegade', 'detective', 'mafia', 'mafia'],
    6: ['sheriff', 'renegade', 'detective', 'mafia', 'mafia', 'mafia'],
    7: ['sheriff', 'renegade', 'detective', 'detective', 'mafia', 'mafia', 'mafia'],
    8: ['sheriff', 'renegade', 'detective', 'detective', 'mafia', 'mafia', 'mafia', 'mafia'],
  };
  const roles = setup[playersCount] || setup[4];
  return roles.map((type, i) => ({
    id: 'role_' + i,
    type: type
  }));
}

function leaveCurrentRoom(socket) {
  const code = socket.data.roomCode;
  const user = socket.data.user;
  if (!code || !rooms[code] || !user) return;

  const room = rooms[code];

  // Если игрок сейчас решает защиту — отменяем (засчитывается как отказ), иначе цепочка зависнет
  if (room.pendingDefense && room.pendingDefense.defenderId === user.id) {
    clearTimeout(room.pendingDefense.timeout);
    const resolve = room.pendingDefense.resolve;
    room.pendingDefense = null;
    if (resolve) resolve(null);
  }

  // Если игрок сейчас должен бросить кубик — кубик бросается за него, иначе цепочка зависнет
  if (room.pendingDice && room.pendingDice.playerId === user.id) {
    room.pendingDice.roll(null);
  }

  if (room.gameStarted && !room.gameOver) {
    // Игра идёт — игрок "погибает", но остаётся в списке, чтобы не ломать порядок ходов
    if (room.playerStats && room.playerStats[user.id] && room.playerStats[user.id].hearts > 0) {
      addToLog(code, `${user.displayName} покинул игру`);
      room.playerStats[user.id].hearts = 0;
      handleDeath(code, user.id, null);
      io.to(code).emit('statsUpdate', { playerStats: room.playerStats });
      // Если был его ход — передаём дальше
      if (room.pendingDiscard && room.pendingDiscard.playerId === user.id) {
        resolveDiscard(code, null);
      } else if (room.players[room.turnIndex] && room.players[room.turnIndex].id === user.id) {
        endTurnWhenFree(code, user.id);
      } else {
        checkWinCondition(code);
      }
    }
  } else if (!room.gameStarted) {
    room.players = room.players.filter(p => p.id !== user.id);
    // Если ушёл хост — хостом становится первый оставшийся
    if (room.hostId === user.id && room.players.length > 0) {
      room.hostId = room.players[0].id;
    }
  }

  socket.leave(code);
  socket.data.roomCode = null;

  const humansLeft = room.players.filter(p => !p.isBot).length;
  const stillInGame = room.gameStarted && !room.gameOver;

  if ((!stillInGame && room.players.length === 0) || (room.bots && humansLeft === 0)) {
    delete rooms[code];
    console.log(`Комната ${code} удалена`);
  } else if (!stillInGame) {
    io.to(code).emit('roomUpdate', room);
  }
}

function addBotToRoom(room) {
  if (!room.bots) room.bots = [];
  const usedNames = room.players.map(p => p.displayName);
  const freeNames = BOT_NAMES.filter(n => !usedNames.includes(n));
  const name = freeNames.length > 0
    ? freeNames[Math.floor(Math.random() * freeNames.length)]
    : 'Бот ' + Math.floor(Math.random() * 1000);
  const bot = {
    id: 'bot_' + Math.random().toString(36).substring(2),
    username: name,
    displayName: name,
    avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(name)}`,
    isBot: true,
  };
  room.players.push(bot);
  room.bots.push(bot.id);
  return bot;
}

function generateRoomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
  } while (rooms[code]);
  return code;
}

function isBot(room, playerId) {
  const p = room.players.find(pl => pl.id === playerId);
  return p ? !!p.isBot : false;
}

// ====================================
// Старт игры и выбор ролей/персонажей
// ====================================

function initiateGame(code) {
  const room = rooms[code];
  if (!room || room.gameStarted) return;

  room.gameStarted = true;

  const rolesDeck = buildRolesDeck(room.players.length);
  shuffle(rolesDeck);

  room.rolesAvailable = rolesDeck;
  room.playerRoles = {};

  console.log(`Игра началась в комнате ${code}, ролей: ${rolesDeck.length}`);
  io.to(code).emit('gameStarted', {
    players: room.players,
    hostId: room.hostId,
    rolesAvailable: rolesDeck
  });

  // Боты выбирают роли с небольшой задержкой
  scheduleBotPicks(code, 'role');
}

function pickRoleFor(code, userId, cardId) {
  const room = rooms[code];
  if (!room || room.gameOver) return;

  if (room.playerRoles[userId]) return;

  const cardIndex = room.rolesAvailable.findIndex(c => c.id === cardId);
  if (cardIndex === -1) return;

  const card = room.rolesAvailable.splice(cardIndex, 1)[0];
  room.playerRoles[userId] = card;

  const player = room.players.find(p => p.id === userId);
  console.log(`${player ? player.displayName : userId} взял роль: ${card.type}`);

  const socketId = getSocketIdByUserId(userId, code);
  if (socketId) io.to(socketId).emit('yourRole', card);

  const publicRoles = {};
  for (const playerId in room.playerRoles) {
    const role = room.playerRoles[playerId];
    publicRoles[playerId] = {
      hasRole: true,
      type: role.type === 'sheriff' ? 'sheriff' : null
    };
  }

  io.to(code).emit('rolesUpdate', {
    rolesAvailable: room.rolesAvailable,
    publicRoles: publicRoles
  });

  const allPicked = room.players.every(p => room.playerRoles[p.id]);
  if (allPicked) {
    console.log(`Все игроки выбрали роли в комнате ${code}`);
    startAfterRoles(code);
  }
}

function pickCharacterFor(code, userId, index) {
  const room = rooms[code];
  if (!room || room.gameOver) return;

  if (room.playerCharacters[userId]) return;
  if (!room.charactersAvailable || index < 0 || index >= room.charactersAvailable.length) return;

  const picked = room.charactersAvailable.splice(index, 1)[0];
  const character = CHARACTERS.find(c => c.id === picked.id);
  if (!character) return;

  room.playerCharacters[userId] = character;
  const player = room.players.find(p => p.id === userId);
  console.log(`${player ? player.displayName : userId} взял персонажа: ${character.name}`);

  const publicCharacters = {};
  for (const pid in room.playerCharacters) {
    publicCharacters[pid] = room.playerCharacters[pid];
  }

  io.to(code).emit('charactersUpdate', {
    remaining: room.charactersAvailable.length,
    publicCharacters: publicCharacters,
    takenIndex: index
  });

  const allPicked = room.players.every(p => room.playerCharacters[p.id]);
  if (allPicked) {
    console.log(`Все игроки выбрали персонажей в комнате ${code}`);
    room.charactersAvailable = [];
    io.to(code).emit('charactersFinalized');
    startAfterCharacters(code);
  }
}

function startAfterRoles(code) {
  const room = rooms[code];
  if (!room) return;

  room.playerStats = {};
  for (const player of room.players) {
    const role = room.playerRoles[player.id];
    const isSheriff = role && role.type === 'sheriff';
    const maxHearts = isSheriff ? 5 : 4;
    room.playerStats[player.id] = {
      hearts: maxHearts,
      maxHearts: maxHearts,
      coins: 0
    };
  }

  io.to(code).emit('statsUpdate', { playerStats: room.playerStats });

  const charactersDeck = CHARACTERS.map((c, i) => ({ id: c.id }));
  shuffle(charactersDeck);

  room.charactersAvailable = charactersDeck;
  room.playerCharacters = {};

  console.log(`Раздаём персонажей в комнате ${code} (${charactersDeck.length} карт)`);
  io.to(code).emit('charactersAvailable', { count: charactersDeck.length });

  // Боты выбирают персонажей
  scheduleBotPicks(code, 'character');
}

const MAIN_DECK_SETUP = [
  { id: 'vystrel',           name: 'Выстрел',           type: 'action',    count: 17 },
  { id: 'mimo',              name: 'Мимо',              type: 'action',    count: 7 },
  { id: 'bar',               name: 'Бар',               type: 'action',    count: 6 },
  { id: 'tuz',               name: 'Туз в рукаве',      type: 'action',    count: 5 },
  { id: 'vorovstvo',         name: 'Воровство',         type: 'action',    count: 5 },
  { id: 'konfiskaciya',      name: 'Конфискация',       type: 'action',    count: 5 },
  { id: 'kush',              name: 'Куш',               type: 'action',    count: 5 },
  { id: 'perestrelka',       name: 'Перестрелка',       type: 'action',    count: 3 },
  { id: 'vzryv',             name: 'Взрыв',             type: 'action',    count: 3 },
  { id: 'kazino',            name: 'Казино',            type: 'inventory', count: 4 },
  { id: 'zasada',            name: 'Засада',            type: 'inventory', count: 4 },
  { id: 'avtomobil',         name: 'Автомобиль',        type: 'inventory', count: 1 },
  { id: 'avtomobil2a',       name: 'Автомобиль x2',     type: 'inventory', count: 2 },
  { id: 'avtomobil2b',       name: 'Автомобиль x2',     type: 'inventory', count: 2 },
  { id: 'pistolet',          name: 'Пистолет',          type: 'inventory', count: 4 },
  { id: 'pistolet-avtomat',  name: 'Пистолет-автомат',  type: 'inventory', count: 2 },
  { id: 'poluavtomat',       name: 'Полуавтомат',       type: 'inventory', count: 1 },
  { id: 'pulemet',           name: 'Пулемёт',           type: 'inventory', count: 1 },
  { id: 'drobovik',          name: 'Дробовик',          type: 'inventory', count: 1 },
  { id: 'vintovka',          name: 'Винтовка',          type: 'inventory', count: 2 },
  { id: 'avtomat',           name: 'Автомат',           type: 'inventory', count: 1 }
];

const SKILLS_DECK = [
  { id: 'strelba-obeih-ruk', name: 'Стрельба из обеих рук', ability: 'Чтобы защититься от вашего выстрела, нужно два мимо.' },
  { id: 'muzykant',          name: 'Музыкант',              ability: 'Можете сбросить две любые карты, чтобы перевести выстрел, направленный на вас, на любого другого игрока.' },
  { id: 'fortuna',           name: 'Фортуна',               ability: 'Бросая кубик, всегда бросаете его два раза и выбираете лучший результат.' },
  { id: 'inkognito',         name: 'Инкогнито',             ability: 'На вас не действуют характеристики персонажей других игроков.' },
  { id: 'skrytnyj',          name: 'Скрытный',              ability: 'С помощью воровства можете отбирать по две карты у соперников.' },
  { id: 'master-zasady',     name: 'Мастер засады',         ability: 'Если у вас есть укрытие, каждый раз, когда вам причиняют вред, можете сделать ответный выстрел.' },
  { id: 'ostroe-obonyanie',  name: 'Острое обоняние',       ability: 'От ваших выстрелов нельзя защититься засадой.' },
  { id: 'myuzik-holl',       name: 'Мюзик-холл',            ability: 'Вы можете играть выстрел как бар и наоборот.' },
  { id: 'igrok',             name: 'Игрок',                 ability: 'Если у вас есть казино, оно приносит две монеты каждый ход вместо одной.' },
  { id: 'lovkij',            name: 'Ловкий',                ability: 'Если у вас не осталось жизней, сбросьте эту карту и добавьте себе 2 жизни.' }
];

function buildMainDeck() {
  const deck = [];
  let uid = 0;
  for (const card of MAIN_DECK_SETUP) {
    for (let i = 0; i < card.count; i++) {
      deck.push({ uid: 'main_' + (uid++), id: card.id, name: card.name, type: card.type });
    }
  }
  return deck;
}

function buildSkillsDeck() {
  return SKILLS_DECK.map((c, i) => ({ uid: 'skill_' + i, ...c }));
}

function startAfterCharacters(code) {
  const room = rooms[code];
  if (!room) return;

  room.mainDeck = buildMainDeck();
  shuffle(room.mainDeck);

  room.skillsDeck = buildSkillsDeck();
  shuffle(room.skillsDeck);

  room.skillsOnTable = [];
  for (let i = 0; i < 3; i++) {
    if (room.skillsDeck.length > 0) {
      room.skillsOnTable.push(room.skillsDeck.shift());
    }
  }

  // Инвентарь и навыки игроков
  room.equipment = {};
  room.playerSkills = {};
  for (const p of room.players) {
    room.equipment[p.id] = { weapon: null, car: null, casino: null, zasada: null };
    room.playerSkills[p.id] = [];
  }

  console.log(`Колоды в комнате ${code}: основная ${room.mainDeck.length}, навыки в колоде ${room.skillsDeck.length}, на столе ${room.skillsOnTable.length}`);

  emitDecksState(code);
  broadcastEquipment(code);

  // === ЗАПУСКАЕМ ИГРОВОЙ ЦИКЛ ===
  startGameLoop(code);
}

function emitDecksState(code) {
  const room = rooms[code];
  if (!room) return;
  io.to(code).emit('decksReady', {
    mainCount: room.mainDeck.length,
    skillsCount: room.skillsDeck.length,
    skillsOnTable: room.skillsOnTable,
    skillCost: SKILL_COST
  });
}

function broadcastEquipment(code) {
  const room = rooms[code];
  if (!room) return;
  io.to(code).emit('equipmentUpdate', {
    equipment: room.equipment,
    playerSkills: room.playerSkills
  });
}

// ====================================
// ИГРОВОЙ ЦИКЛ
// ====================================

function startGameLoop(code) {
  const room = rooms[code];
  room.playerHands = {};
  room.discardPile = [];
  room.gameLog = [];
  room.currentPhase = 'draw';
  room.gameOver = false;
  room.pendingDefense = null;
  if (room.pendingDiscard) clearTimeout(room.pendingDiscard.timeout);
  room.pendingDiscard = null;
  if (room.pendingDice) clearTimeout(room.pendingDice.timeout);
  room.pendingDice = null;

  // Начальная раздача: шериф 5, остальные 4
  for (const p of room.players) {
    room.playerHands[p.id] = [];
    const role = room.playerRoles[p.id];
    const count = (role && role.type === 'sheriff') ? 5 : 4;
    drawCards(code, p.id, count);
  }

  // Первым ходит шериф
  const sheriffIndex = room.players.findIndex(p => {
    const r = room.playerRoles[p.id];
    return r && r.type === 'sheriff';
  });
  room.turnIndex = sheriffIndex >= 0 ? sheriffIndex : 0;

  // Раздаём руки живым игрокам
  for (const p of room.players) {
    const socketId = getSocketIdByUserId(p.id, code);
    if (socketId) io.to(socketId).emit('myHand', room.playerHands[p.id]);
  }

  broadcastHandsCount(code);
  setTimeout(() => { if (rooms[code]) startTurn(code); }, 1200);
}

function drawCards(code, playerId, count) {
  const room = rooms[code];
  const hand = room.playerHands[playerId];
  for (let i = 0; i < count; i++) {
    if (room.mainDeck.length === 0) {
      if (room.discardPile.length === 0) break;
      room.mainDeck = room.discardPile;
      room.discardPile = [];
      shuffle(room.mainDeck);
    }
    if (room.mainDeck.length > 0) {
      hand.push(room.mainDeck.shift());
    }
  }
}

function sendHand(code, playerId) {
  const room = rooms[code];
  const socketId = getSocketIdByUserId(playerId, code);
  if (socketId) io.to(socketId).emit('myHand', room.playerHands[playerId]);
}

function broadcastHandsCount(code) {
  const room = rooms[code];
  const counts = {};
  for (const p of room.players) {
    counts[p.id] = room.playerHands[p.id]?.length || 0;
  }
  io.to(code).emit('handsCount', counts);
}

// ====================================
// Кубик, дистанция, общие проверки
// ====================================

function d6() {
  return Math.floor(Math.random() * 6) + 1;
}

// Что решает бросок — подсказка над кубиком
const DICE_HINTS = {
  'Живущий Джо': '6 — +1 жизнь',
  'Луи Ростовщик': '5–6 — +1 монета',
  'Марко Марино': '5–6 — выстрел не считается',
  'Засада': '1–2 — промах',
  'Никки Король': '5–6 — двойной урон',
  'Бешеный Пёс': '1 — −1 жизнь'
};

// Идёт выбор защиты, сброс карт или бросок кубика — остальные действия ждут
function roomBusy(room) {
  return !!(room.pendingDefense || room.pendingDiscard || room.pendingDice);
}

// Бросок с поля: откуда и с какой скоростью летит кубик — в долях экрана (0..1),
// чтобы у игроков с разными экранами он летел одинаково
function sanitizeThrow(t) {
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  let vx = num(t && t.vx, 0);
  let vy = num(t && t.vy, 0);
  const speed = Math.hypot(vx, vy);
  if (speed > DICE_MAX_SPEED) { vx *= DICE_MAX_SPEED / speed; vy *= DICE_MAX_SPEED / speed; }
  return {
    x: clamp(num(t && t.x, 0.5), 0.05, 0.95),
    y: clamp(num(t && t.y, 0.5), 0.05, 0.95),
    vx, vy,
    spin: clamp(num(t && t.spin, 0), -1, 1),
    h: clamp(num(t && t.h, 1.6), 0.8, 4),
    aspect: clamp(num(t && t.aspect, 1.6), 0.4, 2.6),
    q: t && Array.isArray(t.q) && t.q.length === 4 ? t.q.map(v => num(v, 0)) : null,
    auto: false
  };
}

// Бросок бота или автоброс: с края поля в сторону центра, со случайной силой
function randomThrow() {
  const fromLeft = Math.random() < 0.5;
  const x = fromLeft ? 0.15 : 0.85;
  const y = 0.3 + Math.random() * 0.4;
  const angle = (Math.random() - 0.5) * 1.2;
  const speed = 1.6 + Math.random() * 1.6;
  const dir = fromLeft ? 1 : -1;
  const toss = sanitizeThrow({
    x, y,
    vx: dir * speed * Math.cos(angle),
    vy: speed * Math.sin(angle),
    spin: Math.random() * 2 - 1
  });
  toss.auto = true; // кубик влетает сверху, а не вылетает из руки игрока
  toss.h = 3.5;
  return toss;
}

// Бросок кубика с учётом навыка «Фортуна» (два броска, лучший результат).
// Живой игрок сам хватает кубик на поле и швыряет его; бот и игрок офлайн бросают автоматически.
// Все игроки видят, как кубик катится по полю. Промис отдаёт результат, когда кубик у всех лёг.
function rollDice(code, playerId, reason) {
  return new Promise((resolve) => {
    const room = rooms[code];
    if (!room) { resolve(d6()); return; }
    const player = room.players.find(p => p.id === playerId);
    const name = player ? player.displayName : '???';
    const auto = !player || player.isBot || !getSocketIdByUserId(playerId, code);

    let rolled = false;
    const doRoll = (throwData) => {
      if (rolled) return;
      rolled = true;
      clearTimeout(pending.timeout);
      const toss = throwData ? sanitizeThrow(throwData) : randomThrow();
      // Число — та грань, что после физики оказалась сверху: всё решает сам бросок
      const sim = simulateDiceThrow(toss);
      const rolls = [sim.face];
      if (hasSkill(room, playerId, 'fortuna')) {
        // Фортуна: второй бросок — тот же замах, но рука дрогнула иначе
        rolls.push(simulateDiceThrow(toss).face);
      }
      const best = Math.max(...rolls);

      // Анимация 3D-кубика у всех игроков
      io.to(code).emit('diceRoll', {
        playerId,
        playerName: name,
        reason,
        hint: DICE_HINTS[reason] || '',
        rolls,
        result: best,
        fortuna: rolls.length > 1,
        sim
      });

      // В лог и в игру результат попадает, когда кубик у всех докатился и лёг
      setTimeout(() => {
        if (rolls.length > 1) {
          addToLog(code, `🎲 ${name} (${reason}): выпало ${rolls.join(' и ')} → берёт ${best} (Фортуна)`);
        } else {
          addToLog(code, `🎲 ${name} (${reason}): выпало ${best}`);
        }
        if (room.pendingDice === pending) room.pendingDice = null;
        resolve(best);
      }, sim.duration * 1000 + DICE_RESULT_MS);
    };

    const pending = { playerId, roll: doRoll, timeout: null };
    room.pendingDice = pending;

    io.to(code).emit('diceWaiting', {
      playerId,
      playerName: name,
      reason,
      hint: DICE_HINTS[reason] || '',
      auto,
      timeout: DICE_TIMEOUT
    });

    // Бот «берёт кубик в руку» и бросает через паузу; живой игрок — сам с поля или по таймауту
    pending.timeout = setTimeout(() => doRoll(null), auto ? BOT_DICE_DELAY : DICE_TIMEOUT);
  });
}

function alivePlayers(room) {
  return room.players.filter(p => room.playerStats[p.id] && room.playerStats[p.id].hearts > 0);
}

function getChar(room, playerId) {
  return room.playerCharacters && room.playerCharacters[playerId];
}

function hasSkill(room, playerId, skillId) {
  return (room.playerSkills && room.playerSkills[playerId] || []).some(s => s.id === skillId);
}

// Любой автомобиль даёт +1 к дистанции
function carBonus(carCard) {
  return carCard ? 1 : 0;
}

function getRange(weaponCard) {
  if (!weaponCard) return 1;
  return WEAPONS[weaponCard.id] ? WEAPONS[weaponCard.id].range : 1;
}

function getMaxShots(weaponCard) {
  if (!weaponCard) return 1;
  return WEAPONS[weaponCard.id] ? WEAPONS[weaponCard.id].maxShots : 1;
}

// Дистанция между игроками (по кругу живых) с модификаторами
function distanceBetween(room, fromId, toId) {
  const alive = alivePlayers(room);
  const i = alive.findIndex(p => p.id === fromId);
  const j = alive.findIndex(p => p.id === toId);
  if (i === -1 || j === -1) return 99;

  const n = alive.length;
  let d = Math.min((j - i + n) % n, (i - j + n) % n);

  // Автомобиль цели увеличивает дистанцию до неё
  d += carBonus(room.equipment[toId] && room.equipment[toId].car);

  // Капо Коррадо всегда на 1 дальше
  const targetChar = getChar(room, toId);
  if (targetChar && targetChar.id === 'capo-corrado') d += 1;

  // Мягкий Дон видит всех на 1 ближе (не действует на Инкогнито)
  const fromChar = getChar(room, fromId);
  if (fromChar && fromChar.id === 'gentle-don' && !hasSkill(room, toId, 'inkognito')) d -= 1;

  return Math.max(1, d);
}

function addToLog(code, message) {
  const room = rooms[code];
  if (!room) return;
  if (!room.gameLog) room.gameLog = [];
  room.gameLog.push({ time: Date.now(), message });
  io.to(code).emit('gameLog', room.gameLog.slice(-30));
}

function emitStats(code) {
  const room = rooms[code];
  io.to(code).emit('statsUpdate', { playerStats: room.playerStats });
}

// Лечение с учётом максимума
function healPlayer(code, playerId, amount) {
  const room = rooms[code];
  const stats = room.playerStats[playerId];
  const player = room.players.find(p => p.id === playerId);
  if (stats.hearts < stats.maxHearts) {
    stats.hearts = Math.min(stats.maxHearts, stats.hearts + amount);
    addToLog(code, `${player.displayName} восстанавливает здоровье (${stats.hearts}/${stats.maxHearts})`);
  } else {
    addToLog(code, `У ${player.displayName} полное здоровье`);
  }
  emitStats(code);
}

// ====================================
// Начало / конец хода
// ====================================

async function startTurn(code) {
  const room = rooms[code];
  if (!room || room.gameOver) return;

  let attempts = 0;
  while (attempts < room.players.length) {
    const player = room.players[room.turnIndex];
    if (room.playerStats[player.id].hearts > 0) break;
    room.turnIndex = (room.turnIndex + 1) % room.players.length;
    attempts++;
  }

  const player = room.players[room.turnIndex];
  const stats = room.playerStats[player.id];
  room.currentPhase = 'draw';
  const turnData = room.turnData = { shots: 0, played: 0, flemmyUsed: false };
  addToLog(code, `—— Ход игрока ${player.displayName} ——`);

  // После броска кубика проверяем, что игра и этот ход всё ещё идут
  const turnStillOn = () => rooms[code] && !room.gameOver && room.turnData === turnData;

  // --- Способности в начале хода (кубик бросает сам игрок) ---
  const char = getChar(room, player.id);
  if (char && char.id === 'living-joe' && stats.hearts < stats.maxHearts) {
    const roll = await rollDice(code, player.id, 'Живущий Джо');
    if (!turnStillOn()) return;
    if (roll === 6) {
      stats.hearts += 1;
      addToLog(code, `${player.displayName} (Живущий Джо) восстанавливает 1 жизнь (${stats.hearts}/${stats.maxHearts})`);
    }
  }
  if (char && char.id === 'louie-usurer') {
    const roll = await rollDice(code, player.id, 'Луи Ростовщик');
    if (!turnStillOn()) return;
    if (roll >= 5) {
      const gained = addCoins(stats, 1);
      addToLog(code, gained > 0
        ? `${player.displayName} (Луи Ростовщик) получает 1 монету 💰`
        : `${player.displayName} (Луи Ростовщик) не получает монету — лимит ${MAX_COINS} 💰`);
    }
  }
  // Казино приносит монеты
  const eq = room.equipment[player.id];
  if (eq && eq.casino) {
    const income = hasSkill(room, player.id, 'igrok') ? 2 : 1;
    const gained = addCoins(stats, income);
    addToLog(code, gained > 0
      ? `Казино ${player.displayName} приносит ${gained} монет(у) 💰`
      : `Казино ${player.displayName} не приносит монет — лимит ${MAX_COINS} 💰`);
  }
  emitStats(code);

  // Игрок вышел из игры, пока бросал кубик, — ход переходит дальше
  if (stats.hearts <= 0) { finishTurn(code); return; }

  // --- Добор ---
  drawCards(code, player.id, 2);
  sendHand(code, player.id);
  broadcastHandsCount(code);
  io.to(code).emit('deckUpdate', {
    mainCount: room.mainDeck.length,
    discardCount: room.discardPile.length
  });

  room.currentPhase = 'action';
  io.to(code).emit('turnStarted', {
    playerId: player.id,
    playerName: player.displayName,
    phase: 'action'
  });

  // Если ходит бот — запускаем его логику
  if (player.isBot) {
    botPlayTurn(code, player.id);
  }
}

// Завершить ход игрока, как только закончатся бросок кубика / выбор защиты
function endTurnWhenFree(code, playerId) {
  const room = rooms[code];
  if (!room || room.gameOver) return;
  if (!room.players[room.turnIndex] || room.players[room.turnIndex].id !== playerId) return;
  if (roomBusy(room) || room.currentPhase !== 'action') {
    setTimeout(() => endTurnWhenFree(code, playerId), 500);
    return;
  }
  endTurn(code);
}

function endTurn(code) {
  const room = rooms[code];
  if (!room || room.gameOver) return;
  if (roomBusy(room)) return; // идёт выбор защиты, бросок кубика или уже ждём выбор сброса
  if (room.currentPhase !== 'action') return; // ход ещё не начался (кубик в начале хода)
  const player = room.players[room.turnIndex];

  // Тони Лис: не сыграл ни одной карты — +2 карты
  const char = getChar(room, player.id);
  if (char && char.id === 'tony-fox' && room.turnData && room.turnData.played === 0) {
    drawCards(code, player.id, 2);
    addToLog(code, `${player.displayName} (Тони Лис) не сыграл ни карты и берёт ещё 2`);
  }

  // Лимит руки по правилам: не больше карт, чем осталось сердец.
  // Лишние карты игрок выбирает сам; боты и игроки офлайн сбрасывают автоматически.
  const hand = room.playerHands[player.id];
  const handLimit = Math.max(1, room.playerStats[player.id].hearts);
  const excess = hand.length - handLimit;
  const socketId = getSocketIdByUserId(player.id, code);
  if (excess > 0 && !player.isBot && socketId && room.playerStats[player.id].hearts > 0) {
    room.currentPhase = 'discard';
    room.pendingDiscard = {
      playerId: player.id,
      count: excess,
      timeout: setTimeout(() => resolveDiscard(code, null), DISCARD_TIMEOUT)
    };
    io.to(socketId).emit('discardPrompt', {
      count: excess,
      limit: handLimit,
      hand: hand,
      timeout: DISCARD_TIMEOUT
    });
    return;
  }

  if (excess > 0) discardExcess(code, player, null);
  finishTurn(code);
}

// Сбросить лишние карты: выбранные игроком (uids) или, если выбора нет, последние в руке
function discardExcess(code, player, uids) {
  const room = rooms[code];
  const hand = room.playerHands[player.id];
  const handLimit = Math.max(1, room.playerStats[player.id].hearts);
  const excess = hand.length - handLimit;
  if (excess <= 0) return;

  let toDiscard;
  const valid = Array.isArray(uids) && uids.length === excess &&
    new Set(uids).size === excess && uids.every(uid => hand.some(c => c.uid === uid));
  if (valid) {
    toDiscard = hand.filter(c => uids.includes(c.uid));
    room.playerHands[player.id] = hand.filter(c => !uids.includes(c.uid));
  } else {
    toDiscard = hand.splice(handLimit);
  }
  room.discardPile.push(...toDiscard);
  addToLog(code, `${player.displayName} сбрасывает лишние карты: ${toDiscard.map(c => c.name).join(', ')} (лимит = ${handLimit}, по числу сердец)`);
}

// Игрок выбрал карты для сброса (uids) или вышло время / игрок ушёл (null)
function resolveDiscard(code, uids) {
  const room = rooms[code];
  if (!room || !room.pendingDiscard) return;
  const pending = room.pendingDiscard;
  clearTimeout(pending.timeout);
  room.pendingDiscard = null;
  if (room.gameOver) return;

  const player = room.players.find(p => p.id === pending.playerId);
  if (!uids) addToLog(code, `${player.displayName} не выбрал карты — лишние сброшены автоматически`);
  discardExcess(code, player, uids);
  finishTurn(code);
}

// Передать ход следующему игроку
function finishTurn(code) {
  const room = rooms[code];
  const player = room.players[room.turnIndex];

  sendHand(code, player.id);
  broadcastHandsCount(code);

  room.turnIndex = (room.turnIndex + 1) % room.players.length;

  if (checkWinCondition(code)) return;
  startTurn(code);
}

function checkWinCondition(code) {
  const room = rooms[code];
  if (!room || room.gameOver) return true;
  const alive = room.players.filter(p => room.playerStats[p.id].hearts > 0);

  if (alive.length <= 1) {
    const winner = alive[0] || null;
    let message;
    if (winner) {
      const role = room.playerRoles[winner.id];
      if (role && role.type === 'renegade') {
        message = `Отступник ${winner.displayName} остался последним — Отступник победил!`;
      } else {
        message = `Победитель: ${winner.displayName}!`;
      }
    } else {
      message = 'Ничья!';
    }
    room.gameOver = true;
    io.to(code).emit('gameEnded', { winner: winner, message: message });
    return true;
  }

  const aliveRoles = alive.map(p => room.playerRoles[p.id]?.type);
  const hasSheriff = aliveRoles.includes('sheriff');
  const hasDetective = aliveRoles.includes('detective');
  const hasMafia = aliveRoles.includes('mafia');
  const hasRenegade = aliveRoles.includes('renegade');

  // По правилам мафия побеждает, когда выбыли и шериф, и детектив(ы)
  if (!hasSheriff && !hasDetective && hasMafia) {
    room.gameOver = true;
    io.to(code).emit('gameEnded', {
      winner: alive.filter(p => room.playerRoles[p.id]?.type === 'mafia'),
      message: 'Шериф и детектив выбыли из игры — Мафия победила!'
    });
    return true;
  }

  // Вся мафия и отступник выбыли → порядок взял верх
  if (!hasMafia && !hasRenegade && (hasSheriff || hasDetective)) {
    room.gameOver = true;
    io.to(code).emit('gameEnded', {
      winner: alive.filter(p => ['sheriff', 'detective'].includes(room.playerRoles[p.id]?.type)),
      message: 'Мирные жители победили!'
    });
    return true;
  }

  return false;
}

function getSocketIdByUserId(userId, code) {
  const sockets = io.sockets.adapter.rooms.get(code);
  if (!sockets) return null;
  for (const socketId of sockets) {
    const socket = io.sockets.sockets.get(socketId);
    if (socket && socket.data.user && socket.data.user.id === userId) {
      return socketId;
    }
  }
  return null;
}

// ====================================
// Урон, смерть, вскрытие роли
// ====================================

function applyDamage(code, fromId, toId, amount, source, depth) {
  const room = rooms[code];
  if (!room || room.gameOver) return;
  depth = depth || 0;

  const stats = room.playerStats[toId];
  const target = room.players.find(p => p.id === toId);
  if (!stats || stats.hearts <= 0) return;

  stats.hearts -= amount;
  addToLog(code, `${target.displayName} теряет ${amount} жизн(ь/и) (${Math.max(0, stats.hearts)}/${stats.maxHearts})`);

  // Счастливчик Чарли: потерял здоровье — берёт 2 карты.
  // Не срабатывает при нулевом уроне (Джеки Старик не наносит урона, только снимает карты)
  const char = getChar(room, toId);
  if (char && char.id === 'lucky-charlie' && amount > 0) {
    drawCards(code, toId, 2);
    addToLog(code, `${target.displayName} (Счастливчик Чарли) берёт 2 карты`);
    sendHand(code, toId);
    broadcastHandsCount(code);
  }

  // Ловкий: жизни кончились — сбрасывает навык и получает 2 жизни
  if (stats.hearts <= 0 && hasSkill(room, toId, 'lovkij')) {
    room.playerSkills[toId] = room.playerSkills[toId].filter(s => s.id !== 'lovkij');
    stats.hearts = Math.min(2, stats.maxHearts);
    addToLog(code, `${target.displayName} (Ловкий) сбрасывает навык и восстанавливает 2 жизни!`);
    broadcastEquipment(code);
  }

  if (stats.hearts <= 0) {
    handleDeath(code, toId, fromId);
  } else if (fromId && fromId !== toId && depth < 2) {
    // Мастер засады: есть укрытие (засада) — ответный выстрел обидчику
    const eq = room.equipment[toId];
    const fromStats = room.playerStats[fromId];
    if (hasSkill(room, toId, 'master-zasady') && eq && eq.zasada && fromStats && fromStats.hearts > 0) {
      addToLog(code, `${target.displayName} (Мастер засады) делает ответный выстрел!`);
      applyDamage(code, toId, fromId, 1, 'ответный выстрел', depth + 1);
    }
  }

  emitStats(code);
  checkWinCondition(code);
}

function handleDeath(code, playerId, killerId) {
  const room = rooms[code];
  const player = room.players.find(p => p.id === playerId);

  // Сброс руки и инвентаря
  const deadHand = room.playerHands[playerId] || [];
  if (deadHand.length > 0) {
    room.discardPile.push(...deadHand);
    room.playerHands[playerId] = [];
  }
  const eq = room.equipment[playerId];
  if (eq) {
    for (const slot of ['weapon', 'car', 'casino', 'zasada']) {
      if (eq[slot]) {
        room.discardPile.push(eq[slot]);
        eq[slot] = null;
      }
    }
  }

  const role = room.playerRoles[playerId];
  addToLog(code, `💀 ${player.displayName} убит! Его роль: ${ROLE_NAMES[role ? role.type : ''] || '?'}`);

  // Награды и штрафы убийце
  if (killerId && killerId !== playerId && room.playerStats[killerId] && room.playerStats[killerId].hearts > 0 && role) {
    const killerRole = room.playerRoles[killerId];
    const killerIsMafia = killerRole && killerRole.type === 'mafia';
    if (role.type === 'mafia' && !killerIsMafia) {
      // Награда только если убийца сам НЕ мафиози — иначе получение монет выдало бы его всем
      const gained = addCoins(room.playerStats[killerId], 2);
      const killer = room.players.find(p => p.id === killerId);
      addToLog(code, gained > 0
        ? `${killer.displayName} получает ${gained} монет(ы) за мафиози 💰`
        : `${killer.displayName} не получает монеты за мафиози — лимит ${MAX_COINS} 💰`);
    } else if (role.type === 'detective' && !killerIsMafia) {
      const lost = room.playerStats[killerId].coins;
      if (lost > 0) {
        room.playerStats[killerId].coins = 0;
        const killer = room.players.find(p => p.id === killerId);
        addToLog(code, `${killer.displayName} теряет все монеты (${lost}) за детектива!`);
      }
    }
  }

  // Вскрываем роль всем
  io.to(code).emit('roleRevealed', {
    playerId: playerId,
    playerName: player.displayName,
    role: role ? { type: role.type } : null
  });

  sendHand(code, playerId);
  broadcastHandsCount(code);
  broadcastEquipment(code);
}

// ====================================
// Диалоги защиты: «потратить карту?»
// ====================================

function defensePromptFor(room, defenderId, type, ctx) {
  const defender = room.players.find(p => p.id === defenderId);
  const attacker = ctx && ctx.fromId ? room.players.find(p => p.id === ctx.fromId) : null;
  const attackerName = attacker ? attacker.displayName : 'соперник';
  const hand = room.playerHands[defenderId] || [];

  if (type === 'shot') {
    const opts = [];
    const mimoCount = hand.filter(c => c.id === 'mimo').length;
    const mimoNeeded = (ctx && ctx.mimoNeeded) || 1;
    if (mimoCount >= mimoNeeded) {
      opts.push({ id: 'mimo', label: mimoNeeded > 1 ? 'Сыграть Мимо x2' : 'Сыграть Мимо', kind: 'card', cardId: 'mimo' });
    }
    // Мюзик-холл: бар как мимо... нет — только выстрел↔бар. Мимо через Белого Росса (воровство как мимо):
    if (getChar(room, defenderId)?.id === 'white-ross' && hand.some(c => c.id === 'vorovstvo')) {
      opts.push({ id: 'vorovstvoMimo', label: 'Сыграть Воровство как Мимо (Белый Росс)', kind: 'card', cardId: 'vorovstvo' });
    }
    // Навык Музыкант: перевести выстрел
    if (hasSkill(room, defenderId, 'muzykant') && hand.length >= 2) {
      const others = alivePlayers(room).filter(p => p.id !== defenderId && p.id !== (ctx && ctx.fromId));
      if (others.length > 0 && !(ctx && ctx.redirected)) {
        opts.push({
          id: 'muzykant', label: 'Музыкант: сбросить 2 карты и перевести выстрел', kind: 'muzykant',
          targets: others.map(p => ({ id: p.id, name: p.displayName, avatar: p.avatar }))
        });
      }
    }
    if (opts.length === 0) return null;
    return { kind: 'shot', title: `🔫 В вас стреляет ${attackerName}!`, options: opts };
  }

  if (type === 'theft') {
    const opts = [];
    if (hand.some(c => c.id === 'tuz')) {
      opts.push({ id: 'tuz', label: 'Сыграть Туз в рукаве (отмена)', kind: 'card', cardId: 'tuz' });
    }
    if (opts.length === 0) return null;
    const cardName = ctx && ctx.cardId === 'konfiskaciya' ? 'конфискацию' : 'воровство';
    return { kind: 'theft', title: `🖐 ${attackerName} применяет к вам ${cardName}!`, options: opts };
  }

  if (type === 'vzryv') {
    const opts = [];
    if (hand.some(c => c.id === 'mimo')) {
      opts.push({ id: 'mimo', label: 'Сыграть Мимо (отмена взрыва)', kind: 'card', cardId: 'mimo' });
    }
    if (opts.length === 0) return null;
    return { kind: 'vzryv', title: `💥 Взрыв! У вас автомобиль — вы теряете 1 жизнь`, options: opts };
  }

  if (type === 'perestrelka') {
    const opts = [];
    if (hand.some(c => c.id === 'vystrel')) {
      opts.push({ id: 'vystrel', label: 'Сбросить Выстрел', kind: 'card', cardId: 'vystrel' });
    }
    if (opts.length === 0) return null;
    return { kind: 'perestrelka', title: '🔥 Перестрелка! Сбросьте Выстрел или теряете 1 жизнь', options: opts };
  }

  if (type === 'skillReplace') {
    return {
      kind: 'skillReplace',
      title: `У вас уже есть навык. Заменить его на «${ctx.newSkill.name}»?`,
      options: [{ id: 'replace', label: `Заменить (старый уйдёт под низ колоды)`, kind: 'replace' }]
    };
  }

  return null;
}

// Запросить решение у игрока; resolve вызовется с ответом (или null при отказе/таймауте)
function askDefense(code, defenderId, type, ctx, resolve) {
  const room = rooms[code];
  if (!room || room.gameOver) { resolve(null); return; }

  const prompt = defensePromptFor(room, defenderId, type, ctx);
  if (!prompt) { resolve(null); return; }

  // Боты решают мгновенно, по простой стратегии
  if (isBot(room, defenderId)) {
    const decision = botDefenseDecision(room, defenderId, type, ctx, prompt);
    setTimeout(() => resolve(decision), 400 + Math.random() * 500);
    return;
  }

  const timeout = setTimeout(() => {
    if (room.pendingDefense) {
      room.pendingDefense = null;
      addToLog(code, `${room.players.find(p => p.id === defenderId)?.displayName || 'Игрок'} не ответил — защита не использована`);
      resolve(null);
    }
  }, DEFENSE_TIMEOUT);

  room.pendingDefense = {
    defenderId,
    kind: prompt.kind,
    prompt,
    ctx: ctx || {},
    timeout,
    resolve
  };

  const socketId = getSocketIdByUserId(defenderId, code);
  if (socketId) {
    io.to(socketId).emit('defensePrompt', {
      kind: prompt.kind,
      title: prompt.title,
      options: prompt.options,
      timeout: DEFENSE_TIMEOUT
    });
  } else {
    // Игрок офлайн — сразу отказ
    clearTimeout(timeout);
    room.pendingDefense = null;
    resolve(null);
  }
}

function handleDefenseResponse(code, playerId, data) {
  const room = rooms[code];
  if (!room || !room.pendingDefense) return;
  const pending = room.pendingDefense;
  if (pending.defenderId !== playerId) return;

  clearTimeout(pending.timeout);
  room.pendingDefense = null;

  if (data.pass) {
    pending.resolve(null);
    return;
  }
  pending.resolve(data);
}

// Сыграть карту защиты из руки (вне своего хода)
function playDefenseCard(code, playerId, cardId) {
  const room = rooms[code];
  const hand = room.playerHands[playerId];
  const idx = hand.findIndex(c => c.id === cardId);
  if (idx === -1) return null;
  const card = hand.splice(idx, 1)[0];
  room.discardPile.push(card);
  sendHand(code, playerId);
  broadcastHandsCount(code);
  return card;
}

// Стратегия бота в диалогах защиты
function botDefenseDecision(room, botId, type, ctx, prompt) {
  const stats = room.playerStats[botId];

  if (type === 'shot') {
    // Защищаемся, если опасно (мало жизней) или защита бесплатна
    const danger = stats.hearts <= 2;
    if (danger || Math.random() < 0.6) {
      const opt = prompt.options.find(o => o.id === 'mimo') || prompt.options[0];
      if (opt.id === 'muzykant') {
        const hand = room.playerHands[botId];
        const sorted = [...hand].sort((a, b) => (CARD_VALUE[a.id] || 5) - (CARD_VALUE[b.id] || 5));
        return { option: 'muzykant', cardUids: [sorted[0].uid, sorted[1].uid], redirectTo: opt.targets[Math.floor(Math.random() * opt.targets.length)].id };
      }
      return { option: opt.id };
    }
    return null;
  }

  if (type === 'theft') {
    const hand = room.playerHands[botId];
    // Туз тратим, если есть что беречь
    if (hand.length >= 3 || Math.random() < 0.5) return { option: 'tuz' };
    return null;
  }

  if (type === 'vzryv') {
    return stats.hearts <= 2 ? { option: 'mimo' } : (Math.random() < 0.5 ? { option: 'mimo' } : null);
  }

  if (type === 'perestrelka') {
    return { option: 'vystrel' }; // всегда сбрасываем выстрел
  }

  if (type === 'skillReplace') {
    return Math.random() < 0.5 ? { option: 'replace' } : null;
  }

  return null;
}

// ====================================
// Выстрел: цепочка защиты
// ====================================

// askDefense в виде промиса — чтобы цепочки выстрела шли по шагам вместе с бросками кубика
function askDefenseP(code, defenderId, type, ctx) {
  return new Promise(resolve => askDefense(code, defenderId, type, ctx, resolve));
}

async function resolveShot(code, fromId, toId, opts) {
  const room = rooms[code];
  if (!room || room.gameOver) return;
  opts = opts || {};

  const attacker = room.players.find(p => p.id === fromId);
  const target = room.players.find(p => p.id === toId);
  const targetStats = room.playerStats[toId];
  if (!attacker || !target || !targetStats || targetStats.hearts <= 0) return;

  const attackerChar = getChar(room, fromId);
  const targetChar = getChar(room, toId);
  const targetEq = room.equipment[toId];

  // На Инкогнито не действуют способности персонажа атакующего
  const attackerTraitsWork = !hasSkill(room, toId, 'inkognito');

  addToLog(code, `${attacker.displayName} стреляет в ${target.displayName} 🔫`);

  // Марко Марино: кубик 5-6 — выстрел не считается
  if (targetChar && targetChar.id === 'marco-marino') {
    const roll = await rollDice(code, toId, 'Марко Марино');
    if (!rooms[code] || room.gameOver) return;
    if (roll >= 5) {
      addToLog(code, `${target.displayName} (Марко Марино) избегает выстрела!`);
      return;
    }
  }

  // Засада цели: кубик 1-2 — шар прошёл мимо (не работает против «Острого обоняния»)
  if (targetEq && targetEq.zasada && !hasSkill(room, fromId, 'ostroe-obonyanie')) {
    const roll = await rollDice(code, toId, 'Засада');
    if (!rooms[code] || room.gameOver) return;
    if (roll <= 2) {
      addToLog(code, `Засада спасает ${target.displayName} — шар прошёл мимо!`);
      return;
    }
    addToLog(code, `Засада ${target.displayName} не сработала`);
  }

  // Джеки Старик: сбрасывает 2 карты, чтобы избежать выстрела (автоматически)
  const targetHand = room.playerHands[toId];
  if (targetChar && targetChar.id === 'jackie-oldman' && targetHand.length >= 2) {
    for (let i = 0; i < 2; i++) {
      const idx = Math.floor(Math.random() * targetHand.length);
      room.discardPile.push(targetHand.splice(idx, 1)[0]);
    }
    addToLog(code, `${target.displayName} (Джеки Старик) сбрасывает 2 карты и избегает выстрела!`);
    sendHand(code, toId);
    broadcastHandsCount(code);
    return;
  }

  // Выбор защиты: мимо / музыкант / пропустить
  const mimoNeeded = hasSkill(room, fromId, 'strelba-obeih-ruk') ? 2 : 1;
  const decision = await askDefenseP(code, toId, 'shot', { fromId, mimoNeeded, redirected: opts.redirected });
  if (!rooms[code] || room.gameOver) return;
  {
    if (decision && decision.option === 'mimo') {
      for (let i = 0; i < mimoNeeded; i++) playDefenseCard(code, toId, 'mimo');
      addToLog(code, `${target.displayName} уклоняется (Мимо${mimoNeeded > 1 ? ' x2' : ''})!`);
      return;
    }

    if (decision && decision.option === 'vorovstvoMimo') {
      playDefenseCard(code, toId, 'vorovstvo');
      addToLog(code, `${target.displayName} (Белый Росс) играет Воровство как Мимо!`);
      return;
    }

    if (decision && decision.option === 'muzykant') {
      // Сбрасываем 2 выбранные карты и переводим выстрел
      const hand = room.playerHands[toId];
      let discarded = 0;
      for (const uid of (decision.cardUids || [])) {
        const idx = hand.findIndex(c => c.uid === uid);
        if (idx !== -1 && discarded < 2) {
          room.discardPile.push(hand.splice(idx, 1)[0]);
          discarded++;
        }
      }
      if (discarded === 2) {
        const newTargetId = decision.redirectTo;
        const newTarget = room.players.find(p => p.id === newTargetId);
        if (newTarget && room.playerStats[newTargetId].hearts > 0 && newTargetId !== toId && newTargetId !== fromId) {
          addToLog(code, `${target.displayName} (Музыкант) переводит выстрел на ${newTarget.displayName}!`);
          sendHand(code, toId);
          broadcastHandsCount(code);
          await resolveShot(code, fromId, newTargetId, { redirected: true });
          return;
        }
      }
      // Не получилось — продолжаем как будто защиты не было
    }

    // Никки Король: кубик 5-6 — дополнительный урон
    let damage = 1;
    if (attackerChar && attackerChar.id === 'nicky-king' && attackerTraitsWork) {
      const roll = await rollDice(code, fromId, 'Никки Король');
      if (!rooms[code] || room.gameOver) return;
      if (roll >= 5) {
        damage = 2;
        addToLog(code, `${attacker.displayName} (Никки Король) наносит дополнительный урон!`);
      }
    }

    applyDamage(code, fromId, toId, damage, 'выстрел');

    // Бешеный Пёс: все в зоне поражения (КРОМЕ цели) бросают кубик, 1 = -1 жизнь
    // От этого можно защититься мимо или засадой
    if (attackerChar && attackerChar.id === 'mad-dog' && !room.gameOver) {
      const range = getRange(room.equipment[fromId] && room.equipment[fromId].weapon);
      const inZone = alivePlayers(room).filter(p =>
        p.id !== fromId && p.id !== toId &&
        !hasSkill(room, p.id, 'inkognito') &&
        distanceBetween(room, fromId, p.id) <= range
      );
      // По очереди: каждый бросает кубик, и защита от удара решается до броска следующего
      for (const p of inZone) {
        if (!rooms[code] || room.gameOver) break;
        if (room.playerStats[p.id].hearts <= 0) continue;
        const roll = await rollDice(code, p.id, 'Бешеный Пёс');
        if (roll === 1) {
          await madDogHit(code, fromId, p.id);
        }
      }
    }
  }
}

// Урон от Бешеного Пса: защита засадой (1-2) или мимо
async function madDogHit(code, fromId, victimId) {
  const room = rooms[code];
  if (!room || room.gameOver) return;
  const victim = room.players.find(p => p.id === victimId);
  const victimEq = room.equipment[victimId];
  const victimChar = getChar(room, victimId);

  // Марко Марино: кубик 5-6 — выстрел не считается
  if (victimChar && victimChar.id === 'marco-marino') {
    const roll = await rollDice(code, victimId, 'Марко Марино');
    if (!rooms[code] || room.gameOver) return;
    if (roll >= 5) {
      addToLog(code, `${victim.displayName} (Марко Марино) избегает бешеной атаки!`);
      return;
    }
  }

  if (victimEq && victimEq.zasada && !hasSkill(room, fromId, 'ostroe-obonyanie')) {
    const roll = await rollDice(code, victimId, 'Засада');
    if (!rooms[code] || room.gameOver) return;
    if (roll <= 2) {
      addToLog(code, `Засада спасает ${victim.displayName} от бешеной атаки!`);
      return;
    }
  }

  // Джеки Старик: сбрасывает 2 карты и избегает выстрела
  const victimHand = room.playerHands[victimId];
  if (victimChar && victimChar.id === 'jackie-oldman' && victimHand.length >= 2) {
    for (let i = 0; i < 2; i++) {
      const idx = Math.floor(Math.random() * victimHand.length);
      room.discardPile.push(victimHand.splice(idx, 1)[0]);
    }
    addToLog(code, `${victim.displayName} (Джеки Старик) сбрасывает 2 карты и избегает бешеной атаки!`);
    sendHand(code, victimId);
    broadcastHandsCount(code);
    return;
  }

  const decision = await askDefenseP(code, victimId, 'shot', { fromId, mimoNeeded: 1 });
  if (!rooms[code] || room.gameOver) return;
  if (decision && (decision.option === 'mimo' || decision.option === 'vorovstvoMimo')) {
    playDefenseCard(code, victimId, decision.option === 'mimo' ? 'mimo' : 'vorovstvo');
    addToLog(code, `${victim.displayName} уклоняется от бешеной атаки!`);
    return;
  }
  addToLog(code, `${victim.displayName} подвергается бешеной атаке!`);
  applyDamage(code, fromId, victimId, 1, 'Бешеный Пёс');
}

// ====================================
// Розыгрыш карты из руки (в свой ход)
// ====================================

function playCardFromHand(code, playerId, cardUid, targetId, mode, equipSlot) {
  const room = rooms[code];
  if (!room || !room.gameStarted || room.gameOver) return { ok: false, error: 'Игра не найдена' };
  mode = mode || 'normal';

  const player = room.players.find(p => p.id === playerId);
  if (!player) return { ok: false, error: 'Игрок не найден' };

  if (!room.players[room.turnIndex] || room.players[room.turnIndex].id !== playerId) {
    return { ok: false, error: 'Сейчас не ваш ход' };
  }
  if (room.currentPhase !== 'action') {
    return { ok: false, error: 'Нельзя сыграть карту сейчас' };
  }
  if (room.pendingDefense) {
    return { ok: false, error: 'Подождите, идёт выбор защиты' };
  }
  if (room.pendingDice) {
    return { ok: false, error: 'Подождите, бросают кубик' };
  }

  const hand = room.playerHands[playerId];
  const cardIndex = hand.findIndex(c => c.uid === cardUid);
  if (cardIndex === -1) return { ok: false, error: 'Карта не найдена' };
  const card = hand[cardIndex];

  const charId = getChar(room, playerId)?.id;
  const hasMyuzikHoll = hasSkill(room, playerId, 'myuzik-holl');
  const eq = room.equipment[playerId];

  // --- Проверка режимов ---
  if (mode === 'asBar' && !(hasMyuzikHoll && (card.id === 'vystrel' || card.id === 'mimo'))) {
    return { ok: false, error: 'Нельзя сыграть эту карту как Бар' };
  }
  if (mode === 'asVystrel' && !((hasMyuzikHoll && card.id === 'bar') || (charId === 'white-ross' && card.id === 'vorovstvo'))) {
    return { ok: false, error: 'Нельзя сыграть эту карту как Выстрел' };
  }
  if (mode === 'asMimo' && !(charId === 'white-ross' && card.id === 'vorovstvo')) {
    return { ok: false, error: 'Нельзя сыграть эту карту как Мимо' };
  }
  if (mode === 'flemmy' && !(charId === 'little-flemmy' && card.id === 'vystrel')) {
    return { ok: false, error: 'Особый выстрел недоступен' };
  }
  if (mode === 'flemmy' && room.turnData.flemmyUsed) {
    return { ok: false, error: 'Особый выстрел уже использован в этом ходу' };
  }

  // --- Лимит инвентаря: максимум 3 карты (замена существующего слота разрешена) ---
  const eqSlotCheck = EQUIP_SLOTS[card.id];
  if (eqSlotCheck && mode === 'normal' && !eq[eqSlotCheck] && equipmentCount(eq) >= MAX_INVENTORY) {
    return { ok: false, error: `Лимит инвентаря — максимум ${MAX_INVENTORY} карты. Замените одну из выложенных.` };
  }

  // --- Это выстрел? ---
  const isShot = (card.id === 'vystrel' && mode === 'normal') || mode === 'asVystrel';

  if (isShot) {
    if (!targetId) return { ok: false, error: 'Выберите цель' };
    if (targetId === playerId) return { ok: false, error: 'Нельзя стрелять в себя' };
    const target = room.players.find(p => p.id === targetId);
    if (!target || room.playerStats[targetId].hearts <= 0) return { ok: false, error: 'Цель недоступна' };

    const maxShots = getMaxShots(eq.weapon);
    if (room.turnData.shots >= maxShots) {
      return { ok: false, error: 'Лимит выстрелов за ход исчерпан (смотри характеристики оружия)' };
    }

    const dist = distanceBetween(room, playerId, targetId);
    const range = getRange(eq.weapon);
    if (dist > range) {
      return { ok: false, error: `Цель слишком далеко (дистанция ${dist}, дальность ${range})` };
    }
  }

  if (mode === 'flemmy') {
    const maxShots = getMaxShots(eq.weapon);
    if (room.turnData.shots >= maxShots) {
      return { ok: false, error: 'Лимит выстрелов исчерпан' };
    }
  }

  // Карты, которым нужна цель в обычном режиме (Взрыв — массовый, цель не нужна)
  const needsTargetNormal = ['vorovstvo', 'konfiskaciya'].includes(card.id) && mode === 'normal';
  if (needsTargetNormal) {
    if (!targetId) return { ok: false, error: 'Выберите цель' };
    const target = room.players.find(p => p.id === targetId);
    if (!target || room.playerStats[targetId].hearts <= 0) return { ok: false, error: 'Цель недоступна' };

    // Конфискации нужен ещё и слот инвентаря
    if (card.id === 'konfiskaciya') {
      const targetEq = room.equipment[targetId];
      if (!equipSlot || !targetEq || !targetEq[equipSlot]) {
        return { ok: false, error: 'Выберите карту инвентаря на планшете соперника' };
      }
    }
  }

  // --- Сыграть карту ---
  hand.splice(cardIndex, 1);
  room.turnData.played++;

  const slot = EQUIP_SLOTS[card.id];

  if (slot && mode === 'normal') {
    // Инвентарь — кладётся на стол перед игроком
    if (eq[slot]) {
      room.discardPile.push(eq[slot]);
      addToLog(code, `${player.displayName} меняет ${SLOT_NAMES[slot]}: ${eq[slot].name} → ${card.name}`);
    } else {
      addToLog(code, `${player.displayName} выкладывает: ${card.name}`);
    }
    eq[slot] = card;
    broadcastEquipment(code);
  } else {
    room.discardPile.push(card);

    if (mode === 'asBar') {
      addToLog(code, `${player.displayName} играет «${card.name}» как Бар (Мюзик-холл)`);
      healPlayer(code, playerId, 1);
    } else if (mode === 'asMimo') {
      // «Мимо» в свой ход бесполезно — карта просто уходит в сброс
      addToLog(code, `${player.displayName} сбрасывает «${card.name}» (сыграно как Мимо)`);
    } else if (mode === 'asVystrel') {
      room.turnData.shots++;
      addToLog(code, `${player.displayName} играет «${card.name}» как Выстрел!`);
      resolveShot(code, playerId, targetId);
    } else if (mode === 'flemmy') {
      room.turnData.shots++;
      room.turnData.flemmyUsed = true;
      addToLog(code, `${player.displayName} (Малый Флемми) делает особый выстрел по всем, у кого нет автомобиля!`);
      flemmyShot(code, playerId, alivePlayers(room).filter(p =>
        p.id !== playerId && !carBonus(room.equipment[p.id].car)
      ).map(p => p.id));
    } else {
      // Обычный режим
      applyCardEffectNormal(code, playerId, card, targetId, equipSlot);
      if (card.id === 'vystrel') room.turnData.shots++;
    }
  }

  sendHand(code, playerId);
  broadcastHandsCount(code);
  io.to(code).emit('deckUpdate', {
    mainCount: room.mainDeck.length,
    discardCount: room.discardPile.length
  });

  return { ok: true };
}

// Особый выстрел Флемми: каждая цель может защититься засадой или мимо
// Особый выстрел Флемми: по очереди по каждой жертве
async function flemmyShot(code, fromId, victimIds) {
  for (const victimId of victimIds) {
    const room = rooms[code];
    if (!room || room.gameOver) return;
    await flemmyShotOne(code, fromId, victimId);
  }
}

async function flemmyShotOne(code, fromId, victimId) {
  const room = rooms[code];
  const victim = room.players.find(p => p.id === victimId);
  if (!victim || room.playerStats[victimId].hearts <= 0) return;

  const victimEq = room.equipment[victimId];
  const victimChar = getChar(room, victimId);

  // Марко Марино: кубик 5-6 — выстрел не считается
  if (victimChar && victimChar.id === 'marco-marino') {
    const roll = await rollDice(code, victimId, 'Марко Марино');
    if (!rooms[code] || room.gameOver) return;
    if (roll >= 5) {
      addToLog(code, `${victim.displayName} (Марко Марино) избегает особого выстрела!`);
      return;
    }
  }

  // Засада: 1-2 промах
  if (victimEq && victimEq.zasada && !hasSkill(room, fromId, 'ostroe-obonyanie')) {
    const roll = await rollDice(code, victimId, 'Засада');
    if (!rooms[code] || room.gameOver) return;
    if (roll <= 2) {
      addToLog(code, `Засада спасает ${victim.displayName} от особого выстрела!`);
      return;
    }
  }

  // Джеки Старик: сбрасывает 2 карты и избегает выстрела
  const victimHand = room.playerHands[victimId];
  if (victimChar && victimChar.id === 'jackie-oldman' && victimHand.length >= 2) {
    for (let i = 0; i < 2; i++) {
      const idx = Math.floor(Math.random() * victimHand.length);
      room.discardPile.push(victimHand.splice(idx, 1)[0]);
    }
    addToLog(code, `${victim.displayName} (Джеки Старик) сбрасывает 2 карты и избегает особого выстрела!`);
    sendHand(code, victimId);
    broadcastHandsCount(code);
    return;
  }

  const decision = await askDefenseP(code, victimId, 'shot', { fromId, mimoNeeded: 1 });
  if (!rooms[code] || room.gameOver) return;
  if (decision && (decision.option === 'mimo' || decision.option === 'vorovstvoMimo')) {
    playDefenseCard(code, victimId, decision.option === 'mimo' ? 'mimo' : 'vorovstvo');
    addToLog(code, `${victim.displayName} уклоняется от особого выстрела!`);
  } else {
    applyDamage(code, fromId, victimId, 1, 'особый выстрел');
  }
}

function applyCardEffectNormal(code, playerId, card, targetId, equipSlot) {
  const room = rooms[code];
  const player = room.players.find(p => p.id === playerId);

  switch (card.id) {
    case 'vystrel': {
      resolveShot(code, playerId, targetId);
      break;
    }

    case 'bar': {
      healPlayer(code, playerId, 1);
      break;
    }

    case 'mimo':
    case 'tuz': {
      // Реактивные карты: в свой ход бесполезны — просто сброс
      addToLog(code, `${player.displayName} сбрасывает «${card.name}»`);
      break;
    }

    case 'kush': {
      // По правилам: +1 монета себе
      const gained = addCoins(room.playerStats[playerId], 1);
      addToLog(code, gained > 0
        ? `${player.displayName} объявляет Куш и получает 1 монету 💰`
        : `${player.displayName} объявляет Куш, но монет больше не взять — лимит ${MAX_COINS} 💰`);
      emitStats(code);
      break;
    }

    case 'vorovstvo': {
      const target = room.players.find(p => p.id === targetId);
      askDefense(code, targetId, 'theft', { fromId: playerId, cardId: 'vorovstvo' }, (decision) => {
        const room = rooms[code];
        if (!room || room.gameOver) return;

        if (decision && decision.option === 'tuz') {
          playDefenseCard(code, targetId, 'tuz');
          addToLog(code, `${target.displayName} отбивается Тузом в рукаве!`);
          return;
        }

        const targetHand = room.playerHands[targetId];
        if (targetHand && targetHand.length > 0) {
          // Скрытный крадёт две карты
          const stealCount = Math.min(hasSkill(room, playerId, 'skrytnyj') ? 2 : 1, targetHand.length);
          for (let i = 0; i < stealCount; i++) {
            const stolen = takeCardFromPlayer(code, targetId);
            if (stolen) room.playerHands[playerId].push(stolen);
          }
          addToLog(code, `${player.displayName} крадёт ${stealCount > 1 ? '2 карты' : 'карту'} у ${target.displayName}`);
          sendHand(code, targetId);
          sendHand(code, playerId);
          broadcastHandsCount(code);
        } else {
          addToLog(code, `У ${target.displayName} нет карт для кражи`);
        }
      });
      break;
    }

    case 'konfiskaciya': {
      const target = room.players.find(p => p.id === targetId);
      askDefense(code, targetId, 'theft', { fromId: playerId, cardId: 'konfiskaciya' }, (decision) => {
        const room = rooms[code];
        if (!room || room.gameOver) return;

        if (decision && decision.option === 'tuz') {
          playDefenseCard(code, targetId, 'tuz');
          addToLog(code, `${target.displayName} отбивается Тузом в рукаве!`);
          return;
        }

        // Сбрасываем выбранную карту инвентаря с планшета соперника
        const targetEq = room.equipment[targetId];
        if (targetEq && targetEq[equipSlot]) {
          const confiscated = targetEq[equipSlot];
          targetEq[equipSlot] = null;
          room.discardPile.push(confiscated);
          addToLog(code, `${player.displayName} конфискует у ${target.displayName}: ${confiscated.name}`);
          broadcastEquipment(code);
          io.to(code).emit('deckUpdate', {
            mainCount: room.mainDeck.length,
            discardCount: room.discardPile.length
          });
        } else {
          addToLog(code, `У ${target.displayName} нет этой карты инвентаря`);
        }
      });
      break;
    }

    case 'perestrelka': {
      // Все, КРОМЕ объявившего: сбросить «выстрел» или потерять 1 жизнь (мимо не помогает)
      addToLog(code, `${player.displayName} объявляет Перестрелку! 🔥`);
      const victims = alivePlayers(room).filter(p => p.id !== playerId).map(p => p.id);
      perestrelkaNext(code, playerId, victims);
      break;
    }

    case 'vzryv': {
      // По правилам: все, у кого есть автомобиль, теряют 1 жизнь. Защита — только мимо.
      addToLog(code, `${player.displayName} устраивает Взрыв! Все автовладельцы под ударом 💥`);
      const victims = alivePlayers(room).filter(p =>
        p.id !== playerId && room.equipment[p.id] && room.equipment[p.id].car
      ).map(p => p.id);
      if (victims.length === 0) {
        addToLog(code, 'Ни у кого нет автомобиля — взрыв прошёл вхолостую');
      }
      vzryvNext(code, playerId, victims);
      break;
    }

    default: {
      addToLog(code, `${player.displayName} использует ${card.name}`);
    }
  }
}

// Перестрелка: по очереди спрашиваем каждого
function perestrelkaNext(code, fromId, victimIds) {
  const room = rooms[code];
  if (!room || room.gameOver || victimIds.length === 0) return;

  const victimId = victimIds[0];
  const rest = victimIds.slice(1);
  const victim = room.players.find(p => p.id === victimId);

  if (!victim || room.playerStats[victimId].hearts <= 0) {
    perestrelkaNext(code, fromId, rest);
    return;
  }

  const hand = room.playerHands[victimId];
  if (!hand.some(c => c.id === 'vystrel')) {
    // Нечем ответить — теряет жизнь
    addToLog(code, `У ${victim.displayName} нет Выстрела!`);
    applyDamage(code, fromId, victimId, 1, 'перестрелка');
    perestrelkaNext(code, fromId, rest);
    return;
  }

  askDefense(code, victimId, 'perestrelka', { fromId }, (decision) => {
    const room = rooms[code];
    if (!room || room.gameOver) { perestrelkaNext(code, fromId, rest); return; }

    if (decision && decision.option === 'vystrel') {
      playDefenseCard(code, victimId, 'vystrel');
      addToLog(code, `${victim.displayName} отвечает Выстрелом!`);
    } else {
      applyDamage(code, fromId, victimId, 1, 'перестрелка');
    }
    perestrelkaNext(code, fromId, rest);
  });
}

// Взрыв: по очереди, защита только мимо
function vzryvNext(code, fromId, victimIds) {
  const room = rooms[code];
  if (!room || room.gameOver || victimIds.length === 0) return;

  const victimId = victimIds[0];
  const rest = victimIds.slice(1);
  const victim = room.players.find(p => p.id === victimId);

  if (!victim || room.playerStats[victimId].hearts <= 0) {
    vzryvNext(code, fromId, rest);
    return;
  }

  askDefense(code, victimId, 'vzryv', { fromId }, (decision) => {
    const room = rooms[code];
    if (!room || room.gameOver) { vzryvNext(code, fromId, rest); return; }

    if (decision && decision.option === 'mimo') {
      playDefenseCard(code, victimId, 'mimo');
      addToLog(code, `${victim.displayName} уклоняется от взрыва (Мимо)!`);
    } else {
      applyDamage(code, fromId, victimId, 1, 'взрыв');
    }
    vzryvNext(code, fromId, rest);
  });
}

// Взять карту у игрока (Томас Морело сам выбирает, какую отдать — отдаёт наименее ценную)
function takeCardFromPlayer(code, targetId) {
  const room = rooms[code];
  const targetHand = room.playerHands[targetId];
  if (!targetHand || targetHand.length === 0) return null;

  const targetChar = getChar(room, targetId);
  let idx;
  if (targetChar && targetChar.id === 'tomas-morelo') {
    let bestValue = Infinity;
    idx = 0;
    targetHand.forEach((c, i) => {
      const v = CARD_VALUE[c.id] || 5;
      if (v < bestValue) { bestValue = v; idx = i; }
    });
    const target = room.players.find(p => p.id === targetId);
    addToLog(code, `${target.displayName} (Томас Морело) сам выбирает, какую карту отдать`);
  } else {
    idx = Math.floor(Math.random() * targetHand.length);
  }
  return targetHand.splice(idx, 1)[0];
}

// ====================================
// Покупка навыка за монеты (1 навык на планшете!)
// ====================================

function buySkillFor(code, playerId, skillUid) {
  const room = rooms[code];
  if (!room || !room.gameStarted || room.gameOver) return { ok: false, error: 'Игра не найдена' };

  const player = room.players.find(p => p.id === playerId);
  if (!player) return { ok: false, error: 'Игрок не найден' };

  if (!room.players[room.turnIndex] || room.players[room.turnIndex].id !== playerId) {
    return { ok: false, error: 'Покупать навыки можно только в свой ход' };
  }
  if (room.pendingDiscard) return { ok: false, error: 'Сначала выберите карты для сброса' };
  if (room.pendingDefense || room.pendingDice) return { ok: false, error: 'Подождите окончания броска или защиты' };

  const stats = room.playerStats[playerId];
  if (stats.coins < SKILL_COST) {
    return { ok: false, error: `Не хватает монет (нужно ${SKILL_COST} 💰)` };
  }

  const idx = room.skillsOnTable.findIndex(s => s.uid === skillUid);
  if (idx === -1) return { ok: false, error: 'Этот навык уже куплен' };

  const newSkill = room.skillsOnTable[idx];
  const currentSkills = room.playerSkills[playerId];

  // По правилам на поле может быть только ОДИН навык
  if (currentSkills.length > 0) {
    const oldSkill = currentSkills[0];

    const doReplace = () => {
      const room = rooms[code];
      if (!room || room.gameOver) return { ok: false };
      // Старый навык — под низ колоды навыков
      room.playerSkills[playerId] = [];
      room.skillsDeck.push(oldSkill);
      addToLog(code, `${player.displayName} заменяет навык «${oldSkill.name}» на «${newSkill.name}» (старый — под низ колоды)`);
      return finalizeSkillBuy(code, playerId, idx);
    };

    const doKeep = () => {
      addToLog(code, `${player.displayName} оставляет свой навык`);
      return { ok: false, error: 'Покупка отменена' };
    };

    if (isBot(room, playerId)) {
      return Math.random() < 0.5 ? doReplace() : doKeep();
    }

    // Спрашиваем живого игрока
    askDefense(code, playerId, 'skillReplace', { newSkill }, (decision) => {
      if (decision && decision.option === 'replace') {
        const res = doReplace();
        if (!res.ok) {
          const sid = getSocketIdByUserId(playerId, code);
          if (sid) io.to(sid).emit('playError', res.error);
        }
      } else {
        doKeep();
      }
    });
    return { ok: true };
  }

  return finalizeSkillBuy(code, playerId, idx);
}

function finalizeSkillBuy(code, playerId, tableIndex) {
  const room = rooms[code];
  const stats = room.playerStats[playerId];
  const player = room.players.find(p => p.id === playerId);

  // Проверяем ещё раз (могло измениться, пока ждали ответ)
  const idxNow = room.skillsOnTable.findIndex(s => s.uid === room.skillsOnTable[tableIndex]?.uid);
  if (idxNow === -1) return { ok: false, error: 'Этот навык уже куплен' };
  if (stats.coins < SKILL_COST) return { ok: false, error: `Не хватает монет (нужно ${SKILL_COST} 💰)` };

  const skill = room.skillsOnTable.splice(idxNow, 1)[0];
  stats.coins -= SKILL_COST;
  room.playerSkills[playerId].push(skill);

  // Пополняем стол из колоды навыков
  if (room.skillsDeck.length > 0) {
    room.skillsOnTable.push(room.skillsDeck.shift());
  }

  addToLog(code, `${player.displayName} покупает навык «${skill.name}» за ${SKILL_COST} 💰`);

  emitStats(code);
  emitDecksState(code);
  broadcastEquipment(code);

  return { ok: true };
}

// ====================================
// Обмен 3 монет на 1 сердце
// ====================================

function buyHeartFor(code, playerId) {
  const room = rooms[code];
  if (!room || !room.gameStarted || room.gameOver) return { ok: false, error: 'Игра не найдена' };

  const player = room.players.find(p => p.id === playerId);
  if (!player) return { ok: false, error: 'Игрок не найден' };

  if (!room.players[room.turnIndex] || room.players[room.turnIndex].id !== playerId) {
    return { ok: false, error: 'Обменивать монеты можно только в свой ход' };
  }
  if (room.pendingDiscard) return { ok: false, error: 'Сначала выберите карты для сброса' };
  if (room.pendingDefense || room.pendingDice) return { ok: false, error: 'Подождите окончания броска или защиты' };

  const stats = room.playerStats[playerId];
  if (stats.coins < SKILL_COST) {
    return { ok: false, error: `Не хватает монет (нужно ${SKILL_COST} 💰)` };
  }
  if (stats.hearts >= stats.maxHearts) {
    return { ok: false, error: 'Здоровье уже полное' };
  }

  stats.coins -= SKILL_COST;
  stats.hearts += 1;
  addToLog(code, `${player.displayName} обменивает ${SKILL_COST} монеты на 1 сердце ❤️ (${stats.hearts}/${stats.maxHearts})`);
  emitStats(code);

  return { ok: true };
}

// ====================================
// БОТЫ: ИИ для быстрой игры
// ====================================

// Боты выбирают роль/персонажа с задержкой, как живые игроки
function scheduleBotPicks(code, what) {
  const room = rooms[code];
  if (!room || !room.bots) return;

  for (const botId of room.bots) {
    const delay = 1000 + Math.random() * 2500;
    setTimeout(() => {
      const r = rooms[code];
      if (!r || r.gameOver) return;

      if (what === 'role') {
        if (r.playerRoles[botId] || !r.rolesAvailable || r.rolesAvailable.length === 0) return;
        const card = r.rolesAvailable[Math.floor(Math.random() * r.rolesAvailable.length)];
        pickRoleFor(code, botId, card.id);
      } else {
        if (r.playerCharacters[botId] || !r.charactersAvailable || r.charactersAvailable.length === 0) return;
        const index = Math.floor(Math.random() * r.charactersAvailable.length);
        pickCharacterFor(code, botId, index);
      }
    }, delay);
  }
}

// Ход бота: выкладывает инвентарь, лечится, стреляет, покупает навык
function botPlayTurn(code, botId) {
  const room = rooms[code];
  if (!room || room.gameOver) return;

  const isMyTurn = () => {
    const r = rooms[code];
    return r && !r.gameOver &&
      r.players[r.turnIndex] && r.players[r.turnIndex].id === botId && r.currentPhase === 'action';
  };

  // Метка поколения хода: страховка ниже срабатывает, только если ход бота всё ещё тот же самый
  const turnRef = room.turnData;
  setTimeout(() => {
    const r = rooms[code];
    if (!r || r.gameOver || roomBusy(r)) return;
    if (r.turnData !== turnRef) return; // ход уже давно сменился — это был чужой страховочный таймер
    if (r.players[r.turnIndex] && r.players[r.turnIndex].id === botId && r.currentPhase === 'action') {
      endTurn(code);
    }
  }, 45000);

  // Формируем план хода
  const plan = [];
  const hand = room.playerHands[botId] || [];
  const eq = room.equipment[botId];
  const stats = room.playerStats[botId];

  // 1. Инвентарь — по одной карте на слот за ход (оружие — только если лучше текущего)
  // Лимит инвентаря: максимум MAX_INVENTORY карт на планшете
  const plannedSlots = new Set();
  let plannedNewSlots = 0; // новые слоты, запланированные сверх уже занятых
  for (const c of hand) {
    const slot = EQUIP_SLOTS[c.id];
    if (!slot || plannedSlots.has(slot)) continue;
    if (slot === 'weapon') {
      const better = !eq.weapon ||
        getRange(c) > getRange(eq.weapon) ||
        (getMaxShots(c) > getMaxShots(eq.weapon) && getRange(c) >= getRange(eq.weapon) - 1);
      if (better && (eq.weapon || equipmentCount(eq) + plannedNewSlots < MAX_INVENTORY)) {
        plan.push({ card: c });
        plannedSlots.add(slot);
        if (!eq.weapon) plannedNewSlots++;
      }
    } else if (!eq[slot] && equipmentCount(eq) + plannedNewSlots < MAX_INVENTORY) {
      plan.push({ card: c });
      plannedSlots.add(slot);
      plannedNewSlots++;
    }
  }

  // 2. Бар, если ранен
  const bar = hand.find(c => c.id === 'bar');
  if (bar && stats.hearts < stats.maxHearts) plan.push({ card: bar });

  // 3. Куш (+1 монета)
  const kush = hand.find(c => c.id === 'kush');
  if (kush) plan.push({ card: kush });

  // 4. Выстрелы по самым слабым доступным — столько, сколько позволяет оружие
  const vystrels = hand.filter(c => c.id === 'vystrel');
  if (vystrels.length > 0) {
    const range = getRange(eq.weapon);
    const maxShots = getMaxShots(eq.weapon);
    const targets = alivePlayers(room).filter(p =>
      p.id !== botId && distanceBetween(room, botId, p.id) <= range
    );
    if (targets.length > 0) {
      // Бот НЕ знает скрытых ролей: выбирает цель по здоровью, а при равенстве — случайно
      targets.sort((a, b) => {
        const dh = room.playerStats[a.id].hearts - room.playerStats[b.id].hearts;
        return dh !== 0 ? dh : Math.random() - 0.5;
      });
      // Пистолет-автомат без лимита — стреляет всеми выстрелами с руки (разумный потолок 6, чтобы не затягивать)
      const shotsToFire = Math.min(vystrels.length, maxShots === Infinity ? 6 : maxShots);
      for (let i = 0; i < shotsToFire; i++) {
        // Случайная цель среди самых слабых (не сводится к одному и тому же игроку)
        const weakestHearts = room.playerStats[targets[0].id].hearts;
        const weakest = targets.filter(t => room.playerStats[t.id].hearts === weakestHearts);
        const pick = weakest[Math.floor(Math.random() * weakest.length)];
        plan.push({ card: vystrels[i], targetId: pick.id });
      }
    }
  }

  // 5. Воровство по тому, у кого есть карты
  const vor = hand.find(c => c.id === 'vorovstvo');
  if (vor) {
    const targets = alivePlayers(room).filter(p =>
      p.id !== botId && (room.playerHands[p.id] || []).length > 0
    );
    if (targets.length > 0) {
      plan.push({ card: vor, targetId: targets[Math.floor(Math.random() * targets.length)].id });
    }
  }

  // 6. Конфискация ценного инвентаря
  const konf = hand.find(c => c.id === 'konfiskaciya');
  if (konf) {
    const slotPriority = ['weapon', 'car', 'casino', 'zasada'];
    let best = null;
    for (const p of alivePlayers(room)) {
      if (p.id === botId) continue;
      const peq = room.equipment[p.id];
      if (!peq) continue;
      for (const slot of slotPriority) {
        if (peq[slot]) { best = { targetId: p.id, slot }; break; }
      }
      if (best) break;
    }
    if (best) plan.push({ card: konf, targetId: best.targetId, equipSlot: best.slot });
  }

  // 7. Взрыв, если у кого-то есть автомобиль
  const vzryv = hand.find(c => c.id === 'vzryv');
  if (vzryv) {
    const carOwners = alivePlayers(room).filter(p =>
      p.id !== botId && room.equipment[p.id] && room.equipment[p.id].car
    );
    if (carOwners.length > 0) plan.push({ card: vzryv });
  }

  // 8. Перестрелка — стрелок в ней не участвует, так что это чистый урон по остальным
  const perestrelka = hand.find(c => c.id === 'perestrelka');
  if (perestrelka) {
    plan.push({ card: perestrelka });
  }

  // Выполняем план по шагам с паузами
  let step = 0;
  const runStep = () => {
    if (!rooms[code] || rooms[code].gameOver) return;

    // Если идёт диалог защиты или бросок кубика — ждём его конца
    if (roomBusy(rooms[code])) {
      setTimeout(runStep, 700);
      return;
    }

    if (!isMyTurn()) return;

    if (step < plan.length) {
      const action = plan[step++];
      try {
        playCardFromHand(code, botId, action.card.uid, action.targetId, 'normal', action.equipSlot);
      } catch (e) {
        console.error('Ошибка хода бота:', e);
      }
      setTimeout(runStep, 900 + Math.random() * 700);
      return;
    }

    // В конце хода — тратим монеты, пока хватает (не копим бесконечно)
    const r = rooms[code];
    let guard = 0;
    const spendCoins = () => {
      const rr = rooms[code];
      if (!rr || rr.gameOver || !isMyTurn()) return;
      if (roomBusy(rr)) { setTimeout(spendCoins, 400); return; }
      if (guard++ >= 4) return; // максимум 4 покупки за ход

      const st = rr.playerStats[botId];
      if (st.coins < SKILL_COST) return;

      // Ранен и мало жизней — лечимся; навык уже есть — лечимся; иначе покупаем навык
      if (st.hearts < st.maxHearts && (st.hearts <= 2 || (rr.playerSkills[botId] || []).length > 0)) {
        buyHeartFor(code, botId);
        setTimeout(spendCoins, 500);
      } else if (rr.skillsOnTable.length > 0) {
        const skill = rr.skillsOnTable[Math.floor(Math.random() * rr.skillsOnTable.length)];
        buySkillFor(code, botId, skill.uid);
        // Диалог замены навыка бот обрабатывает внутри buySkillFor — подождём и проверим снова
        setTimeout(spendCoins, 700);
      } else if (st.hearts < st.maxHearts) {
        buyHeartFor(code, botId);
        setTimeout(spendCoins, 500);
      }
    };
    spendCoins();

    setTimeout(() => {
      // Ждём закрытия диалогов защиты (пока ход всё ещё наш) и только потом завершаем ход.
      // Проверка повторяется в цикле, а не один раз — иначе цепочка хода обрывается.
      const waitAndEnd = () => {
        const r = rooms[code];
        if (!r || r.gameOver || !isMyTurn()) return;
        if (roomBusy(r)) { setTimeout(waitAndEnd, 1000); return; }
        endTurn(code);
      };
      waitAndEnd();
    }, 1000 + Math.random() * 800);
  };

  setTimeout(runStep, 1300 + Math.random() * 800);
}

// ====================================
// Запуск
// ====================================
// Цепочки ходов асинхронные (ждут кубик и защиту) — ошибка в них не должна ронять сервер
process.on('unhandledRejection', (err) => {
  console.error('Ошибка в игровой цепочке:', err);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});

// ====================================
// БОТ: фейковая авторизация для теста
// ====================================
app.get('/bot', (req, res) => {
  const name = req.query.name || ('Бот ' + Math.floor(Math.random() * 1000));
  const botId = 'bot_' + Math.random().toString(36).substring(2);
  const sessionId = accounts.createSession({
    id: botId,
    username: name,
    displayName: name,
    avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(name)}`,
    isBot: true
  });

  console.log(`Создан бот: ${name}`);
  res.redirect('/?session=' + sessionId);
});
