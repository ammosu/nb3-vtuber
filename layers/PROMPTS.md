# NB3 主圖與圖層 prompt（候選 4，薄荷綠髮）

AI Studio NB3，Images only、3:4、2K、Transparent、Thinking High、Grounding 關。2026-12-11。

## 主圖
Original anime character design for a VTuber Live2D rigging master sheet. A cheerful young woman with long straight mint-teal hair with lighter tips. Bright orange eyes. Short straight-cut front bangs that end clearly ABOVE the eyebrows so both eyebrows are fully visible, two separate long side locks framing the face and hanging in front of the shoulders, one small ahoge, the rest of the hair falls behind the shoulders and back. Outfit: an open black hoodie-style zip jacket WITHOUT a hood worn over a plain white t-shirt with a round neckline, and a red plaid high-waisted A-line skirt. NO accessories at all: no bag, no strap, no hat, no hair clips or ornaments, no glasses, no jewelry, no belt, no logo, nothing crossing the torso. Full body from head to mid-thigh, perfectly front-facing, symmetrical relaxed A-pose with both arms held clearly away from the torso so the sleeves never touch or overlap the body, elbows very slightly bent, hands open and relaxed. Neutral expression: eyes wide open looking straight at the viewer, relaxed closed mouth drawn as a short, nearly straight line (not smiling), relaxed eyebrows. No cheek blush. Flat even lighting, clean anime cel shading, crisp dark lineart. Character centered horizontally, head near the top third. Transparent background, no shadow on the ground, no text.

（候選 1–4 見 cand/candidates.jpg；1–3 只換髮色、眼睛、服裝）

## 圖層
前綴：Layer extraction for Live2D rigging. Use the attached character image [in my FIRST message (not your previous outputs)] as the exact reference. Keep the exact same canvas size, and keep every kept pixel at exactly the same position and scale as in the reference (pixel-aligned; do not move, rescale or recrop). Everything else fully transparent.

各層描述沿用 [nb3-live2d 的 prompts.md](https://github.com/ammosu/nb3-live2d/blob/main/medium/prompts.md)，服裝字詞換成黑外套／白 T 恤／紅格裙，沒有包包。extra/forearms.png 是前臂＋手（揮手用，尚未接進 rig）。

對齊：face_cutout/features/bangs_only/hair_sides/arms/cardigan/body_inner/skirt 最佳位移皆 0 px。

## 舉手揮手差分（wave/，2026-12-11，pang2258 帳號）
設定同上。全部 0 px 對齊（wave_master 對 master、各圖層對 wave_master）。

- `wave_master.png`（上傳 master）：Pose edit for Live2D rigging. … Redraw the SAME character, identical in every way … EXCEPT the arm on the viewer's LEFT side (her right arm): raise it in a friendly greeting wave. … the elbow is bent so the forearm points almost straight up, and the open hand is at about head height … The hand is open with the palm facing the viewer and the five fingers spread naturally …
- `wave_arm.png`（同一對話）：Output ONLY her raised waving arm … Where the long mint hair passes in front of the sleeve, repaint the hidden part …
- `wave_hand.png`：Output ONLY her open waving HAND … Extend the wrist slightly down so it would continue under the ribbed sleeve cuff …
- `wave_fore.png`：Output ONLY the FOREARM … At the elbow end, close the sleeve with a smooth rounded elbow cap …

`build_rig.py` 拆成 waveUpper／waveFore／waveHand（左手鏡像），rig.json 的 `waveArm` 記錄兩組圖的原生角度；前臂舉過水平後引擎從垂下的手換成這組。

## 抬到一半差分（mid/，2026-12-11，pang2258 帳號）
- `mid_master.png`（上傳 master；同一對話第二次）：… caught at the very START of raising her hand: the upper arm hangs straight down beside her body; the elbow is bent at a right angle at waist height; the forearm points straight OUT to the side, HORIZONTAL … the open relaxed hand turns so the palm half faces the viewer …（第一次手抬太高、前臂約 45°，太接近舉手，沒用）
- `mid_arm.png`、`mid_fore.png`、`mid_hand.png`：同 wave 的三種拆法。皆 0 px 對齊。

引擎依前臂角度在「垂下／抬到一半／舉手」三組間硬切換（有遲滯，不做半透明交疊）；上臂三組都用垂下那隻，差分只換前臂與手掌並接在同一個手肘上。

## 手勢差分（peace／thumb／chin，2026-12-11，pang2258 帳號）
每個手勢：上傳 master → `<g>_master`（Pose edit … EXCEPT her right arm: PEACE SIGN beside her face／THUMBS UP at chest height／hand resting under her chin）→ 同對話 `<g>_arm`（整隻手臂，補畫被頭髮擋住處）→ `<g>_fore`（前臂＋手，手肘端圓弧蓋）。皆 0 px 對齊。
托腮第一次沒出圖，開新對話改寫 prompt 後成功。build_rig.py 拆成 `<g>Upper_R`／`<g>Fore_R`，前臂與手放最上層（托腮連上臂也放最上層）。

## 完整上臂（upper_arms.png，2026-12-12）
上傳 master → 前綴同上，接著：Output ONLY the two UPPER ARMS (from the shoulder down to the elbow) … as complete, solid black jacket-sleeve tubes. Where the upper arm is hidden or cut off in the reference — behind the jacket body, behind the long hair, under the jacket shoulder seam or at the armpit — paint in the missing part … End each upper arm at the TOP with a smooth, rounded, dome-shaped shoulder cap (like a ball joint) … Stop each arm just below the elbow. Do NOT include the forearms, hands, torso …
對齊 dx=0 dy=-1。原本 arms.png 的上臂靠肩膀那端被外套斜切成尖的（約 50–66 px 寬，袖子本身約 90 px），手舉高時像細棍子；換成這張後 build_rig 的上臂改用它，肩膀支點改在圓弧蓋圓心。

## 平舉差分（flat/，2026-12-12，cwc 帳號）
- `flat_master.png`（上傳 master）：Pose edit … EXCEPT her right arm: raise it straight out to the side, HORIZONTAL at shoulder height, like one arm of a T-pose … elbow straight … hand flat, palm facing DOWN, fingers together … jacket shoulder line flows smoothly into the top edge of the sleeve … 對齊 0 px。
- `flat_arm.png`（同對話）：整隻平舉的手臂（補畫被頭髮擋住處、肩膀圓弧蓋）。`flat_fore.png`：前臂＋手，手肘端圓弧蓋。皆 0～1 px。
NB3 為了塞進畫布把手臂畫短了（前臂＋手 601 px，垂下那隻 745 px）：build_rig 量出比例寫進 `flatArm.stretchK`，引擎沿前臂方向只拉長袖子那段。上臂抬高（raise > 0.55）且前臂接近水平時換這組（取代 mid）。
