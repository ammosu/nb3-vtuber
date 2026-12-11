# 商用级 Live2D 制作最佳实践与 Web 开源架构指南（语核酱 LangCore v2）

本文档汇总了 Live2D Cubism 官方文档、一线商用 VTuber 绑定师工作流（VBridger / 果冻眼 / AIUEO 口型图表 / Physics3 多段摆锤）以及 Web 端开源 2.5D 网格变形技术栈（Inochi2D / WebGL2 Bézier FFD）的深度调研结论，并全部落地到本工程的 **38 拆件商用级 语核酱 Live2D Studio** 中。

---

## 一、Live2D 官方 PSD 拆件（パーツ分け）与商用级精细度标准

### 1. 面部精细拆件（商用级核心竞争力）
| 区域 | 官方/商用拆分层次 | 关键绑定原理 |
|---|---|---|
| **脸部与双耳** | `face_base`（无耳脸模）+ `ear_L/R`（独立左右耳）+ `nose`（独立鼻尖） | 头部左右转（`AngleX`）时，双耳做**反向景深视差**躲到脸颊后方，鼻尖做 **`+1.24` 最高正视差**，瞬间建立立体 2.5D 体积感 |
| **果冻眼 7 层结构（每眼）** | `sclera`（眼白蒙版）→ `iris`（虹膜本体）→ `highlight_sub`（青光次高光）→ `highlight_main`（主高光）→ `lashes_lower`（下睫毛）→ `lashes_upper`（上睫毛）→ `crease`（双眼皮褶皱）+ `closed`（微笑闭眼） | 眼白作为 **WebGL2 Hardware Stencil Mask**；主/次高光绑定独立低阻尼 **Eye Jelly 液态物理**，眼球停稳后微幅回弹；上睫毛用 **三次贝塞尔路径变形** + 外眼角尾端微颤物理；双眼皮随睁大抬升、闭眼折叠 |
| **AIUEO + VBridger 5 层口腔** | `mouth_cavity`（口腔内壁蒙版）→ `mouth_tongue`（舌头）→ `mouth_teeth`（上排牙齿）→ `mouth_lip_open`（张口唇线）+ `mouth_closed`（闭口唇线） | `mouth_cavity` 作为硬件 Stencil 蒙版裁剪牙齿与舌头；支持 `OpenY / Form / Funnel(O) / Pucker(U) / MouthX(歪笑) / CheekPuff(鼓腮)` 全套 VBridger 扩展参数 |
| **眉毛** | `brow_L` / `brow_R` | 支持 `Y`（上下）、`Angle`（倾角）、`Form`（三次贝塞尔拱起/皱眉）三维度曲线变形 |

### 2. 头发、服饰与配饰拆件
- **头发与头饰**：`back_hair`（三段耦合摆锤 S 波浪）+ `front_hair`（前刘海 + 独立三段摆锤双侧发）+ `ahoge`（独立高弹呆毛）+ `cat_ear_L/R`（独立机械猫耳弹簧 + 着色器青绿霓虹 LED 发光）。
- **身体与服饰**：`arm_L/R`（独立肩关节双臂与机能蓬蓬袖，自然藏于外套肩领之后）+ `body`（22×26 多区权重网格：胸腔呼吸、百褶裙摆二段布料摆动与外扩、腰包与蓝牌独立惯性）+ `ribbon_L/R`（独立垂坠机能飘带三段鞭梢物理）+ `neck_shadow`（随低头/转头动态偏移加深的颈部下颌阴影）。

---

## 二、脱离 Live2D 官方 SDK 的 Web 端 2.5D 最佳实践技术栈

| 模块 | 业界开源参考方案 | 本工程实现 |
|---|---|---|
| **开源 2.5D 傀儡架构参考** | **Inochi2D / Inox2D** (Rust + WASM + WebGL2)、`@ikijs/engine` | 自研零闭源依赖 **TypeScript + WebGL2** 引擎（无 Cubism 商业授权限制） |
| **曲面与路径变形数学** | Live2D Warp Deformer（Bernstein 多项式曲面 FFD）& Path Deformer | `src/engine/bezierWarp.ts`：4×4 **三次贝塞尔曲面变形器**（脸颊鼓腮、下颌微张、后发 S 波）+ 1D **三次贝塞尔路径变形器**（睫毛/眉毛/嘴唇） |
| **硬件裁剪蒙版** | Live2D Clipping ID / Inochi2D Dynamic Masking | WebGL2 **Hardware Stencil Buffer**（眼白裁剪虹膜与高光、口腔内壁裁剪牙齿与舌头） |
| **多段摆锤物理** | Live2D Cubism **Physics3**（多级联摆锤 ODE） | `MultiPendulumChain`（10 组耦合多段摆锤：发丝中/尾二段级联滞后、果冻眼 XY 晃动、睫毛微颤、裙摆、飘带、呆毛） |
| **实时高精度面捕** | **VBridger** ARKit 52 + **One-Euro Filter**（CHI 2012 自适应低通滤波） | MediaPipe Face Landmarker（GPU Delegate）52 项 Blendshape + 逐通道 **One-Euro Filter**（静止零抖动、急转零延迟）+ 麦克风音频口型 |
