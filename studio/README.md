# studio（langcore-live2d-studio 修改版）

原始專案：[Misakago/langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio)（commit `5ea6521`），MIT 授權，見 `LICENSE`。

相對原版的改動：

- `public/model/`：換成 NB3 生成的原創角色（43 層，由 `../scripts/build_rig.py` 產生）。
- `src/engine/webglRenderer.ts`：脖子底部高度 `neckBase0Y` 改讀 `rig.json` 的 `neckBaseY`（原本寫死 412）。
- `src/types/live2d.ts`：`Live2DManifest` 加 `neckBaseY?`、`bangsShadowOpacity?`、`bangsShadowDy?`；角色名稱。
- `src/engine/webglRenderer.ts`：瀏海投影的濃度與位移改讀 `rig.json`；閉嘴嘴角上揚／下垂幅度依嘴寬放大（原本固定 5 px）。
- 手臂：`arm_*` 改成上臂、另加 `forearm_*`（以手肘為軸）；參數 `ParamArmRaise*`、`ParamElbow*`；`src/engine/armControl.ts`（揮手動畫與來源切換）、`src/engine/armTracker.ts`（MediaPipe Pose 追手，模型 `public/mediapipe/pose_landmarker_lite.task`）；介面加揮手按鈕、`W`／`Q` 快捷鍵、追手開關。
- 直播模式 `?obs=1`（`bg`、`track`、`hands`、`zoom`、`y`）：隱藏介面（用透明度，面捕的 `<video>` 不能卸載）、指定去背底色或透明背景、自動開面捕／追手；CSS 在 `src/index.css` 最後。
- `src/App.tsx`：網址 `?model=<目錄>` 可換用 `public/` 底下其他模型；`window.__studioDemo` 加 `setPhysics`、`setPartsVisible`（自動化測試用）。
- 介面：移除原作者的品牌連結、首次造訪引導、X 按鈕；保留 GitHub 按鈕（連回原 repo）；各語系角色名稱、頁面標題、`<html lang>`。
- 刪除原作者的宣傳圖（`docs/`）、各語言 README、issue 範本。

其餘（貝茲曲面變形、Stencil 遮罩、Physics3 擺錘、MediaPipe 面捕、Agent Skill `.agents/`、`scripts/process_rig.mjs`）維持原樣。

```bash
npm install
npm run build
npx vite preview --port 8795
```
