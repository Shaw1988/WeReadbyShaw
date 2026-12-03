"""
重新生成 ICO：解决小尺寸图标（16×16/32×32）边缘半透明像素在白桌面上显白的问题。
策略：源图加 padding 居中 → LANCZOS 缩放 → 硬抗锯齿（alpha<128 置 0）→ 写入 ICO。
"""
from PIL import Image
import io, os

src_path = os.path.join(os.path.dirname(__file__), 'icon-src.png')
out_path = os.path.join(os.path.dirname(__file__), 'icon.ico')

# 读源 PNG
src = Image.open(src_path).convert('RGBA')
print(f'源图: {src.size}, alpha 范围: {src.getchannel("A").getextrema()}')

# 第一步：裁掉真正的透明区域，得到图形的紧凑边界
w, h = src.size
min_x, min_y, max_x, max_y = w, h, -1, -1
for y in range(h):
    for x in range(w):
        a = src.getpixel((x, y))[3]
        if a > 8:  # 只要有一点不透明就算
            min_x = min(min_x, x); min_y = min(min_y, y)
            max_x = max(max_x, x); max_y = max(max_y, y)

if max_x < 0:
    raise RuntimeError('源图里没有内容')

pad = 4  # 裁完后再各留 4px 呼吸空间
min_x = max(0, min_x - pad); min_y = max(0, min_y - pad)
max_x = min(w - 1, max_x + pad); max_y = min(h - 1, max_y + pad)
cw, ch = max_x - min_x + 1, max_y - min_y + 1
print(f'裁切: {cw}×{ch}')

cropped = src.crop((min_x, min_y, max_x + 1, max_y + 1))

# 第二步：放到正方形透明画布上，居中
side = max(cw, ch)
canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
ox = (side - cw) // 2; oy = (side - ch) // 2
canvas.paste(cropped, (ox, oy))
print(f'画布: {side}×{side}')

# 第三步：生成各尺寸，每个尺寸都先缩到略小再居中（留出 10% padding）
# 这样小尺寸下图不会顶到边缘，抗锯齿更干净
sizes = [256, 128, 64, 48, 32, 16]
png_blobs = []

for sz in sizes:
    target = sz  # ICO 目标尺寸
    # 图形占比：256px 时占 85%，16px 时占 95%（越小越要占满）
    fill = 0.95 if sz <= 32 else (0.90 if sz <= 64 else 0.85)
    inner = max(8, int(target * fill))  # 图形实际大小
    # 先把 canvas 缩到 inner，再放到 target 画布上居中
    if inner == target:
        resized = canvas.resize((target, target), Image.LANCZOS)
    else:
        inner_img = canvas.resize((inner, inner), Image.LANCZOS)
        resized = Image.new('RGBA', (target, target), (0, 0, 0, 0))
        resized.paste(inner_img, ((target - inner) // 2, (target - inner) // 2))

    # 硬抗锯齿：alpha < 128 设为 0，其余保持不变
    a = resized.getchannel('A')
    a = a.point(lambda v: 255 if v >= 128 else 0)
    resized.putalpha(a)

    # 验证
    ax = resized.getchannel('A').getextrema()
    corner = resized.getpixel((0, 0))[3]
    center = resized.getpixel((target // 2, target // 2))[3]
    print(f'  {sz}×{sz}: alpha {ax}, corner_a={corner}, center_a={center}')

    buf = io.BytesIO()
    resized.save(buf, format='PNG')
    png_blobs.append((sz, buf.getvalue()))

# 第四步：写 ICO
with open(out_path, 'wb') as f:
    f.write((0).to_bytes(2, 'little'))   # reserved
    f.write((1).to_bytes(2, 'little'))   # type 1 = ICO
    f.write(len(sizes).to_bytes(2, 'little'))

    # 先写目录，image 数据紧跟在目录之后
    offset = 6 + 16 * len(sizes)
    for sz, data in png_blobs:
        dim = 0 if sz >= 256 else sz
        f.write(dim.to_bytes(1, 'little'))   # width
        f.write(dim.to_bytes(1, 'little'))   # height
        f.write((0).to_bytes(1, 'little'))   # color count
        f.write((0).to_bytes(1, 'little'))   # reserved
        f.write((1).to_bytes(2, 'little'))   # color planes
        f.write((32).to_bytes(2, 'little'))  # bpp
        f.write(len(data).to_bytes(4, 'little'))
        f.write(offset.to_bytes(4, 'little'))
        offset += len(data)

    for sz, data in png_blobs:
        f.write(data)

print(f'\nICO 写入: {out_path}')
print(f'文件大小: {os.path.getsize(out_path)} bytes')
