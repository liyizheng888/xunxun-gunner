# Rokid AIUI 3DoF 研究与创意包

> **Gitee 仓库**：<https://gitee.com/xiongwenhao6/xunxun-gunner>  
> `git clone https://gitee.com/xiongwenhao6/xunxun-gunner.git`  
> 仓库包含文档、可玩源码、AI 生成素材与真机截图；`node_modules`、演示 MP4、原始生成图不入库（见 `.gitignore`）。


三份文档，按顺序读：

| 文件 | 是什么 | 适合谁 |
| --- | --- | --- |
| [01-3dof-dev-playbook.md](01-3dof-dev-playbook.md) | **3DoF 开发手册**：平台事实基线（显示/输入/传感器/AI/工具链）、3DoF 能做什么不能做什么、通用五层架构、四元数与投影/命中/凝视状态机的可复制代码、视觉与交互规范、测试与发布清单 | 要动手写 3DoF 应用的人 |
| [02-3dof-ideas.md](02-3dof-ideas.md) | **22 个创意**（设计 5 / 工作 6 / 生活 7 / 娱乐 7 + 3 个平台级），每个含场景、3DoF 交互、技术实现、MVP、风险；附评分卡、优先级矩阵、90 天路线 | 找方向、做产品规划的人 |
| [03-learning-map.md](03-learning-map.md) | **学习地图**：261 页官方文档的分组价值、3 条阅读路线、按需查询表、文档里"没有"的 8 件事、必记的 12 个数字 | 想系统补课 / 带团队的人 |
| [game-railgunner/](game-railgunner/README.md) | **可玩原型 + 演示视频**：《迅迅枪手》3DoF 空间射击——转头瞄准、歪头闪避、轻拍射击/过载；全中文界面、宽轨道+空中无人机/地面单位、AI 生成精灵、47 个单测、排行榜+账号授权（官方授权 + 自建后端）、程序化音效+音乐、首次教程+灵敏度校准+12 枚勋章、真机 ADB/aix 部署与 86 秒带配乐演示片 | 想直接看"3DoF 游戏长什么样"的人 |

## 调研底料（不直接看也行）

- 全站 **261 页**（AIUI 235 + Ink 26，latest/v0.21.0）已抓取并转文本：`../rokid-research/md/`
- 6 组精读笔记（约 3,000 行）：`../rokid-research/notes/`
- 参考实现：<https://github.com/twinkle10010/aiui-3dof-spatial-menu>

## 30 秒版结论

1. 3DoF = 只有旋转的头部追踪；内容在"以头为中心的球壳"上，**没有平移/定位/遮挡/立体**。
2. 平台给的是"能力 + 载体"（传感器、Canvas、ASR/TTS/LLM、网络、Widget、通知），**3DoF 的数学与凝视状态机要自己写**——官方文档里没有 gaze/dwell。
3. 真正适合 3DoF 的四类场景：**双手占用、看一眼就够、需要环视、摘掉眼镜就不成立**。
4. 最先做的两个 demo：**空间记忆卡**（3 天，验证空间界面是否真的更好用）与**环形密室**（7 天，验证环视玩法）。
