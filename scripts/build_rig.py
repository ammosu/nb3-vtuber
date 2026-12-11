"""NB3 圖層 → langcore-live2d-studio 用的 47 層 rig（Python 版 process_rig.mjs）。

跟原版的差別：
- 不寫死像素座標：眉／眼／鼻／嘴用連通區塊自動找，旋轉中心從圖層實際位置算。
- 虹膜用彩度判斷（原版只認藍色虹膜）。
- 所有拆分都在 2K 原圖做，最後才縮到 864×1152 畫布。

用法: uv run --with numpy,pillow,scipy python -I scripts/build_rig.py raw2 studio/public/model
"""
import json
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

NO_BAG = "--no-bag" in sys.argv or not (Path(sys.argv[1]) / "bag.png").exists()   # 不輸出斜背包（襯衫、外套、裙子當初已補畫被包包擋住的地方）
# --bangs-shadow=濃度,位移px：瀏海投影（引擎預設 0.2,11；瀏海在眉毛上方的角色要短一點、淡一點）
BANGS_SHADOW = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--bangs-shadow=")), None)
sys.argv = [a for a in sys.argv if a != "--no-bag" and not a.startswith("--bangs-shadow=")]
SRC = Path(sys.argv[1])
OUT = Path(sys.argv[2])
PARTS = OUT / "parts"

REF_EYE_DIST = 97.06         # 原角色兩眼虹膜中心距離（畫布 px，rig.json 的 eyeL/eyeRCenter）；渲染器的位移量是照這顆頭調的
MARGIN = 24


def load(name):
    return np.asarray(Image.open(SRC / f"{name}.png").convert("RGBA")).copy()


def lum(a):
    return 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]


def sat(a):
    rgb = a[..., :3].astype(int)
    return rgb.max(-1) - rgb.min(-1)


def empty_like(a):
    return np.zeros_like(a)


def keep(a, mask):
    out = empty_like(a)
    out[mask] = a[mask]
    return out


def bbox(mask):
    ys, xs = np.nonzero(mask)
    return xs.min(), ys.min(), xs.max(), ys.max()


# ---------------------------------------------------------------- 載入
L = {n: load(n) for n in [
    "master", "back_hair", "arms", "body_inner", "skirt", "cardigan", *(["bag"] if (SRC / "bag.png").exists() else []), "ears",
    "face_base_v2", "face_cutout", "features", "expr_alt", "pout", "starry",
    "hair_sides", "bangs_only"]}
H2, W2 = L["master"].shape[:2]
A = {n: v[..., 3] > 100 for n, v in L.items()}

# 下巴（去背臉最底點）決定畫布對位
cx0, cy0, cx1, cy1 = bbox(A["face_cutout"])
chin_x2 = int(np.nonzero(A["face_cutout"][cy1])[0].mean())
MID2 = chin_x2  # 2K 中線
# 縮放：讓兩眼間距跟原角色一樣（臉寬容易量錯：原 rig 的 bounds 含留邊、臉底含被頭髮蓋住的補畫）
_f = L["features"]
_lab, _n = ndi.label(ndi.binary_dilation(_f[..., 3] > 40, iterations=3))
_sizes = ndi.sum(np.ones(_lab.shape), _lab, range(1, _n + 1))
_eye_x = []
for _i in np.argsort(_sizes)[-2:] + 1:
    _m = (_lab == _i) & (sat(_f) > 45) & (lum(_f) > 45) & (lum(_f) < 215)
    _eye_x.append(float(np.median(np.nonzero(_m)[1])))
EYE_DIST2 = abs(_eye_x[0] - _eye_x[1])
SCALE = REF_EYE_DIST / EYE_DIST2
# 畫布：包住所有圖層，左右以下巴為中線對稱
union = np.zeros_like(A["master"])
for nm in A:
    union |= A[nm]
ux0, uy0, ux1, uy1 = bbox(union)
half = max(chin_x2 - ux0, ux1 - chin_x2) * SCALE + MARGIN
CW = int(np.ceil(half)) * 2
CW = max(CW, 864)
CH = int(np.ceil((uy1 - uy0) * SCALE + MARGIN * 2))
CH += CH % 2
OFF_X = chin_x2 * SCALE - CW / 2
OFF_Y = uy0 * SCALE - MARGIN
k = 1.0  # 頭部相對原角色的大小（已用 SCALE 對齊）
print(f"SCALE={SCALE:.3f} 畫布 {CW}x{CH} 下巴 y={cy1 * SCALE - OFF_Y:.0f}")


def to_canvas(x, y):
    return x * SCALE - OFF_X, y * SCALE - OFF_Y


def to_canvas_img(a, pad=0):
    im = Image.fromarray(a)
    nw, nh = round(W2 * SCALE), round(H2 * SCALE)
    # 預乘 alpha 再縮，避免邊緣發黑
    arr = a.astype(np.float32)
    arr[..., :3] *= arr[..., 3:4] / 255
    big = np.asarray(Image.fromarray(arr.clip(0, 255).astype(np.uint8)).resize((nw, nh), Image.Resampling.LANCZOS)).astype(np.float32)
    al = big[..., 3:4]
    big[..., :3] = np.where(al > 0, big[..., :3] * 255 / np.maximum(al, 1), 0)
    big = big.clip(0, 255).astype(np.uint8)
    canvas = np.zeros((CH + 2 * pad, CW + 2 * pad, 4), np.uint8)
    ox, oy = round(OFF_X) - pad, round(OFF_Y) - pad
    sx0, sy0 = max(0, ox), max(0, oy)
    dx0, dy0 = max(0, -ox), max(0, -oy)
    w = min(nw - sx0, CW + 2 * pad - dx0)
    h = min(nh - sy0, CH + 2 * pad - dy0)
    canvas[dy0:dy0 + h, dx0:dx0 + w] = big[sy0:sy0 + h, sx0:sx0 + w]
    del im
    return canvas


saved = {}


OVER = 160  # 部件可以超出畫布這麼多 px（手伸出去時指尖不會被切掉）


def save(pid, a2k, pad=8):
    c = to_canvas_img(a2k, OVER)
    m = c[..., 3] > 6
    if not m.any():
        print("  !! 空圖層", pid)
        return None
    x0, y0, x1, y1 = bbox(m)
    x0, y0 = max(0, x0 - pad), max(0, y0 - pad)
    x1, y1 = min(c.shape[1] - 1, x1 + pad), min(c.shape[0] - 1, y1 + pad)
    Image.fromarray(c[y0:y1 + 1, x0:x1 + 1]).save(PARTS / f"{pid}.png")
    saved[pid] = {"src": f"./{OUT.name}/parts/{pid}.png",
                  "bounds": {"x": int(x0 - OVER), "y": int(y0 - OVER), "w": int(x1 - x0 + 1), "h": int(y1 - y0 + 1)}}
    return saved[pid]


