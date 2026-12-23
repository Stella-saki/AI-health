#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""暖阳伴三端图标生成器
用法：python scripts/gen-icons.py
输出：assets/icons/<variant>/mipmap-*/{ic_launcher,ic_launcher_round,ic_launcher_foreground}.png
      以及 assets/icons/<variant>/colors_snippet.txt（主色）
变体：user=暖阳伴(橙) / volunteer=暖阳志愿者(绿) / admin=暖阳员工端(蓝)
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'assets', 'icons')

VARIANTS = {
    'user':      {'color': (245, 135, 31),  'text': '暖'},
    'volunteer': {'color': (82, 196, 26),   'text': '志'},
    'admin':     {'color': (24, 144, 255),  'text': '管'},
}
# mipmap 目录 -> 边长(px)
SIZES = {
    'mipmap-mdpi': 48, 'mipmap-hdpi': 72, 'mipmap-xhdpi': 96,
    'mipmap-xxhdpi': 144, 'mipmap-xxxhdpi': 192,
}
FONT_CANDIDATES = [
    r'C:\Windows\Fonts\msyhbd.ttc', r'C:\Windows\Fonts\msyh.ttc',
    r'C:\Windows\Fonts\simhei.ttf', r'C:\Windows\Fonts\simsun.ttc',
]


def load_font(size):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def draw_centered_text(draw, canvas_size, char, fill, ratio=0.52):
    font = load_font(int(canvas_size * ratio))
    bbox = draw.textbbox((0, 0), char, font=font)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = (canvas_size - w) / 2 - bbox[0]
    y = (canvas_size - h) / 2 - bbox[1]
    draw.text((x, y), char, font=font, fill=fill)


def make_square(size, color, char):
    """完整图标：圆角方块 + 白字（兼容 Android 7 及以下）"""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    radius = int(size * 0.22)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=color + (255,))
    draw_centered_text(d, size, char, (255, 255, 255, 255), ratio=0.5)
    return img


def make_round(size, color, char):
    """圆形图标"""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([0, 0, size - 1, size - 1], fill=color + (255,))
    draw_centered_text(d, size, char, (255, 255, 255, 255), ratio=0.46)
    return img


def make_foreground(size, char):
    """自适应图标前景：透明底 + 白字（占中间安全区）"""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    draw_centered_text(d, size, char, (255, 255, 255, 255), ratio=0.38)
    return img


def main():
    for variant, cfg in VARIANTS.items():
        color, char = cfg['color'], cfg['text']
        base = os.path.join(OUT, variant)
        for folder, size in SIZES.items():
            target = os.path.join(base, folder)
            os.makedirs(target, exist_ok=True)
            make_square(size, color, char).save(os.path.join(target, 'ic_launcher.png'))
            make_round(size, color, char).save(os.path.join(target, 'ic_launcher_round.png'))
            make_foreground(size, char).save(os.path.join(target, 'ic_launcher_foreground.png'))
        with open(os.path.join(base, 'colors_snippet.txt'), 'w', encoding='utf-8') as f:
            f.write('#%02X%02X%02X' % color)
        print('[icons] %s -> %s (%s)' % (variant, base, '#%02X%02X%02X' % color))


if __name__ == '__main__':
    main()
