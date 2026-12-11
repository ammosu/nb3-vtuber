# NB3 VTuber：用 Nano Banana 3 做一個跟著你表情動的 Live2D 角色

一張 Nano Banana 3（NB3）生成的原創角色圖，拆成圖層、接上瀏覽器裡的 WebGL Live2D 引擎，用攝影機跟著你的臉動：轉頭、眨眼、視線、眉毛、嘴角、張嘴、臉紅都會跟；也會揮手。不需要 Cubism SDK，也不用安裝軟體。

**線上試用：https://ammosu.github.io/nb3-vtuber/**

- 「開啟面捕」：允許攝影機後，角色跟著你的臉動；「音捕」改用麥克風帶嘴型。
- 「揮右手」／「揮左手」，或按鍵盤 `W`／`Q`：播放一次揮手。
- 「比V」「比讚」「托腮」「哈哈」，或按鍵盤 `1`～`4`：做手勢或哈哈大笑（手勢是 NB3 另外畫的差分圖）。
- 「追手」：鏡頭拍得到你的手時，角色跟著舉手、揮手；你比 V、比讚（左右手分開認，手可以邊比邊揮）或托腮，角色也跟著做（第一次開會多載入約 6 MB 的身體偵測模型和約 8 MB 的手勢模型）。

影像只在你的瀏覽器裡處理。

![](docs/demo.gif) ![](docs/wave.gif)

![](docs/actions.jpg)

## 用 OBS 直播

網址加 `?obs=1` 就是直播畫面：介面全部藏起來，只剩角色。

```
https://ammosu.github.io/nb3-vtuber/?obs=1
```

| 參數 | 作用 |
|---|---|
| （預設） | 開啟後自動開面捕＋追手 |
| `hands=0` | 只開面捕，不追手 |
| `track=0&hands=0` | 都不開（角色只做待機動作） |
| `bg=` | 背景：`magenta`（預設）、`green`、`blue`、`transparent`，或色碼如 `bg=ff00ff` |
| `zoom=`、`y=` | 角色大小與上下位置，例如 `zoom=1.2&y=-0.15` 放大到上半身 |

接進 OBS 的做法：

1. **視窗擷取（最穩）**：用 Chrome 開上面的網址並允許攝影機，OBS 加「視窗擷取」選這個視窗，再加「色彩鍵」濾鏡，鍵色選洋紅。
   - 角色是薄荷綠頭髮，跟綠幕顏色太近，用綠幕去背會連頭髮一起去掉，所以預設背景是洋紅。
   - 這個 Chrome 視窗不要縮到最小，被完全蓋住時 Chrome 會降低更新頻率。
   - 視窗在前景時按 `W`／`Q` 可以揮手。
2. **瀏覽器來源（背景透明、不用去背）**：網址改成 `bg=transparent`。OBS 的瀏覽器來源預設不能開攝影機，要用 `--enable-media-stream` 參數啟動 OBS 才能面捕。

## 流程

1. **主圖**：NB3 依「VTuber 用」的條件出 4 張候選（見 `docs/candidates.jpg`），挑 4 號。
   - 沒有任何配件，沒有東西橫過身體
   - 瀏海剪在眉毛上方，眉毛才動得出來
   - 中性平嘴，嘴角能往上、也能往下
   - 不畫腮紅（改由引擎依表情加），眼睛用暖色系
2. **拆圖層**：同一張主圖丟給 NB3 拆出 15 張透明圖層（AI Studio 開多個分頁同時跑），prompt 在 `layers/PROMPTS.md`。能量對齊的 8 張跟主圖都是 0 px 偏移。
3. **組 rig**：`scripts/build_rig.py` 把圖層切成 43 個部件（眼睛細分成眼白、虹膜、高光、睫毛…，嘴巴細分成口腔、牙齒、舌頭…），自動算旋轉中心，輸出 `studio/public/model/`。
4. **引擎**：`studio/` 改自 [langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio)，面捕用 MediaPipe 的 52 個臉部表情參數。
5. **揮手**：手臂在手肘拆成上臂＋前臂（`layers/forearms.png` 是 NB3 另外拆的前臂，頂端畫成圓弧手肘蓋），引擎加上「抬手」「彎手肘」兩組參數。追手用 MediaPipe Pose 的肩、肘、腕換算角度；手肘在畫面外時，用兩節手臂的反向運動學從肩膀和手腕推回來。
   - 抬手另外畫了兩組差分：「抬到一半」（`layers/mid/`，前臂水平、手掌朝上）與「舉手揮手」（`layers/wave/`，手掌朝前）。NB3 依主圖重畫姿勢，再拆成前臂、手掌（左手用鏡像）；上臂三組共用垂下那隻。引擎依前臂角度在三組間切換；揮手時手腕落後半拍甩動，頭和身體也會跟著傾斜，手垂著時也會輕晃。

![](docs/recompose.jpg)

左：NB3 主圖；中：43 層重組；右：閉眼張嘴。

## 自己跑

```bash
cd studio && npm install && npm run build && npx vite preview --port 8795
# http://localhost:8795/ （攝影機只在 localhost 或 HTTPS 能開）

# 從圖層重建 rig
uv run --with numpy,pillow,scipy python -I scripts/build_rig.py layers studio/public/model verify.png --bangs-shadow=0.12,4
```

## 限制

- 追手要鏡頭拍得到手；手擋在臉前時偶爾會追丟，手會先放下。手臂只在畫面平面上轉動，往鏡頭方向伸手做不出來。
- 視線推到最極端時，靠眼角那側的虹膜邊緣會有點不平整。
- 只做過這一個角色；`build_rig.py` 的虹膜偵測只認暖色系眼睛。

## 來源與授權

- 拆圖流程與第一版程式來自 [ammosu/nb3-live2d](https://github.com/ammosu/nb3-live2d)。
- `studio/` 改自 [Misakago/langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio)，MIT 授權，原授權檔在 `studio/LICENSE`；改動見 `studio/README.md`。
- `studio/public/mediapipe/` 為 Google MediaPipe（Apache-2.0）。
- 角色與所有圖層由 Nano Banana 3（Google AI Studio）生成，為原創角色。
- 其餘程式以 MIT 授權釋出，見 `LICENSE`。