def split_lr(a):
    """畫面左半 = 角色右側 (_R)。"""
    xs = np.arange(W2)[None, :]
    return keep(a, (a[..., 3] > 0) & (xs < MID2)), keep(a, (a[..., 3] > 0) & (xs >= MID2))


# ---------------------------------------------------------------- 五官分區（features）
F = L["features"]
fm = F[..., 3] > 40
lab, n = ndi.label(ndi.binary_dilation(fm, iterations=3))
comps = []
for i in range(1, n + 1):
    m = (lab == i) & fm
    if m.sum() < 12:   # 鼻子可能只是幾個像素的小點
        continue
    x0, y0, x1, y1 = bbox(m)
    comps.append(dict(i=i, m=m, x0=x0, y0=y0, x1=x1, y1=y1, cx=(x0 + x1) / 2, cy=(y0 + y1) / 2, area=int(m.sum())))
eyes = sorted(sorted(comps, key=lambda c: -c["area"])[:2], key=lambda c: c["cx"])  # [R(畫面左), L]
eye_top = min(e["y0"] for e in eyes)
eye_bot = max(e["y1"] for e in eyes)
eye_ids = {e['i'] for e in eyes}
rest = [c for c in comps if c['i'] not in eye_ids]
brows = [c for c in rest if c["cy"] < eye_top + 5]
lower = [c for c in rest if c["cy"] > eye_bot]
used = {c['i'] for c in brows + lower}
mid = [c for c in rest if c['i'] not in used]
print(f"五官區塊：眼 2、眉/摺線 {len(brows)}、中間 {len(mid)}、下方 {len(lower)}")
mouth_c = max(lower, key=lambda c: c["cy"]) if lower else None
# 閉嘴線可能斷成好幾段：跟最下面那段同一列高度的都算嘴巴
mouth_parts = [c for c in lower if mouth_c and abs(c["cy"] - mouth_c["cy"]) < 12]
nose_cands = [c for c in lower + mid if c not in mouth_parts and abs(c["cx"] - MID2) < 40]
nose_c = min(nose_cands, key=lambda c: c["cy"]) if nose_cands else None
# 眉毛：每側最上面、最寬的那條；其餘當雙眼皮摺線
brow_R = brow_L = None
crease_extra = []
for side in (0, 1):
    cand = [c for c in brows if (c["cx"] < MID2) == (side == 0)]
    if not cand:
        continue
    top = min(cand, key=lambda c: c["cy"])
    if side == 0:
        brow_R = top
    else:
        brow_L = top
    crease_extra += [c for c in cand if c is not top]
crease_extra += [c for c in mid if c is not nose_c]


def split_eye(e, crease_masks):
    m = e["m"]
    a = F
    lu, sa = lum(a), sat(a)
    rgb = a[..., :3].astype(int)
    # 虹膜候選：有彩度、暖色、中間亮度
    # 每一欄最上面的深色像素 = 上睫毛上緣；再往上的是雙眼皮摺線
    Yg = np.arange(H2)[:, None]
    darkm = m & (lu < 90)
    has = darkm.any(0)
    lash_top = np.where(has, np.argmax(darkm, 0), H2)
    crease_auto = m & (Yg < lash_top[None, :] - 1) & ~darkm
    m = m & ~crease_auto
    irisc = m & (sa > 45) & (rgb[..., 0] >= rgb[..., 2]) & (lu > 45) & (lu < 215)
    ys, xs = np.nonzero(irisc)
    # 外眼角的紅褐色睫毛也會被當成候選：中心用中位數、寬度以高度為上限（動畫虹膜是直立橢圓）
    cx, cy = float(np.median(xs)), float(np.median(ys))
    ry = max(12, np.percentile(np.abs(ys - cy), 96)) * 1.08
    rx = max(12, min(np.percentile(np.abs(xs - cx), 90), ry * 0.9))
    Y, X = np.mgrid[0:H2, 0:W2]
    d = np.hypot((X - cx) / rx, (Y - cy) / ry)
    inside = d < 1.04
    white = (lu > 205) & (sa < 45)
    dark = lu < 80
    lash = m & ~inside & ~white & (lu < 170)
    lash |= m & inside & dark & (Y < cy - ry * 0.62)          # 蓋在虹膜上緣的上睫毛
    crease = crease_auto.copy()
    for cm in crease_masks:
        crease |= cm
    hl = m & (d < 0.86) & (lu > 225) & (sa < 50) & ~lash
    hlab, hn = ndi.label(hl)
    if hn:
        sizes = ndi.sum(hl, hlab, range(1, hn + 1))
        main_id = int(np.argmax(sizes)) + 1
        hl_main = hlab == main_id
    else:
        hl_main = hl
    hl_sub = hl & ~hl_main
    iris = m & inside & ~lash & ~hl & ~(white & (d > 0.85))
    interior = m & ~lash
    # 眼白遮罩：每一欄把內部像素上下填滿（跟原版同做法），淡淡的上緣陰影
    sclera = empty_like(a)
    # 先做成遮罩：不再往上多延伸（會超出睫毛露出邊），再用開運算去掉睫毛縫隙長出來的細刺
    S = np.zeros(interior.shape, bool)
    for x in np.nonzero(interior.any(0))[0]:
        yy = np.nonzero(interior[:, x])[0]
        S[yy.min():yy.max() + 1, x] = True
    r = 4
    disk = np.hypot(*np.mgrid[-r:r + 1, -r:r + 1]) <= r
    S = ndi.binary_fill_holes(ndi.binary_opening(S, structure=disk))
    lab_s, n_s = ndi.label(S)
    if n_s > 1:
        S = lab_s == (np.argmax(ndi.sum(S, lab_s, range(1, n_s + 1))) + 1)
    for x in np.nonzero(S.any(0))[0]:
        yy = np.nonzero(S[:, x])[0]
        t0, t1 = yy.min(), yy.max()
        span = max(1, t1 - t0)
        for y in range(t0, t1 + 1):
            t = (y - t0) / span
            sh = max(0.0, 1 - t / 0.40)
            sclera[y, x] = (round(252 - sh * 28), round(250 - sh * 26), round(248 - sh * 20), 205 if y in (t0, t1) else 255)
    iris_img = keep(a, iris)
    # 高光底下補虹膜色，避免高光被物理晃開時露洞
    if hl.any():
        fill = np.median(a[iris & (lu > 90)][:, :3], axis=0) if (iris & (lu > 90)).any() else np.array([170, 110, 50])
        iris_img[hl] = np.concatenate([fill, [255]]).astype(np.uint8)
    # 下睫毛：每一欄最底下約 5px 的非白色細線（顏色淺，亮度判斷抓不到）
    has_m = m.any(0)
    bot = np.where(has_m, H2 - 1 - np.argmax(m[::-1], 0), -1)
    lower_lash = m & ~white & (Y > bot[None, :] - 5) & (bot[None, :] > cy + ry * 0.45) & (Y >= cy + ry * 0.45)
    lower_lash &= ~(irisc & inside & (lu > 70))   # 虹膜底部別切進下睫毛（視線移動時會留一片在原地）
    lash = lash | lower_lash
    iris = iris & ~lower_lash
    # 原圖眼白的淺灰陰影會落在虹膜橢圓的上角，切進來就變成一圈灰色多邊形線 → 排除低彩度的灰白像素
    iris = iris & ~((sa < 40) & (lu > 110))
    iris = ndi.binary_opening(iris, iterations=1)
    iris_img = keep(a, iris)
    # 被眼眶擋住而缺的虹膜補成完整橢圓（用最近的虹膜像素顏色），視線移動時才不會露出平切口
    full = (d < 0.98) & ~iris & ~(m & white) & ~(m & (sa < 40) & (lu > 110))   # 只補被擋住的（眼眶外、睫毛下），看得到的眼白不補
    if iris.any() and full.any():
        _, (iy, ix) = ndi.distance_transform_edt(~iris, return_indices=True)
        iris_img[full] = a[iy[full], ix[full]]
        iris_img[full, 3] = 255
        iris = iris | full
    # 邊緣羽化 1px：避免硬切的混色邊在變形時變成一條細線
    _soft = ndi.gaussian_filter(iris.astype(float), 0.7)
    iris_img[..., 3] = (np.minimum(1.0, _soft * 1.6) * iris_img[..., 3]).astype(np.uint8)
    if hl.any():
        iris_img[hl] = np.concatenate([fill, [255]]).astype(np.uint8)
    return dict(
        sclera=sclera, iris=iris_img, hl_main=keep(a, hl_main), hl_sub=keep(a, hl_sub),
        lash_up=keep(a, lash & ~lower_lash), lash_low=keep(a, lower_lash), crease=keep(a, crease),
        center=to_canvas(cx, cy), rad=(rx, ry))


