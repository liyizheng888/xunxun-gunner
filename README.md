# 迅迅枪手

Rokid 眼镜上的 3DoF 射击小游戏：**转头瞄准，自动开火，轻拍镜腿释放脉冲**。你守在一条废墟街道上，敌人只从正前方 ±30° 逼近，小幅转头就能覆盖整个战场。

![废墟战场](game-railgunner/output/readme-ruins-play.png)

| 首页 | 升级选技能 | 结算 |
| --- | --- | --- |
| ![首页](game-railgunner/output/readme-home.png) | ![升级](game-railgunner/output/readme-levelup.png) | ![结算](game-railgunner/output/readme-over.png) |

*以上画面由游戏的真实渲染代码在电脑上生成，不是真机照片。*

## 特点

- **舒适**：敌人只在 ±30° 内出现；向一侧看太久会提示回正。
- **简洁首页**：固定菜单，前后滑动选择、轻拍确认，不使用陀螺仪。
- **废墟战场**：断墙残楼、塌桥、瓦砾和烟柱，背景压暗，怪物始终最醒目。
- **成长**：无尽波次、20 级经验、11 种技能、12 枚勋章。
- **不挑传感器**：没有头部数据时，自动改为滑动切换目标。
- **完全离线**：没有登录、排行榜和联网，成绩只存在本机。

## 操作

| 动作 | 首页和菜单 | 对局中 |
| --- | --- | --- |
| 转头 | — | 瞄准，对准后自动开火；升级时对准技能卡 |
| 轻拍镜腿 | 确认 | 释放脉冲（需充满）；升级时选定技能 |
| 前后滑动 | 移动高亮 | 校准正前方；升级时换卡；没有头部数据时切换目标 |
| 双击镜腿 | 确认 | 暂停：继续 / 返回主页 |
| 返回键 | 子页面回首页；首页退出 | 暂停 |

## 开始使用

桌面预览（在 `game-railgunner/` 下运行，再打开 <http://localhost:8080/web/>）：

```bash
python3 -m http.server 8080
```

测试、打包和装机见 [game-railgunner/README.md](game-railgunner/README.md)。

## 仓库内容

| 路径 | 内容 |
| --- | --- |
| [game-railgunner/](game-railgunner/README.md) | 游戏源码、测试和工具 |
| [game-railgunner/docs/DEVLOG.md](game-railgunner/docs/DEVLOG.md) | 各版本开发记录 |
| [01-3dof-dev-playbook.md](01-3dof-dev-playbook.md) | Rokid AIUI 3DoF 开发手册 |
| [02-3dof-ideas.md](02-3dof-ideas.md) | 3DoF 应用创意 |
| [03-learning-map.md](03-learning-map.md) | 官方文档学习地图 |
| [ark-art-pipeline.md](ark-art-pipeline.md) | AI 美术素材流程 |
| [legal/](legal/) | 隐私政策与用户协议 |

## 当前状态

103 个自动测试已在浏览器环境全部通过。最新版的首页、镜腿手势、开局校准和帧率**尚待真机验证**；`legal/` 中关于排行榜和登录的内容尚未更新。
