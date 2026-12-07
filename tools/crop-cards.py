"""Обрезка картинок карт по краю карты.

Картинки карт основной колоды — фото карты на сером столе; персонажи, навыки и
роли — сканы с белыми полями. Скрипт находит на картинке саму карту, выпрямляет её
(если на фото она чуть повёрнута), обрезает фон и делает скруглённые углы прозрачными.

Горизонтальные карты (оружие, автомобили, казино, засада) сохраняются в двух видах:
  main/land/<id>.png — горизонтально, для слота инвентаря в планшете и для увеличения;
  main/<id>.png      — повёрнутой на 90°, вертикально — для руки и окон выбора.

Запуск из корня проекта:  python tools/crop-cards.py <папка_с_исходниками> <папка_для_результата>
Исходники — исходные фото и сканы (как в истории git до обрезки), результат кладётся
в public/img/cards. Скрипт нужен, только если карты пересняли.
"""

import json
import math
import os
import sys
from collections import deque

import numpy as np
from PIL import Image, ImageDraw

SRC, DST = sys.argv[1], sys.argv[2]
MAX_SIDE = 900          # длинная сторона готовой карты, px (меньше весит — быстрее грузится на телефоне)
CORNER = 0.045          # радиус скругления углов — доля короткой стороны (как у настоящих карт)
INSET = 0.006           # чуть срезаем край, чтобы не осталось полоски фона

# Фото, где рядом с картой тень или стеклянный предмет касается карты:
# карту ищем только внутри этой рамки (x0, y0, x1, y1 в пикселях исходного фото).
# Пятое число — свой порог яркости, если у карты светлые места у края
ROI = {
    'main/avtomobil.png': (5, 350, 935, 945),
    'main/drobovik.png': (20, 250, 940, 845),
    'main/poluavtomat.png': (0, 200, 910, 800),
    'main/vorovstvo.png': (130, 90, 735, 1005, 185),
}

# Ровные сканы, где автоматический поиск не справляется (чёрный фон вместо белого или
# белая полоса поперёк карты): карта вырезается точно по этой рамке (x0, y0, x1, y1)
MANUAL = {
    'characters/jackie-oldman.png': (143, 37, 945, 1353),
    'skills/myuzik-holl.png': (132, 45, 766, 1073),
}


def card_mask(rgb, mode, dark=135):
    """Пиксели, которые похожи на карту, а не на фон."""
    a = rgb.astype(np.int16)
    mx, mn = a.max(axis=2), a.min(axis=2)
    if mode == 'photo':
        # фон — светло-серый стол: светлый и почти без цвета
        bright = a.mean(axis=2)
        return (bright < dark) | ((mx - mn) > 45)
    # скан на белом: всё, что не почти-белое
    return mn < 215