eR = split_eye(eyes[0], [c["m"] for c in crease_extra if c["cx"] < MID2])
eL = split_eye(eyes[1], [c["m"] for c in crease_extra if c["cx"] >= MID2])

# ---------------------------------------------------------------- 表情 kit（閉眼＋張嘴）
E = L["expr_alt"]
em = E[..., 3] > 40
Y2 = np.arange(H2)[:, None]
X2 = np.arange(W2)[None, :]
mouth_top = (eyes[0]["y1"] + (mouth_c["y0"] if mouth_c else eye_bot + 80)) / 2
eye_closed_R = keep(E, em & (Y2 < mouth_top) & (X2 < MID2))
eye_closed_L = keep(E, em & (Y2 < mouth_top) & (X2 >= MID2))
om = em & (Y2 >= mouth_top)
lu, sa = lum(E), sat(E)
rgb = E[..., :3].astype(int)
mx0, my0, mx1, my1 = bbox(om)
mh = my1 - my0
outline = om & (lu < 95)
teeth = om & ~outline & (lu > 200) & (sa < 50) & (Y2 < my0 + mh * 0.5)
tongue = om & ~outline & ~teeth & (rgb[..., 0] > 170) & (rgb[..., 1] > 85) & (Y2 >= my0 + mh * 0.35)
cav_px = om & ~outline & ~teeth & ~tongue
lip_open = keep(E, outline)
cavity = empty_like(E)
cavity[om] = (130, 48, 60, 255)
cavity[cav_px] = E[cav_px]
teeth_img = keep(E, teeth)
tongue_img = keep(E, tongue)

# ---------------------------------------------------------------- 頭髮：從瀏海切出呆毛
B = L["bangs_only"]
bm = B[..., 3] > 100
rows = bm.sum(1)
bx0, by0, bx1, by1 = bbox(bm)
crown_y = int(np.argmax(rows > rows.max() * 0.35))  # 第一列寬度超過 35% 的地方 = 頭頂
ahoge_mask = (B[..., 3] > 0) & (Y2 < crown_y + 10)
ahoge = keep(B, ahoge_mask)
fade = np.clip(1 - (Y2 - (crown_y - 6)) / 16, 0, 1)[:, :, None] * np.ones((1, W2, 1))
ahoge[..., 3] = (ahoge[..., 3] * fade[..., 0]).astype(np.uint8)
bangs = B.copy()
bangs[ahoge_mask & (Y2 < crown_y - 6)] = 0
# 瀏海兩側在側髮開始處被 NB3 斜切，切邊的半透明像素疊在側髮上會變成一條淺色斜線：
# 跟側髮重疊的地方，讓瀏海在邊緣約 10px（2K）內漸漸變透明，底下同色的側髮會接上
_bm = bangs[..., 3] > 100
_dist = ndi.distance_transform_edt(_bm)
_over = A["hair_sides"] & _bm
_fade = np.clip(_dist / 10.0, 0, 1)
bangs[..., 3] = np.where(_over, bangs[..., 3] * _fade, bangs[..., 3]).astype(np.uint8)
ax0, ay0, ax1, ay1 = bbox(ahoge[..., 3] > 60)

# ---------------------------------------------------------------- 脖子陰影
chin_c = to_canvas(chin_x2, cy1)
BI = L["body_inner"]


def neck_shadow():
    out = empty_like(BI)
    ncx, ncy = chin_x2, cy1 - 10
    nrx, nry = 30 / SCALE, 18 / SCALE
    Y, X = np.mgrid[0:H2, 0:W2]
    dd = np.hypot((X - ncx) / nrx, (Y - ncy) / nry)
    ok = (dd < 1) & (BI[..., 3] > 120) & (BI[..., 0] > 150)
    out[ok] = (115, 82, 100, 0)
    out[..., 3][ok] = (np.power(1 - dd[ok], 1.55) * 118).astype(np.uint8)
    return out


# ---------------------------------------------------------------- 輸出
if PARTS.exists():
    shutil.rmtree(PARTS)
PARTS.mkdir(parents=True)
# 完整上臂（NB3 補畫被外套、頭髮擋住的部分，肩膀頂端是圓弧蓋）：手舉高時肩膀那端才不會變細
UPPER_FULL = (SRC / "upper_arms.png").exists()
arm_R, arm_L = split_lr(load("upper_arms") if UPPER_FULL else L["arms"])


