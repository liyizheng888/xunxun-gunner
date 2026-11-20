# 学习地图：AIUI 文档 261 页怎么读、哪些是 3DoF 的必修课

> 配套：[01-3dof-dev-playbook.md](01-3dof-dev-playbook.md) · [02-3dof-ideas.md](02-3dof-ideas.md)
> 本次已把 open.rokid.com/aiui 全站 **261 页**（AIUI 235 页 + Ink 26 页，latest / v0.21.0）逐页读完并转成本地文本，分 6 组做了精读笔记（见 `rokid-research/notes/`）。

---

## 1. 文档全貌（你面对的是什么）

| 分组 | 页数 | 内容 | 对 3DoF 的价值 |
| --- | --- | --- | --- |
| `guide/` | 53 | 快速开始、概念、项目结构、框架、运行时、基础能力、调试、打包发布、性能、FAQ | ★★★★☆ 决定项目结构与红线 |
| `framework/` | 31 | Open Agent Format（AGENTS.md/app.json/page/widget/worker/module/assets/packages）+ WXML + WXSS | ★★★★★ 决定 `.ink` 怎么写、页面怎么被调起 |
| `api/` | 46 | 框架 API、传感器、Canvas、AI、网络、媒体、存储、权限…… | ★★★★★ 传感器 + Canvas 是 3DoF 的全部 |
| `components/` + `design/` + `tools/` + `cloud/` + `changelog/` | 46 | 31 个组件、单色/全彩视觉规范、交互规范、Studio/Editor/CLI/Skills、云端、更新日志 | ★★★★☆ 决定"长什么样、怎么交付" |
| `tutorials/` | 58 | getting-started / interface / data / framework / ai / device / delivery 的最小可运行示例 | ★★★★☆ 抄代码最快的入口 |
| `ink/` | 26 | Ink 运行时、宿主集成、capability 契约、.ink 格式、眼镜/手机/Web 集成 | ★★★☆☆ 想懂"为什么 API 会不可用"必读 |

**一个必须先建立的心智模型**：

```
AGENTS.md（智能体人格/边界）
   └─ app.json（pages / widgets / agentWorkers / permissions / window）
        ├─ pages/index/index.ink   ← 你写的界面（<script def> + <script setup> + <page> + <style>）
        ├─ widgets/*/index.ink     ← 常驻/叠加小界面
        └─ workers/*.js            ← 后台任务
               ↓ 编译打包
            .aix（AI eXecutable，OAF 规范，内含 META-INF/aix/manifest.json + UUID VERSION）
               ↓ 安装
        Rokid Glasses 上的 Ink 运行时（Skia 渲染 + JS 引擎）
               ↓ 能力由宿主显式注册
        IMU / Canvas / ASR / TTS / LLM / 蓝牙 / 相机 …
```

---

## 2. 三条阅读路线

### 路线 A：48 小时能做出可演示 3DoF demo（推荐先走这条）