def largest_rect_blob(mask, step):
    """Связные области на уменьшенной сетке; берём крупнейшую, похожую по форме на карту."""
    small = mask[::step, ::step]
    h, w = small.shape
    seen = np.zeros_like(small, dtype=bool)
    best, best_score = None, 0
    for y0 in range(h):
        for x0 in np.nonzero(small[y0] & ~seen[y0])[0]:
            if seen[y0, x0]:
                continue
            q = deque([(y0, x0)])
            seen[y0, x0] = True
            pts = []
            while q:
                y, x = q.popleft()
                pts.append((y, x))
                for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < h and 0 <= nx < w and small[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        q.append((ny, nx))
            if len(pts) < 200:
                continue
            ys = np.array([p[0] for p in pts])
            xs = np.array([p[1] for p in pts])
            bh, bw = ys.max() - ys.min() + 1, xs.max() - xs.min() + 1
            if not (1.2 <= max(bh, bw) / min(bh, bw) <= 1.85):
                continue
            if len(pts) > best_score:
                best_score, best = len(pts), (xs * step, ys * step)
    return best


def min_area_rect(xs, ys):
    """Наклон, при котором прямоугольник вокруг точек самый маленький (поворот ±12°).
    Скругления углов карты на него не влияют — углы прямоугольника совпадают с углами карты."""
    pts = np.stack([xs, ys], axis=1).astype(np.float64)
    c = pts.mean(axis=0)
    p = pts - c
    best = None
    for deg in np.arange(-12, 12.01, 0.2):
        t = math.radians(deg)
        rot = p @ np.array([[math.cos(t), -math.sin(t)], [math.sin(t), math.cos(t)]])
        x0, y0 = rot.min(axis=0)
        x1, y1 = rot.max(axis=0)
        area = (x1 - x0) * (y1 - y0)
        if best is None or area < best[0]:
            best = (area, t, x0, y0, x1, y1)
    _, t, x0, y0, x1, y1 = best
    back = np.array([[math.cos(t), math.sin(t)], [-math.sin(t), math.cos(t)]])
    corners = np.array([[x0, y0], [x0, y1], [x1, y1], [x1, y0]]) @ back + c  # ЛВ, ЛН, ПН, ПВ
    return corners, (x1 - x0), (y1 - y0)


def round_corners(img):
    w, h = img.size
    r = int(min(w, h) * CORNER)
    mask = Image.new('L', (w * 4, h * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, w * 4 - 1, h * 4 - 1], radius=r * 4, fill=255)
    img = img.convert('RGBA')
    img.putalpha(mask.resize((w, h), Image.LANCZOS))
    return img


def crop_card(path, rel, mode):
    im = Image.open(path).convert('RGB')
    if rel in MANUAL:
        x0, y0, x1, y1 = MANUAL[rel]
        w, h = x1 - x0, y1 - y0
        scale = min(1.0, MAX_SIDE / max(w, h))
        return im.crop(MANUAL[rel]).resize((int(w * scale), int(h * scale)), Image.LANCZOS)
    roi = ROI.get(rel)
    mask = card_mask(np.asarray(im), mode, roi[4] if roi and len(roi) > 4 else 135)
    if roi:
        x0, y0, x1, y1 = roi[:4]
        keep = np.zeros_like(mask)
        keep[y0:y1, x0:x1] = True
        mask &= keep
    step = max(2, min(im.size) // 300)
    blob = largest_rect_blob(mask, step)
    if blob is None:
        raise RuntimeError('карта не найдена')
    xs, ys = blob
    # уточняем по полному разрешению: точки маски внутри найденной области
    x0, x1 = max(0, xs.min() - step), xs.max() + step
    y0, y1 = max(0, ys.min() - step), ys.max() + step
    yy, xx = np.nonzero(mask[y0:y1, x0:x1])
    corners, rw, rh = min_area_rect(xx + x0, yy + y0)
    # срезаем тонкую кромку, чтобы не осталось полоски фона
    c = corners.mean(axis=0)
    corners = c + (corners - c) * (1 - INSET * 2)
    rw, rh = rw * (1 - INSET * 2), rh * (1 - INSET * 2)
    scale = min(1.0, MAX_SIDE / max(rw, rh))
    size = (int(round(rw * scale)), int(round(rh * scale)))
    return im.transform(size, Image.QUAD, tuple(corners.flatten()), Image.BICUBIC)


def pattern_back(path):
    """Рубашка основной колоды — уже узор без фона: только уменьшаем (углы скруглятся при сохранении)."""
    im = Image.open(path).convert('RGB')
    s = min(1.0, MAX_SIDE / max(im.size))
    if s < 1:
        im = im.resize((int(im.width * s), int(im.height * s)), Image.LANCZOS)
    return im


def save(img, rel):
    out = os.path.join(DST, rel)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    round_corners(img).save(out, optimize=True)


jobs = []
for name in sorted(os.listdir(os.path.join(SRC, 'main'))):
    if name.endswith('.png'):
        jobs.append(('main/' + name, 'pattern' if name == 'back.png' else 'photo'))
for folder in ('characters', 'skills'):
    for name in sorted(os.listdir(os.path.join(SRC, folder))):
        if name.endswith('.png'):
            jobs.append((folder + '/' + name, 'scan'))
for role in ('detective', 'mafia', 'renegade', 'sheriff'):
    jobs.append(('role-' + role + '.png', 'scan'))

report = {'horizontal': [], 'cards': {}, 'failed': []}
for rel, mode in jobs:
    src = os.path.join(SRC, rel)
    try:
        card = pattern_back(src) if mode == 'pattern' else crop_card(src, rel, mode)
    except Exception as e:  # noqa: BLE001 — сообщаем и идём дальше
        print('!!', rel, e)
        report['failed'].append(rel)
        continue
    w, h = card.size
    report['cards'][rel] = [w, h]
    if rel.startswith('main/') and w > h:
        cid = rel[5:-4]
        report['horizontal'].append(cid)
        save(card, 'main/land/' + cid + '.png')
        save(card.transpose(Image.ROTATE_270), rel)   # на 90° по часовой — вертикально, для руки
    else:
        save(card, rel)
    print('ok', rel, mode, card.size)

with open(os.path.join(DST, 'crop-report.json'), 'w', encoding='utf-8') as f:
    json.dump(report, f, ensure_ascii=False, indent=1)
print('horizontal:', report['horizontal'])
print('failed:', report['failed'])