def shoulder_pt(mask, right):
    """肩膀支點（2K 座標）。有完整上臂時取肩膀圓弧蓋的圓心，轉動時肩膀那顆「球」留在原地。"""
    x0, y0, x1, y1 = bbox(mask)
    if UPPER_FULL:
        xs = np.nonzero(mask[y0 + 60])[0]
        r = (xs.max() - xs.min()) / 2
        cy = int(y0 + r)
        xs = np.nonzero(mask[cy])[0]
        return float((xs.min() + xs.max()) / 2), float(cy)
    xs = np.nonzero(mask[y0 + 10])[0]
    return float(xs.max() - 10 if right else xs.min() + 10), float(y0 + 25)

# 手肘關節（有 forearms.png 才拆）：前臂＝NB3 前臂圖層（頂端是圓弧手肘蓋）；上臂＝手肘中心以上＋同心圓蓋
ELBOW = {}
fore_R = fore_L = None
if (SRC / "forearms.png").exists():
    _FA = load("forearms")
    fore_R, fore_L = split_lr(_FA)
    for _side, _arm, _fore in (("R", arm_R, fore_R), ("L", arm_L, fore_L)):
        _fm = _fore[..., 3] > 100
        _x0, _y0, _x1, _y1 = bbox(_fm)
        _w = np.nonzero(_fm[_y0 + 60])[0]
        _r = (_w.max() - _w.min()) / 2
        _row = np.nonzero(_fm[int(_y0 + _r)])[0]
        _ex, _ey = (_row.min() + _row.max()) / 2, _y0 + _r
        ELBOW[_side] = (_ex, _ey, _r)
        _upper = (Y2_ := np.arange(H2)[:, None]) < _ey
        _upper = _upper | (np.hypot(np.arange(W2)[None, :] - _ex, Y2_ - _ey) < _r * 0.98)
        _arm[~_upper] = 0
        # 前臂的手肘圓蓋疊在同色袖子上，邊緣的半透明像素會變成一條細弧線：重疊處邊緣約 10px 淡出
        _d = ndi.distance_transform_edt(_fm)
        _ov = _fm & (_arm[..., 3] > 100)
        _fore[..., 3] = np.where(_ov, _fore[..., 3] * np.clip(_d / 10.0, 0, 1), _fore[..., 3]).astype(np.uint8)
