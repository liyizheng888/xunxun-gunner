# Rokid AIUI 3DoF 开发手册

> 基于 open.rokid.com/aiui 全站文档（latest / v0.21.0 运行时，261 页）与开源项目
> [aiui-3dof-spatial-menu](https://github.com/twinkle10010/aiui-3dof-spatial-menu) 的源码拆解整理。
> 目标：让你能独立判断"一个想法适不适合 3DoF"，并从零搭出可上真机的 AIUI 空间应用。

---

## 0. 三句话结论

1. **3DoF = 只有三轴旋转（yaw/pitch/roll）的头部追踪**：内容挂在"以头为中心的一层虚拟球壳"上，转头改变的是摄像机朝向，不是位置。没有平移、没有 SLAM、没有遮挡、没有双目视差。
2. **交互三件套 = 转头瞄准（凝视）+ 镜腿点击/滑动 + 语音**；点头/摇头可作快捷确认；Everything is a 480×352 的 HUD 或卡片。
3. **能不能做成，取决于数据链路能不能跑通**：AIUI 提供传感器、Canvas、ASR/TTS/LLM、网络、相机、蓝牙、通知、Widget 全套 API，剩下的核心工作是**一个投影 + 命中 + 凝视状态机**，以及严格的生命周期/功耗管理。

---

## 1. 平台事实基线（做设计前必须先记住）

### 1.1 显示

| 项目 | 单色（RokidGlasses1/2，Green 规范） | 全彩（Rokid Color / 乐奇全彩眼镜） |
| --- | --- | --- |
| 全屏参考画布 | **480 × 352**（硬约束） | **480 × 352**，卡片容器宽 480、高度自适应 |
| 对话卡片容器 | **448 × 150**（`aix preview --launch-target current`；主题 `--app-width` 默认 448，可按容器覆盖） | 同左 |
| 背景 | 纯黑 `#000000`（在眼镜上=透明） | 纯黑 = 透明，禁止黑字/暗色承载关键信息 |
| 颜色 | 单绿色通道，层级只能靠透明度 | 白字 + 彩色强调 |
| 主色 | `#40ff5e` | `#66b3ff`（primary），成功 `#80e6b0`，错误 `#ff8080`，警告 `#ffd966`，强调 `#c4a6ff` |
| 透明度阶梯 | 100% / 60% / 40% / 8% | 可见内容 alpha ≥ 40%；内卡片边框 30%，选中 100% |
| 字号 | display 24 mono 700 / heading 18 mono 700 / body 15 / body-sm 13 / label 13 600 / caption 11 | 14～24 dp（正文 16，下限 14） |
| 间距 / 圆角 / 边框 | 4/8/12/18/24/32；radius 12；border 1/2/4 | 卡片内边距 10（横）/24（纵）；radius 12；FOV 边距 10 |
| 高度 | min 120，max 352，超出→滚动 | 不要给卡片写死 352，超出→拆分/分页/滚动 |

关键推论：

- **480×352 是设计画布单位，不是物理像素**。WXSS 里写 px（逻辑单位），不要拿硬件分辨率布局。
- **纯黑不可见**：单色屏上"黑色 = 透明"，全彩屏上"黑色 = 不发光"。所以"深色卡片 + 浅色文字"的反色设计在眼镜上不成立，只能是"亮色线条/文字 + 留白"。
- 单色设备只用一种绿，**错误、警告、选中都必须是同色相**，靠描边粗细、填充透明度、字重、图标形状区分。
- 480 宽 ≈ 40° 水平视野量级 → **1° ≈ 12px**。正文 15px ≈ 1.25°，能读；11px ≈ 0.9°，只能做辅助信息。

### 1.2 输入通道（这决定了所有交互设计）

| 通道 | 具体形式 | API / 事件 | 适合什么 |
| --- | --- | --- | --- |
| 语音唤醒 | "乐奇" / "Hi Rokid" / 触控唤醒 `clickAiAssist` | `onVoiceWakeup(event.keyword)` | 唤起智能体、打断、切换模式 |
| 语音识别 | 流式 ASR | `SpeechRecognitionSession`、`speechSynthesis` | 长输入、自然语言指令、双手占用场景 |
| 镜腿触摸/轻拍 | 滑动 = 滚动/切换/调节；点击 = 确认 | 页面 `onKeyDown/onKeyUp`，`event.code === 'GlobalHook'` | 确认、翻页、连续调节 |
| 方向键/确认/返回 | `ArrowUp/ArrowDown/Enter/Backspace` | `onKeyDown/onKeyUp` + `preventDefault()` 接管 | 焦点导航、返回 |
| 头部手势 | 点头 `nod` / 摇头 `shake`，normal / micro 两档 | `this.enableWorldAwareness({mode})` → `onHeadGesture` / `onHeadGestureStateChange` | 免手确认/拒绝、翻页 |
| 凝视（头部瞄准） | 屏幕中心准心 + 驻留 | **非系统 API，自己用四元数算**（仓库做法） | 选择、聚焦、看哪里 |
| 相机 | 拍照 3024×4032（全 FOV）、条码/二维码 | `ImageCapture.takePhoto()`、`BarcodeDetector` | 取景、识物、扫码、拍证件 |
| 蓝牙 | BLE Central | `navigator.bluetooth` | 心率带、传感器外设、车钥匙 |
| 定位/导航 | 定位、系统导航（walking/cycling/driving） | `navigator.geolocation`、`navigator.maps` | 通勤、骑行、找路 |
| 通知 | 服务端推送到眼镜 | 云 API `POST rcs.rokid.com/metis/callback/message` | 提醒、待办、家人留言 |

设计上要记住的三条现实：

- **眼镜没有鼠标**：唯一"指向"手段是转头（粗，1～2° 抖动）+ 语音/点击（准）。
- **手势识别有延迟**：`onHeadGestureStateChange` 会先给 `start/update`，`end` 才是识别成功；必须在 UI 上给"识别中"的反馈，且保留替代操作。
- **`GlobalHook` 是镜腿按键**，不是标准 Web 键值，但可以像普通键一样在 `onKeyDown/onKeyUp` 里用。

### 1.3 传感器（3DoF 的心脏）

`AbsoluteOrientationSensor`（AIUI 用 Generic Sensor 风格封装，通过宿主 IPC）：

```js
const sensor = new AbsoluteOrientationSensor({ frequency: 60 }); // 60 只是"提示"
sensor.addEventListener('activate', e => {});          // e.sessionId
sensor.addEventListener('reading', () => {
  if (!sensor.hasReading) return;
  const [x, y, z, w] = sensor.quaternion;              // 顺序固定 [x,y,z,w]
});
sensor.addEventListener('error', e => {});            // e.error / e.message
sensor.addEventListener('orientationstabilitychange', e => e.stable);
sensor.start();
// 不用时：sensor.stop();  // stop 后 activated=false，但最近一次读数会保留
```

**页面里更推荐的入口是「环境感知」（world awareness）**：`onLoad` 里 `this.enableWorldAwareness({ mode: 'normal' | 'micro' })`，之后用页面私有的 `this.orientationSensor` 读 `quaternion / timestamp / stable / stabilityThreshold`，并通过 `onHeadGesture` / `onOrientationStabilityChange` 收事件；`onUnload` 前运行时会自动 `disableWorldAwareness()`。它和"手动 new 传感器"是同一底层能力的两种用法，前者额外附带头部手势，3DoF 应用一般优先用它。

硬约束（文档明确写的）：

- 首帧有效读数前 `quaternion` / `timestamp` 为 `null`，**不能当 0 用**；
- 不保证精确采样频率、**不保证后台持续采样**；
- 暂无 Permissions API 集成；无浏览器/WASM 直连后端；
- Android 宿主必须为每个 `InkView` 显式注册 `AbsoluteOrientationCapability`（或 `addDefaultAbsoluteOrientationCapability()`），否则 API 稳定报错而不是卡死；
- 不给欧拉角、不给真北，只给四元数 → **yaw/pitch/roll 必须自己算**。

加速度计 `Accelerometer`、陀螺仪 `Gyroscope` 只给线性加速度/角速度，适合"晃动/转动"判断，不适合稳定朝向。3DoF 一律优先绝对方向传感器。

### 1.4 AI 能力

| 能力 | 入口 | 要点 |
| --- | --- | --- |
| 大模型 | `LanguageModel.availability()` → `LanguageModel.create({initialPrompts})` → `session.prompt(text \| content[])`，支持图片（`image_url` data URL）、流式 | 用完 `session.destroy()`；图片建议先 `createImageBitmap` 缩到 80～320px 再传 |
| 语音合成 | `speechSynthesis.speak(utterance, 'enqueue' \| 'interrupt')`；或 `synthesize()` + `SpeechAudioPlayer`（可拿 `subtitles:'word'` 做逐字字幕） | `speak()` 共享一个播放器队列；需要字幕/独立控制用 `synthesize()` |
| 语音识别 | `SpeechRecognitionSession`（流式，可直接驱动 UI） | 沉浸式页面里语音链路要自己接（不同于对话式 AIUI 自带对话上下文） |
| Agent 会话 | `getApp().getAgent()` → `conversation.sendMessage / sendCard`、`provideContext`、`callTool`、`listResources` | 只在 App/Page 可用，Agent Worker 里没有 |
| A2UI | `<a2ui id commands>` + `a2ui.createA2UIContext(id).write/startStream` | 让模型动态生成界面；结构固定时别用 |

沉浸式（`_blank`）页面的重要区别：**不会自动获得聊天上下文**，ASR→LLM→TTS 要自己串；好处是完全可控。

### 1.5 应用形态

| 形态 | 入口 | 用途 |
| --- | --- | --- |
| 对话卡片（`_current`） | 用户说需求，模型调页面 tool | 轻量结果、可点卡片 |
| 沉浸页面（`_blank`） | 双击卡片进入 / 直接调起整个 agent（app.json 首页） | 3DoF 主战场 |
| Widget | `app.json.widgets`，family `1x1`/`1x2`，`persistent`/`overlay` | 常驻/叠加的"环境信息层"（时间、天气、订单、待办） |
| Agent Worker | `app.json.agentWorkers`，`trigger:{type:'open'}`，`lifetime: instant\|foreground` | 后台任务、跨页共享状态（最多一个 open worker） |

3DoF 应用通常 = **一个 `_blank` 沉浸页 + 一个常驻 Widget（可选）+ 一个 Agent Worker（可选）**。

### 1.6 目标（target）与焦点

- `target` 只有两种：`_current`（对话内卡片容器）和 `_blank`（独立全屏容器）。它能用 `@media (target: _blank)` 做样式分支，用 `onTargetChanged(target, prev)` 做逻辑分支。
- **`target` 不是页面能声明的字段**：写在 `<script def>` 里没有契约效力。全屏由**启动路径/宿主**决定（眼镜上从卡片双击进入全屏；CLI `aix launch-page` 默认全屏，加 `--card` 才是卡片；页面内 `window.open()` 只能开 `_widget`，不能开 Page）。所以 3DoF 应用要"两条腿走路"：既能被直接调起进全屏，也要能在卡片态下做摘要。
- `_current` 会**暂停应用自有的有声播放**（`AudioPlayer` / `Sound` / `SpeechAudioPlayer`）和进行中的语音识别，回到 `_blank` 不会自动恢复 → 语音链路要在 `onShow` 里显式重建。
- **`_blank` 不是"强制全屏开关"**：它是宿主容器语义，宿主可以不遵循；不要用 `target` 推断精确尺寸或业务状态。
- 焦点分两层：**宿主焦点**（页面能否接管按键）和**元素焦点**（页面内哪个节点被选中）。CSS 有 `:host-focus`；Page/App 有 `onHostFocus/onHostBlur`。
- 页面不处于宿主焦点时：**渲染、setData 照常，方向键/确认键/默认行为接管会受限**。所以"回到前台要恢复什么"必须显式设计。
- 默认键行为：`Backspace` 返回、`ArrowUp/Down` 滚根视图、`Enter` 进导航/激活；要接管就 `event.preventDefault()`。

### 1.7 工具链与发布

```bash
npm install -g @yodaos-pkg/aix-cli     # Node ≥ 20
aix preview ./my-agent --launch        # 本地预览，默认 480×352（blank）
aix preview ./my-agent --launch-target current   # 448×150 卡片视口
aix show ./my-agent                     # 打印最终 Agent Definition JSON
aix pack ./my-agent -o app.aix          # 打包（-O 优化 1~3 级）
aix list app.aix                        # 看包内文件
aix install ./my-agent                  # 装到设备（需 ADB + 开发者模式）
aix launch-page ./my-agent pages/index/index [--card]
aix launch-widget ./my-agent widgets/x/index
aix device                              # 设备/开发者模式/Widget 状态
```

- 包格式 `.aix`，内含 `META-INF/aix/manifest.json`，`VERSION` 是 UUID v4；`.aixignore` 排除文件（别把 `docs/ tests/ output/` 打进去）。
- 页面文件优先 `.ink` 单文件；同路径若同时有 `.ink` 和 `.wxml/.js/.json`，**优先 `.ink`**。
- 真机验证不可省：桌面预览只能验证布局与逻辑，**验证不了轴映射、实际帧率、光学呈现、镜腿手感**。

### 1.8 硬红线清单（做 3DoF 前先背下来）

| 红线 | 数值/规则 | 后果 |
| --- | --- | --- |
| **同步 JS 预算** | 每实例每段 **2,000 ms**（异步等待不计入），超时直接中断脚本并请求销毁实例 | 帧内长循环/大矩阵/批量绘制会直接杀实例 → 分批 + 让出事件循环 |
| **渲染分辨率** | 全屏 480×352；`rpx` 以屏宽 **480rpx** 为基准 | 按物理分辨率布局必错 |
| **Canvas 默认尺寸** | 未写 `width/height` 时为 **300×150** | 忘了宽高 → 画面被裁 |
| **Canvas 提交** | `wx.createCanvasContext(id)` + **`ctx.flush()`**；旧文档的 `canvas-id` + `ctx.draw()` 是旧写法 | 不 flush 永远白屏 |
| **Canvas 能力** | 只有 2D；**无 WebGL、无 OffscreenCanvas**（离屏用 `new Canvas(w,h)`） | 别规划 GPU 3D |
| **模块系统** | 仅 ESM；不支持 `require`/`module.exports`、顶层 await；import **必须带 `.js` 后缀** | 抄小程序代码跑不起来 |
| **WXSS 限制** | 无 3D transform/透视；`calc()` 只支持两个操作数 `+/-`；`::before/::after` 仅单行 `<text>` | 做不了 CSS 3D 卡片翻转 |
| **`subpackages` / `preloadRule`** | 会被解析，但**启动/导航尚未执行**分包与预下载 | 别指望它优化启动 |
| **局域网 / 数据预拉取** | 当前 **不支持**（toc 标 `unsupported`） | 设备间直连只能走云 WebSocket |
| **`.ink` 互斥** | 一个文件不能同时含 `<page>` 和 `<widget>`；`family` 与 app.json 不一致则不加载 | Widget 白屏 |
| **权限** | `app.json.permissions` 需声明 `CAMERA` / `RECORD_AUDIO` / `GEOLOCATION`；`navigator.permissions.query` **只读、无 request()**；传感器**无权限 API** | 真机静默失败 |
| **Agent Worker** | 无 UI、每 agent 仅 1 个 `open` worker、`lifetime: instant \| foreground`；异步必须 `event.waitUntil()` | 后台任务被提前终止 |

**文档里有歧义、要真机确认的 4 处**（已由笔记交叉核对）：Canvas `flush` vs `draw`（以 `flush` 为准）、Canvas `id` vs `canvas-id`（以 `id` 为准）、TTS `volume` 取值范围、加速度/角速度的物理单位（文档未标，需自行标定）。

---

## 2. 3DoF 到底能做什么、不能做什么

### 2.1 三个自由度 = 一台"原地旋转的摄像机"

```
世界坐标：x 向右，y 向上，z 向前（yaw=0 时）
yaw   +：向右转        pitch +：抬头        roll：绕视线轴侧倾
```

校准后，头部动作 = 摄像机朝向变化；空间面板的世界坐标**不变**，所以"东西长在空间里"。
但**视点永远在原点**——你往前走、侧移、蹲下，画面不会靠近/位移。

### 2.2 做不到的五件事（想清楚，否则会做出"假 AR"）

1. **走近物体 / 绕物体看**（无平移、无定位）；
2. **把界面钉在真实墙面/桌面上**（无 SLAM、无深度；只有"相对于校准姿势"的虚拟坐标系，会漂移）；
3. **真实遮挡**（没有深度缓冲，也没有场景网格）；
4. **双目立体**（单屏单目，没有左右眼视差）；
5. **高速精确交互**（凝视精度 1～2°，60Hz 不保证，点击只有镜腿单键）。

### 2.3 由此得出的四条"3DoF 第一性"设计定律

- **定律 1：视野就是画布。** 把信息放在"转头可达"的球壳上（水平 ±50～60°、垂直 ±20° 内最舒服），而不是放在"远处"。
- **定律 2：转头是粗操作，点击/语音是精操作。** 凝视负责"选区域"，点击/语音负责"下决定"。
- **定律 3：深度只能靠暗示。** 因为没有运动视差，深度感来自：透视大小、遮挡顺序、亮度衰减、网格/地平线、面板边缘角度。
- **定律 4：一切状态都要显式化。** 姿态可用/校准中/信号丢失/正在识别手势——用户必须随时知道系统"看不看得见、听不听得见"。

---

## 3. 通用架构：任何 3DoF 项目都是这五层

仓库 `aiui-3dof-spatial-menu` 的分层可以直接复用（它把"能在 Node 里测的纯逻辑"和"只能在宿主里跑的部分"彻底分开）：

```
your-3dof-app/
├── app.json                 # pages / widgets / agentWorkers / window
├── app.js                   # onLaunch/onShow/onHide/onError
├── AGENTS.md                # 智能体人设、能力边界、何时展示 UI
├── pages/index/index.ink    # 唯一入口：<script def> + <script setup> + <page> + <style>
├── lib/
│   ├── math3d.js            # 纯数学：四元数、坐标系、投影、裁剪（Node 可测）
│   ├── spatial-scene.js     # 空间布局 + 命中 + 凝视状态机 + 绘制（Node 可测，注入 ctx）
│   ├── page.js              # AIUI 页面适配：生命周期、传感器、调度器（宿主边界）
│   └── demo-pose.js         # 桌面模拟输入（显式隔离，绝不混入真机路径）
├── assets/                  # 图片/音频/字体（打进 aix）
└── tests/                   # node --test：数学、状态机、生命周期
```

### 3.1 坐标系与姿态解算（最容易翻车的地方）

传感器世界是 **Android rotation-vector 系：世界 Z 轴向上**；眼镜本地视线是 `[0,0,-1]`，本地 x 右、y 上。**不要把传感器坐标直接当摄像机坐标**。

正确做法（仓库 `relativeYawPitch` 的核心思想）：**在世界水平面上比较两条视线的夹角**，而不是 `inverse(base) × current`——后者在"初始歪头/抬头"时会把水平转头混进俯仰（轴串扰）。

```js
// 相对校准：base 是按下"校准"时的四元数
const b = rotateVectorByQuaternion([0,0,-1], base);     // 初始视线（世界系）
const c = rotateVectorByQuaternion([0,0,-1], current);  // 当前视线（世界系）

const bh = Math.hypot(b[0], b[1]), ch = Math.hypot(c[0], c[1]);
const yaw = Math.atan2(c[0]*b[1] - c[1]*b[0], c[0]*b[0] + c[1]*b[1]); // 水平夹角
const pitch = Math.atan2(c[2], ch) - Math.atan2(b[2], bh);             // 仰角差
// 视线接近垂直时 yaw 无定义 → 保留上一次有效 yaw
// roll 用右向量与视线的几何关系单独算
```

要点：
- 每帧 clamp pitch（如 ±1.5 rad）、wrap yaw 到 (-π, π]；
- 姿态**超过 ~0.3s 没更新** → 判定"信号不可用"，UI 显式降级，不要用旧值假装实时；
- **漂移是必然的**：提供"重新校准"入口（凝视下排"重新校准"→ 回校准页）；不要做跨启动的世界锚定。

### 3.2 把内容放进空间：弧面布局

```js
const RADIUS = 3.8;                       // 虚拟世界单位（不是米）
const angle  = degrees * Math.PI / 180;
const x = RADIUS * Math.sin(angle);       // 水平角
const z = RADIUS * Math.cos(angle);       // 深度
// 面板法线指向圆心：
const right  = [Math.cos(angle), 0, -Math.sin(angle)];
const normal = [Math.sin(angle), 0,  Math.cos(angle)];
```

- 半径 3.8 是"经验值"：太大 → 面板小、字小；太小 → 转头时透视畸变夸张、边缘飞速掠过。
- 上排/下排用不同 `y`（如 +0.60 / -0.53），形成"两层货架"。
- **面板坐标必须固定**。每帧把面板重新放到视线正前方 = 变成 HUD，空间感全丢。

### 3.3 投影（透视除法）

```js
// 相机基（yaw/pitch）：
forward = [cp*sy, sp, cp*cy]
right   = [cy, 0, -sy]
up      = [-sp*sy, cp, -sp*cy]

// 世界点 → 相机空间（eye 固定在原点）
cameraX = dot(p, right); cameraY = dot(p, up); cameraZ = dot(p, forward);

// 焦距由垂直 FOV 与画布高度决定：
focal = (height/2) / tan(fovY/2);         // 仓库用 72°，480×352
// 加 roll 后做透视除法：
sx = cx + (cameraX*cos(roll) + cameraY*sin(roll)) * focal / cameraZ;
sy = cy - (-cameraX*sin(roll) + cameraY*cos(roll)) * focal / cameraZ;
```

- `cameraZ <= 0.15` 的点直接丢弃（背面/近平面）；
- 面板四角用同一 `project()` 算，得到屏幕四边形；**画多边形用四边形，不要用 `maxWidth` 假装**（侧倾时矩形会变斜，文字会出框）；
- 需要更严谨就给多边形做近平面裁剪（仓库 `clipPolygonNear`，Sutherland–Hodgman）。

### 3.4 命中测试：中心射线 × 面板切平面

准心固定在屏幕中心，真正参与命中的是**相机正前方那条 3D 射线**（roll 不影响它）：

```js
const f = cameraBasis(yaw, pitch).forward;
for (const card of cards) {
  const denom = dot(f, card.normal);      // 法线背向视线 → 跳过
  if (denom <= 0.08) continue;
  const t = RADIUS / denom;               // 射线到切平面的距离
  const lx = t * dot(f, card.right);      // 面板局部 x
  const ly = t * f[1] - card.y;           // 面板局部 y
  if (Math.abs(lx) <= card.w/2 + margin &&
      Math.abs(ly) <= card.h/2 + margin) return card.id;
}
```

**绘制与命中必须用同一份空间数据**，否则会出现"看着没碰到却触发了"。

### 3.5 凝视状态机（决定手感的地方）

不要"数帧"，要**累加有效时间**，并处理六种异常：

```js
progress = Math.min(DWELL, progress + dt);   // DWELL = 3s（可降到 1.2～2s）
```

必须实现的护栏（照抄仓库思路）：

| 护栏 | 规则 |
| --- | --- |
| 启动保护 | 显示后 ~0.65s 不累计（避免校准完立刻误选） |
| 数据过期 | 姿态超过 ~0.30s 未更新 → 清零 |
| 长帧/卡顿 | 单帧 `dt > 0.25s` → 视为不可信，清零 |
| 换目标 | 目标一变，进度归零 |
| 边缘抖动 | 目标外但仍在容差（+0.07）且累计 `miss ≤ 0.12s` → 保留进度但**不增长** |
| 已经选过 | 必须**先移开视线**才能再次自动选中同一目标 |
| 页面隐藏 | `suspend()`：清进度、停表、停传感器；回来保留校准基准 |
| 完成态 | 0.32s 的"闭合"过渡，**只有在闭合帧绘制完成后**才 `takeSelection()` 返回一次 |

手感建议：默认 **1.5～2.5s 凝视 + 单击确认双通道**；纯凝视 3s 只适合"演示/低频菜单"；高频操作一律"凝视选中 + 点击执行"。

### 3.6 渲染与文字

- 一个页面**一张 Canvas**、一个调度器。仓库用 `setTimeout` 目标 ~33ms；更推荐 **`requestAnimationFrame`**（v0.14 起支持，能拿到设备可提供的最高帧率），并在 `onHide` 里 `cancelAnimationFrame`。`dt` 用 `Date.now()` 真算。别开多个动画循环。
- 取上下文：`wx.createCanvasContext('scene')`（**id 不带 `#`**，未挂载/找不到返回 `null`，建议 `onReady` 后取）；绘制完 **`ctx.flush()`** 提交。旧指南里的 `canvas-id` + `ctx.draw()` 是旧写法，可做 fallback 判断。
- 离屏：`new Canvas(w, h).getContext('2d')` 做静态层缓存；`createImageBitmap()` 缩放图片；`convertToBlob({ type: 'image/jpeg', quality: 0.9 })` 导出（默认 png，jpeg 会把透明合成为黑底）。
- 每帧顺序：清屏 → 绘空间网格/地平线（可选） → 逐面板投影&画四边形 → 面板内文字 → 准心/进度环 → `ctx.flush()`。
- 文字排版：把面板四角投到屏幕，得到四边形，在**面板自身坐标系**里求一个能塞进四边形的缩放（四条边约束取最小），最小可读比例以下直接不画（如 < 0.45）。
- 缓存 `measureText` 结果（仓库上限 160 条），否则每帧测量会拖慢。
- 剔除：中心点屏幕坐标超出画布 ±130px 直接跳过；线段坐标绝对值 > 5000 不画（防极端角度爆坐标）。
- `ctx.flush()` 只是提交请求，**不代表已经上屏**；不要用它当"帧完成"信号。

### 3.7 生命周期与功耗（眼镜最容易被投诉的点）

```js
onLoad(query)   // 一次性：建 view/scene，读参数
onReady()       // 首帧绘制完成后：拿 ctx、开始第一次 paint
onShow()        // 每次可见：启动传感器 + 启动调度器（要幂等）
onHide()        // 每次不可见：清定时器、stop 传感器、scene.suspend()
onUnload()      // 彻底释放：ctx=null、移除监听、断连接
// 运行时会在 onUnload 前自动 disableWorldAwareness()
```

护栏写法：
- `onShow` 里 `if (this._visible) return;`，避免重复启动；
- 传感器回调里比较实例身份 `if (this._sensor !== s) return;`，丢弃旧实例的迟到回调；
- `onHide` 后不要再渲染/累计；回来时**等待新的真实读数**，不要用缓存的旧姿态；
- 页面隐藏 = 停表；页面卸载 = 释放；连接用 `close()`、轨道用 `stop()`、播放器用 `destroy()`。

### 3.8 输入融合：四种输入怎么分工

| 输入 | 角色 | 典型映射 |
| --- | --- | --- |
| 凝视 | 选"哪一块" | 高亮/展开/进度环 |
| 镜腿点击（`GlobalHook`） | 确认 | 执行当前凝视目标 |
| 镜腿滑动（`ArrowUp/Down`） | 连续量 | 翻页、缩放、切组、调音量 |
| 头势（nod/shake） | 快速二元 | 点头=是/下一页；摇头=否/退出 |
| 语音 | 长文本/意图 | "记一下""下一步""换一个""回到上面" |
| 返回键 | 系统级 | 保留原生返回；只有表单/游戏才 `preventDefault` |

反模式：让用户"凝视 + 再凝视"完成确认；把 `Enter` 和 `GlobalHook` 都绑到同一个动作又没去重；头势当高风险操作授权。

**焦点遍历要自己实现**：文档没有公开"方向键在元素间的空间遍历算法"和首焦点规则，所以 3DoF 菜单最稳的做法是——页面 `onKeyDown` 里拦截 `ArrowUp/Down`（必要时 `preventDefault()`），自己维护 `selectedIndex` + class 高亮；`Enter`/`GlobalHook` 触发执行。这样焦点顺序可控、可测，也不依赖宿主实现细节。

### 3.9 性能预算

- 目标：**UI 线程每帧 < 8ms**（留一半余量给渲染）；面板数量 5～12 个、线段 < 100 条。
- 传感器 30～60Hz 请求即可，**不要用定时器轮询传感器**（用 `reading` 事件）。
- 高频数据（姿态、进度）用"只提交最新值 + rAF 合并"；`setData` 一次批量更新，按路径更新。
- 静态 HUD 不要 60fps 重绘：只在姿态变化超过阈值（如 0.3°）或状态变化时画。
- 长任务（LLM/图片）放到 Promise/Worker（`workers/`），UI 只显示进度。
- 真机看三件事：连续转头 3 分钟是否掉帧/发热、页面反复进出后定时器是否还在跑、网络慢时队列是否有上限。

### 3.10 测试策略（仓库最值得抄的部分）

1. **纯函数单测**（Node `node --test`，零依赖）：四元数/投影/命中/状态机全部可测；用一个 Proxy 假 canvas 提供 `measureText`、吞掉所有绘制调用。
2. **确定性姿态合成**：测试里用 `pose(yaw,pitch,roll)` 造四元数（含 90° 安装轴），覆盖"初始歪头不串轴""360° 回绕""极端角度坐标有限"等。
3. **页面生命周期测试**：把 `import wx from 'wx'` 改写成 `globalThis.__demoWx`，用 `data:` URL 动态 import 页面模块，伪造 `AbsoluteOrientationSensor`，验证：无传感器不启动真机追踪、隐藏释放资源、回来保留基准、旧实例回调被忽略。
4. **桌面模拟必须显式**：单独 `demo-pose.js`，用户主动选择才进入，UI 持续标注"模拟姿态"；**模拟永不进入真机读取路径**。
5. **打包/结构检查脚本**：语法检查、相对 import 存在性、`.ink` 只有一个入口/一个 `<page>`、`<script def>` 是合法 JSON。
6. **真机清单**：轴映射（抬头是否向上）、校准手感、3 分钟漂移、镜腿点击/滑动、语音唤醒、低电/断连、强光下可读性。

### 3.11 发布前检查

- `aix show` 看最终 Definition（页面路径、widget、worker、engine）；
- `.aixignore` 排除 `docs/ tests/ scripts/ output/ .github/`；
- `aix pack -O --opt-level 2/3` 再 `aix list` 确认无多余文件；
- `aix install` 后 `aix launch-page/launch-widget` 实测；
- 单色/全彩两套设备分别验证（`@media (color)/(monochrome)` + `window.matchMedia`，不要用设备名/屏宽判断）；
- 手机确认上传 ≠ 云端索引完成；提审走 AIUI Studio。

---

## 4. 最小可跑代码骨架

`pages/index/index.ink`：

```html
<script def>
{
  "navigationBarTitleText": "空间面板",
  "description": "全屏 3DoF 空间交互示例",
  "schema": { "data": { "type": "object", "properties": {}, "additionalProperties": false } }
}
</script>

<script setup>
import { createScene } from '../../lib/page.js';
export default createScene();
</script>

<page>
  <view class="page">
    <canvas id="scene" width="480" height="352" class="scene" bindtap="onTap"></canvas>
    <text ink:if="{{error}}" class="error">{{error}}</text>
  </view>
</page>

<style>
.page  { width:100%; height:100%; background:#000; position:relative; overflow:hidden; }
.scene { width:480px; height:352px; }
.error { position:absolute; left:24px; top:90px; width:432px; color:#40ff5e; font-size:16px; }
</style>
```

`app.json`：

```json
{
  "agentName": "空间面板",
  "agentDesc": "通过转头查看的空间菜单，凝视确认。",
  "pages": ["pages/index/index"],
  "window": { "navigationBarTitleText": "空间面板" }
}
```

`lib/page.js` 骨架（关键在生命周期与调度器）：

```js
import wx from 'wx';
import { createView } from './math3d.js';
import { createSpatialHall, CARDS } from './spatial-scene.js';

export function createScene() {
  return {
    data: { error: '' },
    onLoad() {
      this._view = createView(480, 352, 72);          // 垂直 FOV 72°
      this._scene = createSpatialHall(CARDS);
      this._visible = false; this._started = false;
    },
    onReady() {
      try { this._ctx = wx.createCanvasContext('scene'); this._paint(); }
      catch (_) { this.setData({ error: '画布暂不可用，请返回重试' }); }
    },
    onShow() {
      if (this._visible) return;
      this._visible = true; this._last = Date.now();
      this._startSensor(); this._loop();
    },
    onHide() { this._release(); },
    onUnload() { this._release(); this._ctx = null; },

    _startSensor() {
      if (this._sensor) return;
      if (typeof AbsoluteOrientationSensor !== 'function') {
        this._sceneMessage = '未收到姿态；可在电脑上使用明确标注的模拟'; return;
      }
      const s = new AbsoluteOrientationSensor({ frequency: 60 });
      this._sensor = s;
      this._onReading = () => {
        if (!this._visible || this._sensor !== s) return;   // 丢弃旧实例迟到回调
        const q = s.quaternion;
        if (!q || q.length < 4 || !Array.from(q).every(Number.isFinite)) return;
        this._latest = Array.from(q); this._readingAt = Date.now();
        this._scene.reading(this._latest);
      };
      s.addEventListener('reading', this._onReading);
      s.addEventListener('error', () => this._stopSensor());
      s.start();
    },
    _stopSensor() { const s = this._sensor; this._sensor = null;
      if (!s) return; try { s.removeEventListener('reading', this._onReading); s.stop(); } catch (_) {} },

    _loop() {
      // 与仓库保持一致用 setTimeout；也可以换成 requestAnimationFrame（0.14+，推荐）
      if (!this._visible) return;
      const t = Date.now(), dt = Math.max(0, (t - this._last) / 1000); this._last = t;
      this._scene.update(dt); this._paint();
      const id = this._scene.takeSelection(); if (id) this._activate(id);
      this._timer = setTimeout(() => { this._timer = null; this._loop(); },
        Math.max(12, 33 - (Date.now() - t)));
    },
    _paint() {
      if (!this._ctx || !this._visible) return;
      this._scene.render(this._ctx, this._view);
      this._scene.reticle(this._ctx, this._view);
      this._ctx.flush?.();
    },
    _release() {
      this._visible = false;
      if (this._timer !== null) clearTimeout(this._timer);
      this._timer = null; this._stopSensor(); this._scene.suspend();
    },

    // —— 业务入口：只在这里接自己的逻辑 ——
    _activate(id) { /* 打开页面、发请求、播报… */ },
    onTap() { if (this._scene.target) this._scene.select(this._scene.target); },
    onKeyUp(e) { if (e.code === 'GlobalHook') this.onTap(); /* Backspace 留给宿主 */ },
  };
}
```

> 完整实现（含四元数、投影、命中、状态机、文字适配、模拟输入）见
> [lib/math3d.js](https://github.com/twinkle10010/aiui-3dof-spatial-menu/blob/main/lib/math3d.js)
> 与 [lib/spatial-hall.js](https://github.com/twinkle10010/aiui-3dof-spatial-menu/blob/main/lib/spatial-hall.js)。

---

## 5. 设计规范速查（直接抄）

### 5.1 单色（Green）

- 层级只用：主色 100% / 60% / 40% / 8% 四档透明度 + 描边 1/2/4px + 字重。
- 卡片 = 纯黑 surface + 2px 绿描边 + 12 圆角；高亮 = 40% 绿填充 + 强调描边。
- 错误态也是绿色：8% 填充 + 40% 边框 + 主绿文字，别用红。
- 按钮用"描边 + 文字"而不是实心块。
- 标题 monospace、正文 sans-serif，靠字体族再拉一层层级。
- 内容高度 ≤ 352，超了滚动；不要无限往下长。

### 5.2 全彩（Rokid Color）

- 纯黑 = 透明；白字；关键内容 alpha ≥ 40%；不要给整张卡片加 `opacity`。
- 最外层卡片**无边框**；内部卡片 1px 白 30%；聚焦/选中 1px 白 100%；分割线 1px 40%。
- 字号 14～24dp；图标 ≥ 12×12；`--app-width` 主题默认 448，需要时覆盖为 480。
- 状态不要只靠颜色：文字/图标/形状一起用。

### 5.3 交互与反馈

- 每一个动作都要有**视觉或声音反馈**，且反馈要在 100ms 内出现（哪怕只是高亮）。
- 核心交互元素放在舒适 FOV：水平 ±30°、垂直 ±15°（保守值）。
- 凝视进度必须可见（环/条）；识别中（头势/语音）必须可见；失败必须可恢复。
- 默认保留 `Backspace` 原生返回；只在确有必要时拦截。
- 语音是"打断/补充"的最佳通道：任何多步流程都要给"语音跳过"的口子。

### 5.4 3DoF 专属坑位清单

- [ ] 屏幕中心准心是否一直可见（用户需要知道"我在瞄哪"）
- [ ] 面板是否真的固定在空间（转头回来看还在原位）
- [ ] 是否有"重新校准"入口，且校准前有明确提示（看正前方、放平视线）
- [ ] 姿态丢失时是否有明确降级 UI（而不是画面冻结/乱跳）
- [ ] 凝视 3 秒是否会被误触（启动保护、边缘容差、已选目标需移开）
- [ ] 文字是否在侧倾/大角度时仍然在框内（四边形适配，不是 maxWidth）
- [ ] 极端角度（±180° yaw、±85° pitch）坐标是否有限、不乱画
- [ ] 页面隐藏后传感器/定时器是否真的停了
- [ ] 桌面上是否有"显式模拟"入口，且明确标注不代表真机
