# NB3 VTuber：用 Nano Banana 3 做一個跟著你表情動的 Live2D 角色

一張 Nano Banana 3（NB3）生成的原創角色圖，拆成圖層、接上瀏覽器裡的 WebGL Live2D 引擎，用攝影機跟著你的臉動：轉頭、眨眼、視線、眉毛、嘴角、張嘴、臉紅都會跟。不需要 Cubism SDK，也不用安裝軟體。

**線上試用：https://ammosu.github.io/nb3-vtuber/** → 點「開啟面捕」允許攝影機；右下「音捕」可改用麥克風帶嘴型。影像只在你的瀏覽器裡處理。

![](docs/demo.gif)

## 流程

1. **主圖**：NB3 依「VTuber 用」的條件出 4 張候選（見 `docs/candidates.jpg`），挑 4 號。
   - 沒有任何配件，沒有東西橫過身體
   - 瀏海剪在眉毛上方，眉毛才動得出來
   - 中性平嘴，嘴角能往上、也能往下
   - 不畫腮紅（改由引擎依表情加），眼睛用暖色系
2. **拆圖層**：同一張主圖丟給 NB3 拆出 15 張透明圖層（AI Studio 開多個分頁同時跑），prompt 在 `layers/PROMPTS.md`。能量對齊的 8 張跟主圖都是 0 px 偏移。
3. **組 rig**：`scripts/build_rig.py` 把圖層切成 41 個部件（眼睛細分成眼白、虹膜、高光、睫毛…，嘴巴細分成口腔、牙齒、舌頭…），自動算旋轉中心，輸出 `studio/public/model/`。
4. **引擎**：`studio/` 改自 [langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio)，面捕用 MediaPipe 的 52 個臉部表情參數。

![](docs/recompose.jpg)

左：NB3 主圖；中：41 層重組；右：閉眼張嘴。

## 自己跑

```bash
cd studio && npm install && npm run build && npx vite preview --port 8795
# http://localhost:8795/ （攝影機只在 localhost 或 HTTPS 能開）

# 從圖層重建 rig
uv run --with numpy,pillow,scipy python -I scripts/build_rig.py layers studio/public/model verify.png --bangs-shadow=0.12,4
```

## 限制

- 手臂只能整隻繞肩膀小幅擺動，還不能揮手（前臂圖層已生好，放在 `layers/extra/`）。
- 視線推到最極端時，靠眼角那側的虹膜邊緣會有點不平整。
- 只做過這一個角色；`build_rig.py` 的虹膜偵測只認暖色系眼睛。

## 來源與授權

- 拆圖流程與第一版程式來自 [ammosu/nb3-live2d](https://github.com/ammosu/nb3-live2d)。
- `studio/` 改自 [Misakago/langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio)，MIT 授權，原授權檔在 `studio/LICENSE`；改動見 `studio/README.md`。
- `studio/public/mediapipe/` 為 Google MediaPipe（Apache-2.0）。
- 角色與所有圖層由 Nano Banana 3（Google AI Studio）生成，為原創角色。
- 其餘程式以 MIT 授權釋出，見 `LICENSE`。
