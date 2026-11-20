# 用火山方舟给《迅迅枪手》生成美术：实测记录与落地方案

> 实测时间：2026-11-19。用提供的 Ark API Key 真实调用了图片生成与 3D 生成接口；音效生成单独说明。
> 结论先行：**图片可以直接进 AIUI；3D 模型不能运行时加载，必须离线烘成序列帧；音效不在这把 Key 的权限里。**

---

## 0. 最佳方案（结论）

**混合方案，不是"全 3D"，也不是"全图片"：**

| 资产 | 最佳做法 | 原因 |
| --- | --- | --- |
| 勋章 / 道具 / UI 图标 | **PNG 精灵 + `<image tint-color>`** | 静态、尺寸小、可精修；单绿遮罩完美 |
| 敌人 / Boss | **PNG 精灵（Canvas drawImage）**，远距离回退代码轮廓 | 省性能、风格统一；命中判定与投影逻辑不变 |
| 场景 | **全景条按 yaw 切片 + 两层视差** | 既有生成美术的质感，又保留 3DoF 转头沉浸 |
| 3D 模型 | **只离线烘焙**成转台/多视角帧，运行时不加载 GLB | AIUI 无 WebGL/GLTF；实时 3D 不可行 |
| HUD / 轨道 / 特效 / 准星 | **继续代码矢量绘制** | 任意分辨率清晰、零资源、易做动效 |
| 音效 | 先用现有程序化合成；有语音 Key 后换 Seed-Audio 生成 | Ark Key 不含音频生成 |

一句话：**用 AI 生成"美术资产"，用代码保留"交互与动效"**。

## 1. 实测结论

| 能力 | 模型 / 接口 | 实测结果 |
| --- | --- | --- |
| 文生图 | `doubao-seedream-5-0-pro-260628`<br>`POST /api/v3/images/generations` | ✅ 成功。1024×1024 JPEG，单张约 38 秒，`size/response_format/watermark` 可用；同一 Key 还可用 5.0 flash / 5.5 等（以控制台开通为准） |
| 图生 3D | `doubao-seed3d-2-0-260328`<br>`POST /api/v3/contents/generations/tasks` | ✅ 已完成（任务 `cgt-20261119233605-5km22`，约 5 分钟）。产物 **GLB + PBR 纹理**：39.5MB、334,607 顶点、500,000 三角面、2 张贴图。任务返回的是 ZIP，解压后为 `pbr/mesh_textured_pbr.glb` |
| 音效 / 音频生成 | Seed-Audio 1.0 / 豆包语音 | ❌ **不在这把 Ark Key 的权限内**。官方明确 Ark Key 用于 Seedream/Seedance；音频生成在 `openspeech.bytedance.com`，需要单独开通的语音产品 Key，且 Seed-Audio 1.0 目前是邀测 |
| AIUI 渲染图片 | `<image>` / Canvas `drawImage` | ✅ 完全可行。本地 PNG 放 `/assets/`；Canvas 用 `import x from '...png' with { type: 'image' }` → `createImageBitmap()` → `drawImage()`；`<image tint-color>` 用 alpha 做单色遮罩 |
| AIUI 运行时加载 GLB | 无 | ❌ AIUI 只有 Canvas 2D，没有 WebGL / GLTF 运行时，3D 必须**离线烘焙**成序列帧或精灵图 |

---

## 2. 实际调用参数（可复现）

```bash
# 图片生成
curl -X POST https://ark.cn-beijing.volces.com/api/v3/images/generations \
  -H "Authorization: Bearer $ARK_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "model": "doubao-seedream-5-0-pro-260628",
    "prompt": "monochrome green phosphor arcade game enemy: hostile quadcopter drone, glowing green wireframe line art on pure black background, thick outline, centered, no text",
    "size": "1024x1024",
    "response_format": "url",
    "watermark": false
  }'
# 返回 data[0].url（TOS 签名链接，24h 有效），output_format=jpeg、background=opaque

# 图生 3D（异步）
curl -X POST https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks \
  -H "Authorization: Bearer $ARK_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "model": "doubao-seed3d-2-0-260328",
    "content": [
      { "type": "text", "text": "--subdivisionlevel medium --fileformat glb" },
      { "type": "image_url", "image_url": { "url": "<公网可访问图片 URL>" } }
    ]
  }'
# 轮询 GET /api/v3/contents/generations/tasks/{id}，完成后取 file_url
```