# 舉手揮手的差分（有 wave/ 三張才做）：NB3 依主圖重畫「右手舉起、手掌朝前」，再拆成
# wave_arm（整隻舉起的手）、wave_fore（前臂＋手，手肘端是圓弧蓋）、wave_hand（只有手掌，手腕往袖口裡延伸）。
# 拆成上臂／前臂／手掌三層，左手用鏡像。角度慣例（角色右手）：0 = 垂直往下，正 = 往畫面左（往外）。
def _pose_set(P, mirror=True):
    """舉手類差分：layers/<P>/<P>_arm, _hand（, _fore）→ <P>Upper/Fore/Hand_R/L 部件＋原生角度。"""
    if not (SRC / P / f"{P}_arm.png").exists() or not ((SRC / P / f"{P}_hand.png").exists() or (SRC / P / f"{P}_fore.png").exists()):
        return {}, None
    _wl = lambda n: np.asarray(Image.open(SRC / P / f"{P}_{n}.png").convert("RGBA")).copy()
    _WA = _wl("arm")
    _HAS_HAND = (SRC / P / f"{P}_hand.png").exists()
    _WH = _wl("hand") if _HAS_HAND else np.zeros_like(_WA)
    _am, _hm = _WA[..., 3] > 100, _WH[..., 3] > 100
    # V 字的分岔線：分岔點＝最低一列有兩段的位置，連到手肘最底點；線的外側（角色右手＝畫面左）是前臂
    if True:
        _rows = []
        _ay1 = bbox(_am)[3]
        for _y in range(_ay1, bbox(_am)[1], -2):
            _r_ = np.nonzero(_am[_y])[0]
            if len(_r_) and (np.diff(_r_) > 3).any():
                _k = np.nonzero(np.diff(_r_) > 3)[0][0]
                _rows.append((_y, (_r_[_k] + _r_[_k + 1]) / 2))
                break
        _left = None
        if _rows:
            _cy, _cx = _rows[0]
            _bx = float(np.nonzero(_am[_ay1 - 2])[0].mean())
            _by = float(_ay1)
            _Yg, _Xg = np.mgrid[0:H2, 0:W2]
            _side = (_Xg - _bx) * (_cy - _by) - (_Yg - _by) * (_cx - _bx)  # 正 = 線的一側
            _left = _side > 0 if (0 - _bx) * (_cy - _by) - 0 * (_cx - _bx) > 0 else _side < 0
    if (SRC / P / f"{P}_fore.png").exists():
        _WF = _wl("fore")
    else:
        _WF = _WA.copy()
        _WF[~_left] = 0
        print(f"{P}: 前臂用切線拆（分岔 {_cx:.0f},{_cy} → 手肘底 {_bx:.0f},{_by:.0f}）")
    _fm = _WF[..., 3] > 100
    # 手肘：前臂圖層最下方那段裡，離邊緣最遠（圓弧蓋圓心）且最靠下的點
    _dt = ndi.distance_transform_edt(_fm)
    _fx0, _fy0, _fx1, _fy1 = bbox(_fm)
    _r = float(np.percentile(_dt[_fm], 99.5))
    if not _HAS_HAND:
        # 沒有手掌圖層（手勢）：手肘＝前臂裡夠粗且最靠近上臂的點；手腕＝前臂裡離手肘最遠的點（只用來定方向）
        _ug = _am & ~ndi.binary_dilation(_fm, iterations=3)
        _ucy, _ucx = (np.array(np.nonzero(_ug)).mean(axis=1) if _ug.any() else (bbox(_am)[1], bbox(_am)[0]))
        _ys, _xs = np.nonzero(_fm & (_dt > 0.85 * _r))
        _i = np.argmin(np.hypot(_xs - _ucx, _ys - _ucy))
        _ex, _ey = float(_xs[_i]), float(_ys[_i])
        _ys, _xs = np.nonzero(_fm)
        _i = np.argmax(np.hypot(_xs - _ex, _ys - _ey))
        _wx, _wy = float(_xs[_i]), float(_ys[_i])
    else:
        # 手腕：手掌圖層藏在袖口裡的那截（手臂圖上那裡是黑色袖口）的中心；找不到就用手掌最下面 18%
        _stub = _hm & _fm & (lum(_WA) < 90)
        if _stub.sum() > 50:
            _ys, _xs = np.nonzero(_stub)
        else:
            _hy0, _hy1 = bbox(_hm)[1], bbox(_hm)[3]
            _ys, _xs = np.nonzero(_hm & (np.arange(H2)[:, None] > _hy1 - 0.18 * (_hy1 - _hy0)))
        _wx, _wy = float(_xs.mean()), float(_ys.mean())
        # 手肘：前臂圖層裡夠粗（圓弧蓋圓心附近）且離手腕最遠的點
        _ys, _xs = np.nonzero(_fm & (_dt > 0.85 * _r))
        _i = np.argmax(np.hypot(_xs - _wx, _ys - _wy))
        _ex, _ey = float(_xs[_i]), float(_ys[_i])
    if not (SRC / P / f"{P}_fore.png").exists():
        # 切線拆的前臂在手肘處是平的，圓心改用「手肘最底點往上半個袖寬」
        _r = float(np.percentile(_dt[_fm & (np.arange(H2)[:, None] < _cy - 60)], 99.5))
        _ex, _ey = _bx, _by - _r
    # 上臂＝整隻手臂扣掉前臂範圍，再補一個以手肘為圓心的圓蓋
    _Y, _X = np.mgrid[0:H2, 0:W2]
    # 上臂要完整畫到手肘（NB3 的前臂圖會多帶一截上臂；若從上臂扣掉，前臂一擺動就會露出後面的頭髮）
    # V 字（手腕明顯高過手肘，前臂往上折）才用分岔線；L 字（前臂水平）用手肘的垂直面分
    if _left is not None and (_wy - _ey) < -2 * _r:
        _upper = _am & ~_left
    else:
        # 不是 V 字（前臂沒有往上折）：以手肘為界，前臂方向那一側歸前臂
        _dx, _dy = _wx - _ex, _wy - _ey
        _upper = _am & (((_X - _ex) * _dx + (_Y - _ey) * _dy) < 0)
    _upper |= _am & (np.hypot(_X - _ex, _Y - _ey) < _r * 0.98)
    # 肩膀：上臂最上面 40px 的中心（往下 25px）
    _ux0, _uy0, _ux1, _uy1 = bbox(_upper)
    _ys, _xs = np.nonzero(_upper & (np.arange(H2)[:, None] < _uy0 + 40))
    _sx, _sy = float(_xs.mean()), float(_uy0 + 25)
    _up_img = keep(_WA, _upper)
    # 前臂：扣掉手掌的皮膚（袖口蓋住的那截手腕留給手掌圖層）
    # 手掌露在袖口外的部分（整隻手臂圖上是皮膚色的位置），連同輪廓線往外擴 4px 全部從前臂拿掉；
    # 藏在袖口裡的那截手腕（手臂圖上是黑色袖口）留給前臂，不然手腕轉動時會看到兩隻手
    _hand_vis = _hm & ((lum(_WA) > 90) | (_WA[..., 3] < 100))
    _hand_vis = ndi.binary_dilation(_hand_vis, iterations=4) & ~(_fm & (lum(_WF) < 70) & ~ndi.binary_dilation(_hand_vis, iterations=1))
    _fore_img = _WF.copy()
    _fore_img[_hand_vis] = 0
    # 剩下零星的手指輪廓碎線：只留最大的一塊
    _lab, _n = ndi.label(_fore_img[..., 3] > 20)
    if _n > 1:
        _sz = ndi.sum(np.ones_like(_lab), _lab, range(1, _n + 1))
        _fore_img[(_lab > 0) & (_lab != 1 + int(np.argmax(_sz)))] = 0
    _dfe = ndi.distance_transform_edt(_fm)
    _ov = _fm & _upper
    _fore_img[..., 3] = np.where(_ov, _fore_img[..., 3] * np.clip(_dfe / 10.0, 0, 1), _fore_img[..., 3]).astype(np.uint8)
    _hand_img = keep(_WH, _hm | (_WH[..., 3] > 0)) if _HAS_HAND else None

    def _ang(vx, vy):
        return float(np.arctan2(-vx, vy))

    # 垂下那隻手（arm_R/forearm_R）的原生角度：肩→手肘、手肘→指尖
    _rsx, _rsy = shoulder_pt(arm_R[..., 3] > 100, True)
    _rex, _rey = ELBOW["R"][0], ELBOW["R"][1]
    _ff = fore_R[..., 3] > 100
    _fy1b = bbox(_ff)[3]
    _ys, _xs = np.nonzero(_ff & (np.arange(H2)[:, None] > _fy1b - 80))
    _rtx, _rty = float(_xs.mean()), float(_ys.mean())
    _Urest = _ang(_rex - _rsx, _rey - _rsy)
    _Brest = _ang(_rtx - _rex, _rty - _rey) - _Urest
    _U0 = _ang(_ex - _sx, _ey - _sy)
    _B0 = _ang(_wx - _ex, _wy - _ey) - _U0
    _meta = {"restUpper": _Urest, "restBend": _Brest, "upper0": _U0, "bend0": _B0}
    if P == "flat":
        # NB3 為了塞進畫布把平舉的手臂畫短了：量前臂（手肘→指尖）跟垂下那隻比，
        # 記下袖子那段要拉長幾倍（手掌不拉），引擎變形時沿前臂方向拉長
        _fr = fore_R[..., 3] > 100
        _ys, _xs = np.nonzero(_fr)
        _Lrest = float(np.hypot(_xs - _rex, _ys - _rey).max())
        _ux, _uy = np.sin(-(_U0 + _B0)), np.cos(_U0 + _B0)  # 角度慣例：0 = 往下，正 = 往畫面左
        _ffm = _fore_img[..., 3] > 100
        _ys, _xs = np.nonzero(_ffm)
        _t = (_xs - _ex) * _ux + (_ys - _ey) * _uy
        _Lflat = float(_t.max())
        _skin = _ffm & (_fore_img[..., 0].astype(int) > 170) & (_fore_img[..., 0].astype(int) - _fore_img[..., 2].astype(int) > 25)
        _ys, _xs = np.nonzero(_skin)
        _tc = float(np.percentile((_xs - _ex) * _ux + (_ys - _ey) * _uy, 2)) if len(_xs) else _Lflat * 0.7
        _tc -= 40  # 袖口（羅紋）本身也不拉
        _k = 1 + max(0.0, _Lrest - _Lflat) / max(1.0, _tc - _r)
        _meta.update(stretchK=_k, stretchFrom=_r * SCALE, stretchTo=_tc * SCALE)
        print(f"flat 前臂長 {_Lflat:.0f} vs 垂下 {_Lrest:.0f}，袖子 {_r:.0f}→{_tc:.0f} 拉長 {_k:.2f} 倍")
    print(f"{P}: 肩({_sx:.0f},{_sy:.0f}) 肘({_ex:.0f},{_ey:.0f}) r={_r:.0f} 腕({_wx:.0f},{_wy:.0f}) "
          f"rest U={np.degrees(_Urest):.0f}° B={np.degrees(_Brest):.0f}°  {P} U={np.degrees(_U0):.0f}° B={np.degrees(_B0):.0f}°")

    _cx2 = float(chin_x2)

    def _mirror(a):
        f = a[:, ::-1]
        dx = int(round(2 * _cx2 - (W2 - 1)))
        out = np.zeros_like(a)
        if dx >= 0:
            out[:, dx:] = f[:, :W2 - dx]
        else:
            out[:, :W2 + dx] = f[:, -dx:]
        return out

    _mx = lambda x: 2 * _cx2 - x
    out = {f"{P}Upper_R": (_up_img, (_sx, _sy)), f"{P}Fore_R": (_fore_img, (_ex, _ey))}
    if _hand_img is not None:
        out[f"{P}Hand_R"] = (_hand_img, (_wx, _wy))
    if mirror:
        out.update({k[:-2] + "_L": (_mirror(v[0]), (_mx(v[1][0]), v[1][1])) for k, v in list(out.items())})
    return out, _meta

