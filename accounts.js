// ====================================
// Аккаунты и сессии
// ====================================
// Регистрация по почте и паролю, сессии входа. Хранится в файлах в папке data/
// (её нет в git): accounts.json — аккаунты, sessions.json — кто сейчас вошёл.
// Пароли не хранятся: только хэш scrypt со своей случайной «солью» у каждого аккаунта.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;   // вход помнится 30 дней

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

// Запись через временный файл — чтобы при сбое не остался обрезанный JSON
function writeJson(file, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

const accounts = readJson(ACCOUNTS_FILE, {});   // почта (в нижнем регистре) → аккаунт

// ---------- Пароли ----------
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function passwordMatches(account, password) {
  const hash = Buffer.from(hashPassword(password, account.salt), 'hex');
  const stored = Buffer.from(account.hash, 'hex');
  return hash.length === stored.length && crypto.timingSafeEqual(hash, stored);
}

// Аватар по умолчанию — кружок с первой буквой имени
function letterAvatar(name) {
  const colors = ['#c0392b', '#8e44ad', '#2c3e50', '#16a085', '#d35400', '#2980b9', '#7f8c8d', '#b7950b'];
  const n = [...name].reduce((s, ch) => s + ch.codePointAt(0), 0);
  const letter = ([...name.trim()][0] || '?').toUpperCase()
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`
    + `<circle cx="32" cy="32" r="32" fill="${colors[n % colors.length]}"/>`
    + `<text x="32" y="42" font-family="Arial, sans-serif" font-size="30" font-weight="700" `
    + `fill="#fff" text-anchor="middle">${letter}</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Возвращает { user } или { error }
function register(email, password, displayName) {
  email = String(email || '').trim().toLowerCase();
  displayName = String(displayName || '').trim().replace(/\s+/g, ' ');
  password = String(password || '');
  if (!EMAIL_RE.test(email) || email.length > 120) return { error: 'Введите правильную почту' };
  if (displayName.length < 2 || displayName.length > 20) return { error: 'Имя в игре — от 2 до 20 символов' };
  if (/[<>]/.test(displayName)) return { error: 'В имени нельзя использовать знаки < и >' };
  if (password.length < 6 || password.length > 200) return { error: 'Пароль — не короче 6 символов' };
  if (accounts[email]) return { error: 'Эта почта уже зарегистрирована — войдите' };

  const salt = crypto.randomBytes(16).toString('hex');
  accounts[email] = {
    id: 'u_' + crypto.randomUUID(),
    email,
    displayName,
    salt,
    hash: hashPassword(password, salt),
    createdAt: new Date().toISOString()
  };
  writeJson(ACCOUNTS_FILE, accounts);
  return { user: publicUser(accounts[email]) };
}

function login(email, password) {
  const account = accounts[String(email || '').trim().toLowerCase()];
  // Одинаковый ответ для «нет такой почты» и «неверный пароль» — чтобы нельзя было
  // перебором узнать, кто зарегистрирован
  if (!account || !passwordMatches(account, String(password || ''))) {
    return { error: 'Неверная почта или пароль' };
  }
  return { user: publicUser(account) };
}

function publicUser(account) {
  return {
    id: account.id,
    username: account.email.split('@')[0],
    displayName: account.displayName,
    avatar: letterAvatar(account.displayName)
  };
}

// ---------- Защита от подбора пароля ----------
// Не больше 10 неудачных попыток входа с одного адреса за 10 минут
const attempts = new Map();
const ATTEMPT_LIMIT = 10;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

function tooManyAttempts(key) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter(t => now - t < ATTEMPT_WINDOW_MS);
  attempts.set(key, list);
  return list.length >= ATTEMPT_LIMIT;
}

function noteFailedAttempt(key) {
  const list = attempts.get(key) || [];
  list.push(Date.now());
  attempts.set(key, list);
}

// ---------- Сессии ----------
// sessionId → { user, expires }. Сессии ботов (/bot) в файл не пишутся.
const sessions = {};
for (const [id, s] of Object.entries(readJson(SESSIONS_FILE, {}))) {
  if (s && s.user && s.expires > Date.now()) sessions[id] = s;
}

let saveTimer = null;
function saveSessions() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const keep = {};
    for (const [id, s] of Object.entries(sessions)) {
      if (!s.user.isBot && s.expires > Date.now()) keep[id] = s;
    }
    writeJson(SESSIONS_FILE, keep);
  }, 300);
}

function createSession(user) {
  const id = crypto.randomBytes(24).toString('hex');   // не угадать
  sessions[id] = { user, expires: Date.now() + SESSION_TTL_MS };
  saveSessions();
  return id;
}

function getSessionUser(id) {
  const s = id && Object.prototype.hasOwnProperty.call(sessions, id) ? sessions[id] : null;
  if (!s) return null;
  if (s.expires < Date.now()) {
    delete sessions[id];
    saveSessions();
    return null;
  }
  return s.user;
}

function endSession(id) {
  if (id && Object.prototype.hasOwnProperty.call(sessions, id)) {
    delete sessions[id];
    saveSessions();
  }
}

module.exports = {
  register, login, letterAvatar,
  tooManyAttempts, noteFailedAttempt,
  createSession, getSessionUser, endSession
};
