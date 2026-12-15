#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""真实截图打码: 遮盖敏感文字区域, 用相同样式写上中性文案。
策略: 从遮盖区域边缘采样背景色 -> 填充 -> 以原字号/字重/颜色重绘文字。
favicon / 布局 / 时间标签全部保留, 成品看起来就是原生截图。

用法:
  python3 scripts/site/redact.py --input /path/to/raw_shots_dir --output site/shots
  python3 scripts/site/redact.py --input raw.png --output site/shots/redacted.png --preset window
"""
from pathlib import Path
import argparse
import sys
import tempfile
from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO / 'site/shots'
PF = '/System/Library/Fonts/Hiragino Sans GB.ttc'


def font(size, weight=1):
    # Hiragino Sans GB.ttc 索引: 0=Regular(W3) 1=Semibold(W6)
    if Path(PF).exists():
        return ImageFont.truetype(PF, size, index=min(weight, 1))
    return ImageFont.load_default()


def cover(draw, img, box, pad=2):
    """用区域左缘采样的背景色填充遮盖矩形(处理选中行/普通行两种底色)"""
    x0, y0, x1, y1 = box
    sx = max(0, x0 - 6)
    strip = img.crop((sx, y0, sx + 2, y1))
    colors = strip.getcolors(9999)
    bg = max(colors)[1] if colors else (255, 255, 255)
    draw.rectangle([x0 - pad, y0 - pad, x1 + pad, y1 + pad], fill=bg)
    return bg


def text(draw, xy, s, size, color, weight=1):
    draw.text(xy, s, font=font(size, weight), fill=color)


# 颜色(与截图一致)
TITLE = (8, 9, 10)
URL = (156, 163, 175)
TIME_HOT = (21, 128, 61)
TIME_INFO = (94, 106, 210)
TIME_MID = (156, 163, 175)
GROUP = (94, 106, 130)
DANGER = (220, 38, 38)


def process(src_path: Path, out_path: Path, ops):
    img = Image.open(src_path).convert('RGB')
    draw = ImageDraw.Draw(img)
    for op in ops:
        kind = op[0]
        if kind == 'cover':
            _, box, pad = op
            cover(draw, img, box, pad)
        elif kind == 'text':
            _, xy, s, size, color, weight = op
            text(draw, xy, s, size, color, weight)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path)
    print('✓', out_path)


def build_presets():
    # ============ 1. 当前窗口视图 ============
    # 行结构: 每行高约 86px, 标题 y0, URL y0+42
    rows1 = [
        (196, 238, 'Tab Group Search — 几百个标签页,一个弹窗管好', 'github.com/cheney12138/tab-group-control'),
        (282, 324, 'React 官方文档 · Hooks 参考', 'react.dev'),
        (368, 410, 'TypeScript · Utility Types', 'typescriptlang.org'),
        (454, 496, 'MDN · Array.prototype 方法速查', 'developer.mozilla.org'),
        (540, 582, 'Vite · 快速上手指南', 'vitejs.dev'),
        (626, 668, 'Vue.js · 响应式基础', 'cn.vuejs.org'),
        (712, 754, 'Web.dev · Core Web Vitals', 'web.dev'),
        (798, 840, 'Cargo · Rust Package Registry', 'crates.io'),
        (884, 926, 'Your Repositories', 'github.com'),
    ]
    ops_window = []
    for y0, y1, t, u in rows1:
        ops_window.append(('cover', (105, y0, 870, y0 + 34), 2))
        ops_window.append(('text', (105, y0), t, 29, TITLE, 1))
        ops_window.append(('cover', (105, y1, 620, y1 + 28), 2))
        ops_window.append(('text', (105, y1), u, 24, URL, 1))

    # ============ 2. 分组视图 ============
    ops_group = [
        ('cover', (120, 296, 260, 336), 2), ('text', (120, 296), '工作', 29, TITLE, 2),
        ('cover', (120, 383, 260, 423), 2), ('text', (120, 383), '学习', 29, TITLE, 2),
        ('cover', (120, 470, 260, 510), 2), ('text', (120, 470), '娱乐', 29, TITLE, 2),
        ('cover', (140, 570, 660, 596), 2), ('text', (140, 568), 'music.163.com', 24, URL, 1),
        ('cover', (140, 656, 660, 682), 2), ('text', (140, 654), 'bilibili.com', 24, URL, 1),
        ('cover', (140, 742, 660, 768), 2), ('text', (140, 740), 'youtube.com', 24, URL, 1),
    ]

    # ============ 3. 右键菜单 ============
    ops_ctx = [
        ('cover', (120, 383, 260, 423), 2), ('text', (120, 383), '工作', 29, TITLE, 2),
        ('cover', (498, 786, 800, 822), 2), ('text', (498, 786), '关闭「工作」全部标签 (29)', 27, DANGER, 1),
        ('cover', (498, 868, 720, 904), 2), ('text', (498, 868), '归档「工作」分组', 27, TITLE, 1),
        ('cover', (140, 438, 470, 472), 2), ('text', (140, 436), 'JavaScript Info · 现代教程', 26, TITLE, 1),
        ('cover', (140, 524, 470, 558), 2), ('text', (140, 522), 'CSS Grid 布局完全指南', 26, TITLE, 1),
        ('cover', (140, 610, 470, 644), 2), ('text', (140, 608), '前端性能优化清单', 26, TITLE, 1),
        ('cover', (140, 696, 470, 730), 2), ('text', (140, 694), '浏览器扩展开发参考手册', 26, TITLE, 1),
        ('cover', (140, 1004, 470, 1038), 2), ('text', (140, 1002), '第二节:设计实践-下', 26, TITLE, 1),
    ]

    # ============ 4. 已归档 ============
    ops_archives = [
        ('cover', (108, 240, 200, 276), 2), ('text', (108, 240), '工作', 27, TITLE, 2),
    ]

    # ============ 5. 规则编辑器 ============
    ops_rules = [
        ('cover', (96, 582, 260, 618), 2), ('text', (96, 580), '工作', 27, GROUP, 2),
        ('cover', (96, 744, 260, 780), 2), ('text', (96, 742), '学习', 27, GROUP, 2),
        ('cover', (96, 634, 296, 668), 1), ('text', (96, 636), 'github.com', 24, (94, 106, 130), 1),
        ('cover', (96, 800, 330, 834), 1), ('text', (96, 802), 'zhihu.com', 24, (94, 106, 130), 1),
        ('cover', (340, 800, 640, 834), 1), ('text', (340, 802), 'douban.com', 24, (94, 106, 130), 1),
        ('cover', (96, 862, 330, 896), 1), ('text', (96, 864), 'wikipedia.org', 24, (94, 106, 130), 1),
    ]

    return {
        'window': ('real-window.png', ops_window),
        'group': ('real-group.png', ops_group),
        'contextmenu': ('real-contextmenu.png', ops_ctx),
        'archives': ('real-archives.png', ops_archives),
        'rules': ('real-rules.png', ops_rules),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description='Redact sensitive text regions in extension screenshots.')
    parser.add_argument('--input', '-i', default=tempfile.gettempdir(), help='Input screenshot file or directory')
    parser.add_argument('--output', '-o', default=str(DEFAULT_OUT), help='Output file or directory')
    parser.add_argument('--preset', '-p', choices=['window', 'group', 'contextmenu', 'archives', 'rules'],
                        help='Preset redaction mask to apply when --input is a single file')
    args = parser.parse_args(argv)

    presets = build_presets()
    in_path = Path(args.input)
    out_path = Path(args.output)

    if in_path.is_file():
        preset_key = args.preset or 'window'
        default_name, ops = presets[preset_key]
        target = out_path / default_name if out_path.is_dir() else out_path
        process(in_path, target, ops)
        return 0

    if not in_path.is_dir():
        print(f'Input path not found: {in_path}', file=sys.stderr)
        return 1

    targets = [args.preset] if args.preset else list(presets.keys())
    processed = 0
    for key in targets:
        out_name, ops = presets[key]
        candidate = in_path / out_name
        if candidate.exists():
            process(candidate, out_path / out_name, ops)
            processed += 1
    if processed == 0:
        print(f'No matching raw screenshots found in {in_path} (expected e.g. real-window.png).', file=sys.stderr)
        return 1
    print('done')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