WAVE, WAVE_META = _pose_set("wave")
MID, MID_META = _pose_set("mid")
WAVE.update(MID)
# 平舉（手臂水平、手掌朝下）：上臂抬高、前臂接近水平時換這組
FLAT_META = None
if (SRC / "flat" / "flat_fore.png").exists():
    FLAT, FLAT_META = _pose_set("flat")
    WAVE.update(FLAT)
# 手勢（按鍵／鏡頭觸發）：只做右手；上臂放頭髮後面，前臂＋手放最上層（才能擋在臉旁、下巴下）
GESTURES = ("peace", "thumb", "chin")
GEST_FRONT = {"chin"}  # 整隻手臂擋在身體與頭髮前面的手勢，上臂也放最上層
GEST_MIRROR = {"peace", "thumb"}  # 鏡頭追手時，這兩種手形可以換到任一隻手（前臂＋手跟著手臂追蹤）
GEST = {}
GEST_META = {}
for _g in GESTURES:
    _o, _m = _pose_set(_g, mirror=_g in GEST_MIRROR)
    GEST.update(_o)
    GEST_META[_g] = _m

ear_R, ear_L = split_lr(L["ears"])
side_R, side_L = split_lr(L["hair_sides"])
star_R, star_L = split_lr(L["starry"])
nose_img = keep(F, nose_c["m"]) if nose_c else empty_like(F)
mouth_mask = np.zeros(F.shape[:2], bool)
for c in mouth_parts:
    mouth_mask |= c["m"]
mouth_closed = keep(F, mouth_mask)
brow_R_img = keep(F, brow_R["m"])
brow_L_img = keep(F, brow_L["m"])


