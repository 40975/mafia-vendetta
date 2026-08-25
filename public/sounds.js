// ====================================
// Звуковой движок MAFIA Vendetta
// ====================================
// Проигрывает эффекты по игровым событиям. Можно выключить кнопкой 🔊/🔇.

const SFX = {
  shot:  'sounds/shot.mp3',    // выстрел
  card:  'sounds/card.mp3',    // карта сыграна / выложена
  coin:  'sounds/coin.mp3',    // монеты
  dice:  'sounds/dice.mp3',    // бросок кубика
  hit:   'sounds/hit.mp3',     // потеря жизни
  miss:  'sounds/miss.mp3',    // уворот / промах
  death: 'sounds/death.mp3',   // гибель игрока
  turn:  'sounds/turn.mp3',    // начался твой ход
  alert: 'sounds/alert.mp3',   // диалог защиты «потратить карту?»
  vzryv: 'sounds/vzryv.mp3',   // взрыв
  bar:   'sounds/bar.mp3',     // бар / лечение
  win:   'sounds/win.mp3',     // победа
  lose:  'sounds/lose.mp3',    // поражение
};

const audioCache = {};
let soundEnabled = localStorage.getItem('sfx') !== 'off';
let lastLoggedCount = 0; // сколько записей лога уже озвучено

function playSfx(name, volume) {
  if (!soundEnabled) return;
  const src = SFX[name];
  if (!src) return;
  try {
    if (!audioCache[name]) {
      audioCache[name] = new Audio(src);
    }
    const a = audioCache[name].cloneNode();
    a.volume = volume != null ? volume : 0.7;
    a.play().catch(() => { /* браузер блокирует до первого клика — ок */ });
  } catch (e) { /* звук не критичен */ }
}

// Кнопка вкл/выкл звука
function initSoundToggle() {
  const btn = document.createElement('button');
  btn.id = 'soundToggle';
  btn.className = 'sound-toggle';
  btn.title = 'Звук вкл/выкл';
  btn.textContent = soundEnabled ? '🔊' : '🔇';
  btn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    localStorage.setItem('sfx', soundEnabled ? 'on' : 'off');
    btn.textContent = soundEnabled ? '🔊' : '🔇';
    if (soundEnabled) playSfx('card', 0.5);
  });
  document.body.appendChild(btn);
}
document.addEventListener('DOMContentLoaded', initSoundToggle);

// Сопоставление записей лога со звуками
const LOG_SOUND_RULES = [
  { re: /стреляет|особый выстрел|ответный выстрел/i, sfx: 'shot' },
  { re: /Взрыв|взрыв прошёл/i, sfx: 'vzryv' },
  { re: /🎲|бросает кубик/i, sfx: 'dice' },
  { re: /теряет \d+ жизн|подвергается бешеной атаке/i, sfx: 'hit' },
  { re: /уклоняется|избегает|не сработала|промах|шар прошёл мимо|отбивается/i, sfx: 'miss' },
  { re: /восстанавливает|Бар/i, sfx: 'bar' },
  { re: /монет|💰|Куш/i, sfx: 'coin' },
  { re: /убит|💀/i, sfx: 'death' },
  { re: /выкладывает|крадёт|конфискует|сбрасывает|берёт \d? ?карт|покупает навык/i, sfx: 'card' },
];

// Вызывается из main.js при обновлении лога — озвучивает только НОВЫЕ записи
function sfxOnGameLog(log) {
  if (!Array.isArray(log)) return;
  const fresh = log.slice(lastLoggedCount);
  lastLoggedCount = log.length;
  for (const entry of fresh) {
    const msg = entry.message || '';
    for (const rule of LOG_SOUND_RULES) {
      if (rule.re.test(msg)) {
        playSfx(rule.sfx);
        break; // одна запись — один звук
      }
    }
  }
}

// Сброс счётчика при старте новой игры
function sfxResetLog() {
  lastLoggedCount = 0;
}
