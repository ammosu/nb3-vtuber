"""量 NB3 拆出的圖層跟主圖差多少像素。

做法：只看圖層不透明 (alpha>200) 的像素，對主圖做平移＋等比縮放搜尋，
找讓「顏色差 < 門檻的像素比例」(inlier) 最高的 (scale, dx, dy)。
被遮住的部位（後髮、臉底被五官蓋住處）本來就對不到，用 inlier 比例而非平均誤差，
所以不受影響。

用法: python3 -I check_align.py master.png layer1.png [layer2.png ...]
"""
import sys
import numpy as np
from PIL import Image

TOL = 40  # RGB 每通道平均差門檻


def load(p):
    return np.asarray(Image.open(p).convert("RGBA")).astype(np.float32)


def resample(img, s):
    """以畫布中心等比縮放 s 倍，回傳同尺寸。"""
    if abs(s - 1) < 1e-6:
        return img
    h, w = img.shape[:2]
    im = Image.fromarray(img.astype(np.uint8))
    nw, nh = round(w * s), round(h * s)
    big = np.asarray(im.resize((nw, nh), Image.BICUBIC)).astype(np.float32)
    out = np.zeros_like(img)
    ox, oy = (nw - w) // 2, (nh - h) // 2
    if s > 1:
        out[:] = big[oy:oy + h, ox:ox + w]
    else:
        out[-oy:-oy + nh, -ox:-ox + nw] = big
    return out


def score(master, layer, dx, dy, step):
    """layer 平移 (dx,dy) 後跟 master 比；回傳 inlier 比例。"""
    h, w = master.shape[:2]
    ys, xs = np.nonzero(layer[::step, ::step, 3] > 200)
    ys, xs = ys * step, xs * step
    ty, tx = ys + dy, xs + dx
    ok = (ty >= 0) & (ty < h) & (tx >= 0) & (tx < w)
    ys, xs, ty, tx = ys[ok], xs[ok], ty[ok], tx[ok]
    m = master[ty, tx]
    l = layer[ys, xs]
    diff = np.abs(m[:, :3] - l[:, :3]).mean(1)
    inl = (diff < TOL) & (m[:, 3] > 200)
    return inl.mean(), len(ys)


def search(master, layer):
    best = (-1, 1.0, 0, 0)
    # 粗搜：縮放 0.94~1.06、平移 ±48 px，每 4 px
    for s in np.arange(0.94, 1.061, 0.01):
        L = resample(layer, s)
        for dy in range(-48, 49, 4):
            for dx in range(-48, 49, 4):
                sc, _ = score(master, L, dx, dy, 6)
                if sc > best[0]:
                    best = (sc, s, dx, dy)
    # 細搜
    _, s0, x0, y0 = best
    for s in np.arange(s0 - 0.008, s0 + 0.0081, 0.002):
        L = resample(layer, s)
        for dy in range(y0 - 4, y0 + 5):
            for dx in range(x0 - 4, x0 + 5):
                sc, _ = score(master, L, dx, dy, 2)
                if sc > best[0]:
                    best = (sc, s, dx, dy)
    return best


if __name__ == "__main__":
    master = load(sys.argv[1])
    for p in sys.argv[2:]:
        layer = load(p)
        if layer.shape != master.shape:
            print(p, "尺寸不同", layer.shape, master.shape)
            layer = np.asarray(Image.fromarray(layer.astype(np.uint8)).resize(master.shape[1::-1], Image.BICUBIC)).astype(np.float32)
        raw, n = score(master, layer, 0, 0, 2)
        sc, s, dx, dy = search(master, layer)
        print(f"{p}: 原位 inlier={raw:.3f}  最佳 scale={s:.3f} dx={dx:+d} dy={dy:+d} inlier={sc:.3f} (n={n})")