def strip_skin(img, ref, lo=10.0, hi=45.0):
    """NB3 的五官圖層帶了一圈比臉亮的皮膚，透明邊緣又是灰白色，疊到臉上會變成一圈淡色外框（疊影）。
    先把圖層合成到底下的臉上，跟臉色差 < lo 的像素全透明、lo～hi 漸變，
    再反推顏色，讓半透明邊緣疊回去剛好等於合成結果，不留灰邊。"""
    a0 = img[..., 3:4].astype(float) / 255
    r = ref[..., :3].astype(float)
    comp = img[..., :3].astype(float) * a0 + r * (1 - a0)
    d = np.linalg.norm(comp - r, axis=-1)
    a = np.clip((d - lo) / (hi - lo), 0, 1)[..., None]
    rgb = np.where(a > 0, (comp - r * (1 - a)) / np.maximum(a, 1e-3), 0)
    out = np.zeros_like(img)
    out[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    out[..., 3] = (a[..., 0] * 255).astype(np.uint8)
    return out


pout_img = strip_skin(L["pout"], L["face_base_v2"])
nose_img = strip_skin(nose_img, L["face_base_v2"], lo=6.0, hi=30.0)

layers = [
    ("back_hair", L["back_hair"], 12), ("arm_R", arm_R, 10),
    *([("forearm_R", fore_R, 10)] if fore_R is not None else []), ("arm_L", arm_L, 10),
    *([("forearm_L", fore_L, 10)] if fore_L is not None else []),
    ("body_inner", BI, 8), ("neck_shadow", neck_shadow(), 6), ("skirt_pleated", L["skirt"], 10),
    ("jacket_torso", L["cardigan"], 10), *([("hip_pouch_ribbon_L", L["bag"], 10)] if "bag" in L else []),
    *[(pid, WAVE[pid][0], 10) for P in ("mid", "flat", "wave") for pid in (f"{P}Upper_R", f"{P}Hand_R", f"{P}Fore_R", f"{P}Upper_L", f"{P}Hand_L", f"{P}Fore_L") if pid in WAVE],
    *[(f"{g}Upper_R", GEST[f"{g}Upper_R"][0], 10) for g in GESTURES if f"{g}Upper_R" in GEST and g not in GEST_FRONT],
    ("ear_R", ear_R, 6), ("ear_L", ear_L, 6), ("face_base", L["face_base_v2"], 10), ("nose", nose_img, 4),
    ("eye_R_sclera", eR["sclera"], 6), ("eye_L_sclera", eL["sclera"], 6),
    ("eye_R_iris", eR["iris"], 6), ("eye_L_iris", eL["iris"], 6),
    ("eye_R_highlight_sub", eR["hl_sub"], 4), ("eye_L_highlight_sub", eL["hl_sub"], 4),
    ("eye_R_highlight_main", eR["hl_main"], 4), ("eye_L_highlight_main", eL["hl_main"], 4),
    ("eye_R_starry", star_R, 6), ("eye_L_starry", star_L, 6),
    ("eye_R_lashes_lower", eR["lash_low"], 4), ("eye_L_lashes_lower", eL["lash_low"], 4),
    ("eye_R_lashes_upper", eR["lash_up"], 6), ("eye_L_lashes_upper", eL["lash_up"], 6),
    ("eye_R_crease", eR["crease"], 4), ("eye_L_crease", eL["crease"], 4),
    ("eye_R_closed", eye_closed_R, 6), ("eye_L_closed", eye_closed_L, 6),
    ("mouth_cavity", cavity, 6), ("mouth_tongue", tongue_img, 6), ("mouth_teeth", teeth_img, 4),
    ("mouth_lip_open", lip_open, 6), ("mouth_pout", pout_img, 6), ("mouth_closed", mouth_closed, 6),
    ("brow_R", brow_R_img, 6), ("brow_L", brow_L_img, 6),
    ("hair_side_R", side_R, 10), ("hair_side_L", side_L, 10), ("hair_bangs", bangs, 10), ("ahoge", ahoge, 8),
    *[(f"{g}Upper_R", GEST[f"{g}Upper_R"][0], 10) for g in GESTURES if f"{g}Upper_R" in GEST and g in GEST_FRONT],
    *[(f"{g}Fore_R", GEST[f"{g}Fore_R"][0], 10) for g in GESTURES if f"{g}Fore_R" in GEST],
    *[(f"{g}Fore_L", GEST[f"{g}Fore_L"][0], 10) for g in GESTURES if f"{g}Fore_L" in GEST],
]
if NO_BAG:
    layers = [t for t in layers if t[0] != "hip_pouch_ribbon_L"]
for pid, img, pad in layers:
    save(pid, img, pad)

# ---------------------------------------------------------------- 錨點
def cpt(x, y):
    X, Y = to_canvas(x, y)
    return [X / CW, Y / CH]


chin_X, chin_Y = to_canvas(chin_x2, cy1)
headPivot = [chin_X / CW, (chin_Y - 17 * k) / CH]
neckPivot = [chin_X / CW, (chin_Y + 40 * k) / CH]
neck_base_y = chin_Y + 27 * k

hx0, hy0, hx1, hy1 = bbox(A["back_hair"])
back_pivot = cpt(chin_x2, hy0 + 0.46 * (cy1 - hy0))


def top_pivot(mask, dy=20):
    x0, y0, x1, y1 = bbox(mask)
    xs = np.nonzero(mask[y0 + 3])[0]
    return cpt(xs.mean(), y0 + dy / SCALE * 0.5)


def arm_pivot(mask, right):
    return cpt(*shoulder_pt(mask, right))


def center(mask):
    x0, y0, x1, y1 = bbox(mask)
    return cpt((x0 + x1) / 2, (y0 + y1) / 2)


mouth_center = center(mouth_mask)
repo = {p["id"]: p for p in json.load(open(Path(__file__).resolve().parent.parent / "ref" / "original_rig.json"))["parts"]}
pivots = {
    "back_hair": back_pivot,
    "arm_R": arm_pivot(arm_R[..., 3] > 100, True), "arm_L": arm_pivot(arm_L[..., 3] > 100, False),
    **{f"forearm_{_s}": cpt(_e[0], _e[1]) for _s, _e in ELBOW.items()},
    **{pid: cpt(*v[1]) for pid, v in WAVE.items()},
    **{pid: cpt(*v[1]) for pid, v in GEST.items()},
    "body_inner": neckPivot, "neck_shadow": [chin_X / CW, (chin_Y - 11) / CH],
    "skirt_pleated": top_pivot(A["skirt"], 10), "jacket_torso": top_pivot(A["cardigan"], 50),
    **({"hip_pouch_ribbon_L": top_pivot(A["bag"], 0)} if "bag" in A else {}),
    "ear_R": center(ear_R[..., 3] > 100), "ear_L": center(ear_L[..., 3] > 100),
    "face_base": headPivot, "nose": center(nose_c["m"]) if nose_c else headPivot,
    "brow_R": center(brow_R["m"]), "brow_L": center(brow_L["m"]),
    "hair_side_R": top_pivot(side_R[..., 3] > 100, 30), "hair_side_L": top_pivot(side_L[..., 3] > 100, 30),
    "hair_bangs": cpt(chin_x2, crown_y + 0.2 * (cy1 - crown_y)),
    "ahoge": cpt((ax0 + ax1) / 2, ay1),
}
clip = {"neck_shadow": "body_inner"}
for s, e in (("R", eR), ("L", eL)):
    c = [e["center"][0] / CW, e["center"][1] / CH]
    for part in ("sclera", "iris", "highlight_sub", "highlight_main", "starry", "lashes_lower", "lashes_upper", "crease", "closed"):
        pivots[f"eye_{s}_{part}"] = c
    for part in ("iris", "highlight_sub", "highlight_main", "starry"):
        clip[f"eye_{s}_{part}"] = f"eye_{s}_sclera"
for part in ("cavity", "tongue", "teeth", "lip_open", "pout", "closed"):
    pivots[f"mouth_{part}"] = mouth_center
for part in ("tongue", "teeth"):
    clip[f"mouth_{part}"] = "mouth_cavity"

parts = []
for z, (pid, _, _) in enumerate(layers):
    if pid not in saved:
        continue
    if pid.startswith("flat"):
        r = {"name": ("Right" if pid.endswith("R") else "Left") + " Horizontal " + {"Upper": "Upper Arm", "Fore": "Forearm", "Hand": "Hand"}[pid[4:-2]],
             "nameZh": "", "group": "body", "meshCols": 16, "meshRows": 6}
    elif pid in GEST:
        r = {"name": "Gesture " + pid, "nameZh": "", "group": "body", "meshCols": 6, "meshRows": 8}
    elif pid in WAVE:
        _P = "wave" if pid.startswith("wave") else "flat" if pid.startswith("flat") else "mid"
        r = {"name": ("Right" if pid.endswith("R") else "Left") + {"wave": " Waving ", "flat": " Horizontal ", "mid": " Half-raised "}[_P] + {"Upper": "Upper Arm", "Fore": "Forearm", "Hand": "Hand"}[pid[len(_P):-2]],
             "nameZh": "", "group": "body", "meshCols": 6, "meshRows": 8}
    else:
        r = repo[pid] if pid in repo else {**repo[pid.replace("forearm", "arm")], "name": ("Right" if pid.endswith("R") else "Left") + " Forearm & Hand"}
    p = {"id": pid, "name": r["name"], "nameZh": r["nameZh"], "group": r["group"], "zIndex": z,
         "pivot": [float(v) for v in pivots[pid]], "meshCols": r["meshCols"], "meshRows": r["meshRows"]}
    if pid == "jacket_torso":
        # 外套肩膀要跟著抬手的手臂一起轉（肩線接到袖子上緣），網格要夠密才轉得平順
        p["meshCols"], p["meshRows"] = 22, 30
    if pid in clip:
        p["clipBy"] = clip[pid]
    p.update(saved[pid])
    p.update(visible=True, opacity=1)
    parts.append(p)

# 名稱改成這個角色的
rename = {"jacket_torso": ("Sage Knit Cardigan", "鼠尾草綠針織外套"), "hip_pouch_ribbon_L": ("Canvas Shoulder Bag", "帆布斜背包"),
          "skirt_pleated": ("Brown A-line Skirt", "咖啡色 A 字裙"), "body_inner": ("Blouse, Neck & Legs", "襯衫、脖子與腿")}
for p in parts:
    if p["id"] in rename:
        p["name"], p["nameZh"] = rename[p["id"]]

ZH = {
    "back_hair": "後髮（三段擺錘）", "arm_R": "右手臂與針織袖", "arm_L": "左手臂與針織袖",
    "forearm_R": "右前臂與手", "forearm_L": "左前臂與手",
    "waveUpper_R": "右手揮手・上臂", "waveFore_R": "右手揮手・前臂", "waveHand_R": "右手揮手・手掌",
    "waveUpper_L": "左手揮手・上臂", "waveFore_L": "左手揮手・前臂", "waveHand_L": "左手揮手・手掌",
    "midUpper_R": "右手抬到一半・上臂", "midFore_R": "右手抬到一半・前臂", "midHand_R": "右手抬到一半・手掌",
    "midUpper_L": "左手抬到一半・上臂", "midFore_L": "左手抬到一半・前臂", "midHand_L": "左手抬到一半・手掌",
    "flatUpper_R": "右手平舉・上臂", "flatFore_R": "右手平舉・前臂", "flatHand_R": "右手平舉・手掌",
    "flatUpper_L": "左手平舉・上臂", "flatFore_L": "左手平舉・前臂", "flatHand_L": "左手平舉・手掌",
    "peaceUpper_R": "比V・上臂", "peaceFore_R": "比V・前臂與手", "thumbUpper_R": "比讚・上臂", "thumbFore_R": "比讚・前臂與手",
    "chinUpper_R": "托腮・上臂", "chinFore_R": "托腮・前臂與手",
    "peaceFore_L": "左手比V・前臂與手", "thumbFore_L": "左手比讚・前臂與手",
    "body_inner": "襯衫、脖子與腿", "neck_shadow": "下巴頸部陰影", "skirt_pleated": "咖啡色 A 字裙",
    "jacket_torso": "鼠尾草綠針織外套", "hip_pouch_ribbon_L": "帆布斜背包", "ear_R": "右耳", "ear_L": "左耳",
    "face_base": "臉部底模（無五官）", "nose": "鼻子",
    "mouth_cavity": "口腔（遮罩）", "mouth_tongue": "舌頭", "mouth_teeth": "上排牙齒", "mouth_lip_open": "張嘴唇線",
    "mouth_pout": "O 型嘟嘴", "mouth_closed": "閉嘴微笑", "brow_R": "右眉", "brow_L": "左眉",
    "hair_side_R": "右側髮（三段擺錘）", "hair_side_L": "左側髮（三段擺錘）", "hair_bangs": "瀏海與頭頂", "ahoge": "呆毛",
}
EYE = {"sclera": "眼白（遮罩）", "iris": "虹膜", "highlight_sub": "次高光", "highlight_main": "主高光", "starry": "星星眼",
       "lashes_lower": "下睫毛", "lashes_upper": "上睫毛", "crease": "雙眼皮", "closed": "閉眼"}
for p in parts:
    pid = p["id"]
    if pid.startswith("eye_"):
        _, side, rest = pid.split("_", 2)
        p["nameZh"] = ("右眼" if side == "R" else "左眼") + EYE[rest]
    else:
        p["nameZh"] = ZH[pid]
    if ELBOW and pid in ("arm_R", "arm_L"):
        p["nameZh"] = ("右" if pid == "arm_R" else "左") + "上臂與袖子"
        p["name"] = ("Right" if pid == "arm_R" else "Left") + " Upper Arm"

manifest = {
    "modelName": "NB3 VTuber · Original Character",
    "version": "0.2.0-nb3-vtuber",
    "canvasWidth": CW, "canvasHeight": CH,
    "headPivot": headPivot, "neckPivot": neckPivot, "neckBaseY": neck_base_y,
    "eyeLCenter": [eL["center"][0] / CW, eL["center"][1] / CH],
    "eyeRCenter": [eR["center"][0] / CW, eR["center"][1] / CH],
    "mouthCenter": mouth_center,
    "parts": parts,
}
if WAVE_META:
    manifest["waveArm"] = WAVE_META
if MID_META:
    manifest["midArm"] = MID_META
if FLAT_META:
    manifest["flatArm"] = FLAT_META
if GEST_META:
    manifest["gestArm"] = GEST_META
if BANGS_SHADOW:
    _o, _dy = (float(v) for v in BANGS_SHADOW.split(","))
    manifest.update(bangsShadowOpacity=_o, bangsShadowDy=_dy)
(OUT / "rig.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
Image.fromarray(to_canvas_img(L["master"])).save(OUT / "master_front.png")
print(f"寫出 {len(parts)} 層；chin=({chin_X:.0f},{chin_Y:.0f}) neckBaseY={neck_base_y:.0f} 眼R={eR['center']} 眼L={eL['center']}")

# ---------------------------------------------------------------- 驗證合成圖：左 中性、右 閉眼＋張嘴＋星星眼
_WAVE_IDS = set(WAVE) | set(GEST)
neutral_skip = _WAVE_IDS | {"eye_R_closed", "eye_L_closed", "eye_R_starry", "eye_L_starry", "mouth_cavity", "mouth_tongue",
                "mouth_teeth", "mouth_lip_open", "mouth_pout", "neck_shadow"}
alt_skip = _WAVE_IDS | {"eye_R_iris", "eye_L_iris", "eye_R_sclera", "eye_L_sclera", "eye_R_highlight_main", "eye_L_highlight_main",
            "eye_R_highlight_sub", "eye_L_highlight_sub", "eye_R_lashes_upper", "eye_L_lashes_upper", "eye_R_lashes_lower",
            "eye_L_lashes_lower", "eye_R_crease", "eye_L_crease", "mouth_closed", "mouth_pout", "neck_shadow", "eye_R_starry", "eye_L_starry"}
comp = Image.new("RGBA", (CW * 3, CH), (40, 44, 60, 255))
for col, skip in ((1, neutral_skip), (2, alt_skip)):
    for p in parts:
        if p["id"] in skip:
            continue
        im = Image.open(PARTS / f"{p['id']}.png").convert("RGBA")
        comp.alpha_composite(im, (col * CW + p["bounds"]["x"], p["bounds"]["y"]))
mast = Image.open(OUT / "master_front.png").convert("RGBA")
comp.alpha_composite(mast, (0, 0))
comp.convert("RGB").save(Path(sys.argv[3]) if len(sys.argv) > 3 else OUT / "verify.png")