价格与限流以 [模型价格](https://docs.volcengine.com/docs/ark/model-pricing?lang=zh) 和控制台为准；本次未做成本核算。

---

## 3. 出图 → AIUI 的完整流水线（脚本已可跑）

### 3.0 可执行流程（本仓库）

```bash
# 1) 批量生成（读 tools/ark/manifest.json；支持 --only / --force）
ARK_API_KEY=xxx node tools/ark/generate.mjs
#    -> assets/ark-raw/<id>.jpeg + generated.json（记录 prompt/模型/耗时）

# 2) 后处理：抠黑底 + 上 #40ff5e + 裁切 + 降采样
python3 tools/ark/postprocess.py
#    -> assets/sprites/<id>.png + contact.png（质检总览）

# 3) 只跑某几个资产
ARK_API_KEY=xxx node tools/ark/generate.mjs --only medal_first_run,enemy_drone
```

- `manifest.json` 里每条资产声明 `id / kind / subject / size / outSize`，style 前缀统一维护；
- 生成脚本零依赖（Node 20+ fetch）、自带重试与并发控制；
- 后处理**不放大** AI 输出（避免糊），场景保留原始宽度供切片；
- `.aixignore` 已排除 `assets/ark-raw/`、`assets/ark-originals/`、`tools/`，不打进 AIX 包。

### 3.1 运行时接入伪代码

```js
// 首帧之后再异步预加载，避免拖慢启动
const sprites = {};
async function loadSprites() {
  for (const [key, mod] of Object.entries(IMPORTED_SPRITES)) { // with { type:'image' }
    sprites[key] = await createImageBitmap(mod);
  }
}

// 渲染：投影中心 + 深度缩放，远距离回退代码轮廓
const p = project([o.x, o.y, o.z], view, basis, game.lean, roll);
const bmp = sprites[o.kind];
if (bmp && p.z < 26) {
  const h = (o.r * 3.2) * p.scale;
  const w = h * (bmp.width / bmp.height);
  ctx.drawImage(bmp, p.x - w / 2, p.y - h / 2, w, h);
} else {
  fallbackVectorDraw(ctx, o, p); // 现有线框/图标
}
```

- 精灵用 `createImageBitmap` 一次解码、反复 drawImage；不要每帧 new Image；
- 多个小图可拼成一张 atlas，用 9 参数 drawImage 取子区域，减少包内文件数与加载次数；
- 单绿设备可以把精灵做成"白 alpha 图"，运行时用 `<image tint-color>`；Canvas 则用预着色绿图最省事。

![生成素材总览](../game-railgunner/output/ark-sheet.png)

### 3.2 Prompt 模板（实测能稳定出"单绿线稿"）

```
monochrome green phosphor arcade game <主体>,
glowing green wireframe line art on pure black background,
single hue #40ff5e, thick crisp outline, high contrast,
centered, no text, no background gradient, no UI frame, <视角>
```

- 主体要具体：`hostile quadcopter drone, front 3/4 view`；
- 想要系列一致性：用同一句 style 前缀 + Seedream 的参考图/编辑能力，或用固定 `seed`；
- 一次生成 1024×1024，运行期不需要这么大。

### 3.3 后处理（脚本：`tools/ark/postprocess.py`）

1. **抠黑底**：取绿色通道 → 软阈值 LUT 得到 alpha（保留辉光，去掉纯黑）；
2. **裁切留边**：按 alpha bbox 裁切 + 6% padding；
3. **着色**：alpha 遮罩 + `#40ff5e`，得到 RGBA PNG；
4. **降采样**：勋章 96–112px、敌人 112–160px、Boss 220px、场景 960×704；
5. 输出到 `/assets/sprites/*.png`。

> 也可以输出"白 alpha 图"，运行时交给 `<image tint-color="#40ff5e">` 着色；预着色版本对 Canvas 更简单。

### 3.4 在 AIUI 里怎么用

**UI / 勋章（声明式）**

```html
<image src="/assets/sprites/medal_star.png" tint-color="#40ff5e" mode="aspectFit"
       class="medal" />
```

**游戏内精灵（Canvas）**

```js
import dronePng from '../../assets/sprites/drone.png' with { type: 'image' };
// 模块求值时会解码，别放在首屏入口同步 import（启动性能文档明确提醒）
const bitmap = await createImageBitmap(dronePng);
// 每帧按投影位置和深度缩放贴图
ctx.drawImage(bitmap, sx, sy, w, h);
```

**场景（推荐做法）**

- 生成一张 **360° 横向全景**（例如 2048×512），运行时按 yaw 取切片：
  `srcX = (yaw / 2π) * (imgW - 480)`，`drawImage(img, srcX, 0, 480, 352, 0, 0, 480, 352)`；
- 分两层（远景城市 / 近景地面）用不同 pan 系数做视差，既比纯代码画的城市好看，也仍保留 3DoF 的转头沉浸感。

**3D（GLB）的正确用法**

AIUI 没有 GL 运行时，所以：GLB → 离线渲染转台序列帧（8–16 帧）→ 运行时按"目标相对方位"选帧（billboard）。对轨道射击只要 5 个视角（前、左、右、上、受损）就够；想更精致就 8 帧循环转台。

**实测的性价比对比**（同一个无人机）：

| 形态 | 体积 | 运行时 |
| --- | --- | --- |
| GLB（PBR） | **39.5MB / 334k 顶点** | ❌ AIUI 不能加载 |
| 1024² 原图 | ~217KB | 太大，运行期不必要 |
| 160px 绿精灵 | **16KB** | ✅ `drawImage` 一帧一次 |

![GLB 线框预览（左前 / 右前，离线解析）](../game-railgunner/output/ark-3d-views.png)

> 结论：3D 的价值在"生成更准确的多视角素材"，不在"进运行时"。把 GLB 烘成 5–8 张 256px 精灵，比任何实时方案都划算。

---

## 4. 给这个游戏设计的资产清单

| 资产 | 数量 | 规格 | 用法 |
| --- | --- | --- | --- |
| 勋章图标 | 12 | 96×96 RGBA | 替换现在代码画的圆环勋章墙 |
| 敌人 | 4 + 1 Boss | 128–256px | Canvas 精灵，按投影深度缩放 |
| 拾取物 | 2 | 96px | 补给箱 / 护盾 |
| 场景 | 2–3 层 × 2 套 | 全景条 2048×512 | 按 yaw 切片 + 视差 |
| 标题/结算/榜单背景 | 2–3 | 480×352 或 960×704 | `<image>` 全屏底图 |
| 音效 | 6–8 | wav/ogg | 见第 5 节 |

![游戏内合成预览（概念图，非最终运行画面）](../game-railgunner/output/ark-mock.png)

---

## 5. 音效：这把 Key 不行，但有两条可行路

1. **Seed-Audio 1.0（邀测）**：一条 prompt 同时出对白/配乐/环境音/拟音，适合"击中、爆炸、拾取、过载"这种短音效；接口在 `openspeech.bytedance.com`，需要**单独开通的语音 Key**，Ark Key 不能复用。
2. **AIUI 自带 TTS**：`speechSynthesis` 已经用于连击/过载播报；只能说话，不能做拟音。
3. 现状兜底：游戏里的音效是 **Web Audio 程序化合成**（零资源、零延迟），在拿到语音 Key 之前已经能营造打击感；后续只替换 `lib/audio.js` 的 `bank` 为播放生成好的音频文件即可。

---

## 6. 风险与验收清单

- **单绿约束**：生成图必须是单色线稿/单色发光；彩色图在单绿屏上会糊成灰块。用 `@media (monochrome)` 时可全部走预着色绿图。
- **透明底**：Seedream 默认 JPEG 不透明，必须后处理抠黑；边缘辉光要保留，否则精灵会有硬锯齿。
- **体积/内存**：480×352 的界面不要塞 1024² 原图；建议运行期 ≤ 256²、场景 ≤ 960×704，注意 AIX 包体积与图片内存。
- **启动性能**：`with { type:'image' }` 会在模块求值时解码，别在入口页同步 import 全量精灵；用懒加载/分包。
- **一致性**：AI 出图有随机性，同一系列要固定 prompt 前缀 + 参考图/seed，并人工过一遍。
- **版权/合规**：生成素材的使用条款、审核与上架要求按平台规范确认。

---

## 7.0 已接入 AIUI（本轮）

- 19 张精灵（12 勋章 + 无人机/装甲/油桶/路障/Boss + 2 补给）；
- `lib/sprite-assets.js` 静态声明；页面在 `onReady` 后动态 import 并用 `createImageBitmap` 解码；
- 渲染层 `drawSprite()` 走 `drawImage`，`z > 30` 回退矢量线框；勋章墙用图标替换圆环；
- 桌面模拟器同步接入；离线录像/截图管线支持 image 指令，视频是真实运行效果；
- 运行期精灵合计约 330KB；生成原图/文档留在 `assets/ark-raw`、`assets/ark-originals`（`.aixignore` 已排除）。

## 7. 建议的落地顺序

1. **先做勋章**（12 张 96px + `<image tint-color>`）：成本最低、视觉收益最大；
2. **再做敌人精灵**（先替换无人机/油桶/路障，保留命中判定与投影缩放）；
3. **再做全景场景**（两层视差切片），最后才考虑 3D 烘焙转台；
4. 音效等语音 Key 到位后替换程序化音效；
5. 全部资产走 `assets/` + 一套生成/后处理脚本，保证可复现。