| 顺序 | 读什么 | 为什么 |
| --- | --- | --- |
| 1 | `guide/quickstart`（6 篇）+ `guide/overview` + `guide/structure` | 知道 AIUI 是什么、项目长什么样 |
| 2 | `framework/open-agent-format/page/definition` + `page/lifecycle` + `page/events` + `page/target` + `page/focus` | **3DoF 页面的全部生命周期与输入事件** |
| 3 | `guide/basic/device/imu` + `api/device/absolute-orientation-sensor` | 拿到四元数 |
| 4 | `api/framework/page`（`enableWorldAwareness`）+ `components/canvas-chart/canvas` + `api/canvas` | 头姿 + 画布 |
| 5 | `design/visual/monochrome` + `design/interaction` | 单绿规范与眼镜交互 |
| 6 | `tools/cli` + `guide/debug/intro` | `aix preview` / `pack` / `install` |
| 7 | 对照 [aiui-3dof-spatial-menu](https://github.com/twinkle10010/aiui-3dof-spatial-menu) 源码 | 把上面串成一个完整实现 |

### 路线 B：一周系统掌握（想长期做）

在 A 的基础上补：

- `guide/framework`（intro/category/logic/ui/full-color）→ 理解对话式 vs 沉浸式、UI 两种写法；
- `guide/runtime`（env/js/mechanism）→ 知道 JS 兼容性红线（ESM only、2s 预算）；
- `framework/wxml` + `framework/wxss` 全部 → 决定你用 WXML 还是纯 Canvas；
- `api/framework/*` + `api/ai/*` → 完整能力盘；
- `guide/performance` 全部 → 功耗/帧率/弱网；
- `guide/bundle` + `guide/debug` → 交付链路；
- `ink/guide/host-environment` + `ink/api/host-integration-capabilities` → 为什么某些 API 在真机上"不存在"。

### 路线 C：按需查（做项目时）

| 我要…… | 看这篇 |
| --- | --- |
| 声明页面/配置字段 | `framework/open-agent-format/page/definition` |
| 接按键/语音唤醒/头势 | `framework/open-agent-format/page/events` |
| 处理焦点/返回键 | `framework/open-agent-format/page/focus` |
| 让页面全屏 | `framework/open-agent-format/page/target` |
| 读姿态 | `api/device/absolute-orientation-sensor`、`api/framework/page`（world awareness） |
| 画东西 | `api/canvas`、`components/canvas-chart/canvas` |
| 语音链路 | `api/ai/speech-recognition`、`api/ai/speech-synthesis`、`api/ai/language-model` |
| 做卡片态/沉浸态切换 | `design/visual/*`、`guide/framework/full-color` |
| 常驻小界面 | `framework/open-agent-format/widget` |
| 后台任务 | `framework/open-agent-format/agent-worker` |
| 推送消息到眼镜 | `cloud/notifications` |
| 打包/装机 | `tools/cli`、`guide/bundle/*` |
| 性能/功耗 | `guide/performance/*` |
| 能力为什么不可用 | `ink/api/host-integration-capabilities` |

---

## 3. 文档里"没有"的东西（这才是 3DoF 的真功夫）

这 261 页读完，你会发现平台**没有**提供下面这些，必须自己做——这也是仓库那 500 行代码的价值：

1. **3DoF 的姿态解算**：没有"yaw/pitch/roll"API，没有欧拉角、没有真北、没有坐标系手性说明 → 自己从四元数算，且必须真机验证符号。
2. **空间布局**：没有"把面板放在空间某处"的组件 → 自己定半径/角度/法线。
3. **投影与裁剪**：没有 3D 相机 → 自己做透视除法与近平面裁剪。
4. **凝视/驻留（dwell）**：全站文档中**没有 gaze/dwell 的 API 或规范**，只有头部手势（nod/shake）→ 自己实现状态机（启动保护、丢帧、长帧、抖动容差、已选目标需移开）。
5. **命中测试**：没有射线拾取 → 自己做"中心射线 × 切平面"。
6. **投影四边形内的文字排版**：没有"文字随透视缩放"的能力 → 自己做四边约束求缩放。
7. **校准/漂移处理**：没有世界锚定 → 自己做"看正前方校准 + 重新校准入口"。
8. **焦点空间遍历**：焦点系统只给了 `:host-focus` 和 `bindfocus`，没给空间顺序 → 自己接管方向键、维护 `selectedIndex`。

> 结论：**AIUI 提供的是"能力 + 载体"，3DoF 提供的是"数学 + 交互状态机"**。前者读文档就会，后者只能读源码 + 真机调。

---

## 4. 读完必须记住的 12 个数字

| # | 数字 | 含义 |
| --- | --- | --- |
| 1 | **480 × 352** | 全屏参考画布（逻辑尺寸） |
| 2 | **448 × 150** | 对话卡片容器视口（`aix preview --launch-target current`；主题 `--app-width` 默认 448） |
| 3 | **480rpx** | WXSS 中屏宽基准 |
| 4 | **2,000 ms** | 每实例每段同步 JS 预算 |
| 5 | **30–60 Hz** | 传感器建议频率（只是 hint） |
| 6 | **3.8** | 仓库用的虚拟弧面半径（世界单位，不是米） |
| 7 | **72°** | 仓库用的垂直 FOV 参数 |
| 8 | **3 s / 0.65 s / 0.30 s / 0.25 s / 0.32 s** | 凝视时长 / 启动保护 / 数据过期 / 长帧阈值 / 闭合时长 |
| 9 | **`#40ff5e`** | 单色主绿；四档透明度 100/60/40/8% |
| 10 | **14–24 dp、≥12×12** | 全彩字号区间与图标最小尺寸 |
| 11 | **`GlobalHook`** | 镜腿按键的 `event.code` |
| 12 | **`_blank` / `_current`** | 全屏 / 卡片 两种宿主承载位 |

---

## 5. 阅读产物在哪

```
rokid-research/
├── urls.txt / manifest.tsv     # 261 个页面的 URL 清单
├── html/                      # 抓取下来的原始 HTML（9.7 MB）
├── md/                        # 转成纯文本的 261 篇文档（便于检索）
├── convert.py                 # HTML → Markdown 转换脚本
└── notes/                     # 6 组精读笔记（共约 3,000 行）
    ├── 01-guide.md                     # guide 53 篇 + 15 条 3DoF 结论
    ├── 02-framework.md                 # framework 31 篇 + 12 条结论
    ├── 03-api.md                       # api 46 篇 + 15 条结论 + 文档歧义表
    ├── 04-components-design-tools.md   # 组件/设计/工具/云/更新日志 46 篇 + 12 条结论
    ├── 05-tutorials.md                 # 教程 58 篇 + 代码骨架 + 25 条工程习惯
    └── 06-ink.md                       # Ink 26 篇 + 12 条结论
```

检索示例（不用再翻网页）：

```bash
cd rokid-research/md && grep -l "AbsoluteOrientationSensor" *.md
cd rokid-research/md && grep -n "2,000\|2000" 017_guide__runtime__js.md
```

---

## 6. 下一步动手清单

- [ ] `npm create @yodaos-pkg/aiui-agent@latest my-3dof-app`
- [ ] `npm i -g @yodaos-pkg/aix-cli` → `aix preview ./my-3dof-app --launch`
- [ ] 抄 [lib/math3d.js](https://github.com/twinkle10010/aiui-3dof-spatial-menu/blob/main/lib/math3d.js) + [lib/spatial-hall.js](https://github.com/twinkle10010/aiui-3dof-spatial-menu/blob/main/lib/spatial-hall.js) 进项目
- [ ] `aix install ./my-3dof-app` → 真机验证三件事：**抬头是否向上、左右转是否跟手、凝视 3 秒能否稳定选中**
- [ ] 用 [02-3dof-ideas.md](02-3dof-ideas.md) 的评分卡挑一个想法，按 MVP 范围做出来
