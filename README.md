<h1 align="center">
  <img src="resources/mark.svg" width="42" height="42" alt="" align="absmiddle">
  GameEvolve
</h1>

<p align="center">
  <strong>从构想开始制作新游戏，或让 AI 试玩、改进已有游戏。</strong><br>
  在独立副本里开发，按实际操作复测。支持离线 Web 游戏和 Unity 工程。
</p>

<p align="center">
  <a href="https://github.com/CLRedfield/GameEvolve/releases/download/v1.12.0/GameEvolve-1.12.0-win-x64.zip"><strong>下载 GameEvolve 1.12.0 · Windows x64 便携版</strong></a>
  &nbsp; · &nbsp; <a href="#第一次运行">快速上手</a>
  &nbsp; · &nbsp; <a href="docs/guide.md">使用手册</a>
  &nbsp; · &nbsp; <a href="docs/guide.md#源码与命令行">源码与 CLI</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/workbench-dark.png">
  <img src="docs/screenshots/workbench-light.png" width="100%" alt="GameEvolve 工作台：左边是原版主菜单，右边是放大「开始航行」按钮后的实机画面，下方可以试玩、查看差异或采纳。">
</picture>

**按钮放大了，还能进游戏吗？** 在演示游戏《潮汐灯塔》里，GameEvolve 把「开始航行」的字号从 **14 px** 调到 **32 px**，再点击按钮，确认能进入第一关「穿过浅滩」。这是 v1.7.0 按本地配置运行的实测结果，原工程没有改动。

## 从构想开始

用 **[创造游戏](docs/guide.md#创造游戏)** 把想法做成可以试玩和导出的工程。连接模型后选「创造游戏」，不选项目就从空白 Web 开始。也可以先在对话中讨论，再进入制作。

> 做一款撤离探险游戏。每次深入都要在补给和背包空间之间取舍，撤离要有代价；第二次出发时玩家应该能换一种走法。具体体量和开发顺序由你定。

想先审策划，在「+」里选「先规划」。展开策划可看规则、预计体量、内容差异和阶段验收条件。点「按方案继续」并发送才开始制作。还有内容没过验收时会列出缺口，可以从保留版继续；不会把首个可玩原型算成整个计划已完成。

制作档案可按需记录具名内容、工程依赖、独立验收条件和体验分析。工作台和报告区分逐项核实、终点证据与抽测；实机评审还能另组输入路线查漏。中间版本按依赖复用已核实的证据，最终候选完整复测。详见[创造游戏的验收范围](docs/guide.md#创造游戏)。

## 教它复现你的玩法

在 Web 保留版打开 **[演示与回归](docs/guide.md#演示与回归)**，亲自玩一遍，按 F8 标记问题。调整步骤，写清最终应该发生什么，再从头重放两次。未通过的路线能写成修复草稿；稳定通过的路线可以和旧检查一起跑，成为下一个版本的验收条件。

## 从一个可玩版本继续

打开 **[项目工作台](docs/guide.md#项目工作台)**，在当前分支整理任务、问题和设计决定，回查对应的实测版本。想改需求时，先核对原要求、新要求和受影响的阶段，再确认开分支。旧版本的记录不会被改写，新要求也不会因为旧功能通过了复测就算完成。

**[项目体检](docs/guide.md#项目体检)** 可以离线重放 Web 保留版两次，分开列出实测失败、待验证的输入和界面风险，以及尚未验证的玩法。把发现转成有证据的任务，或说明为什么是有意设计。

## 第一次运行

1. **解压启动。** 下载 [GameEvolve 1.12.0 · Windows x64 ZIP](https://github.com/CLRedfield/GameEvolve/releases/download/v1.12.0/GameEvolve-1.12.0-win-x64.zip)，完整解压后双击 `GameEvolve.exe`（请保留旁边的 `app` 文件夹），无需安装 Node.js。有 D 盘时默认沿用 `D:\GameEvolve`，没有 D 盘也能使用。首次体验可点「雾岬信号」，无需账号，几步就能看到本地实测和导出结果。
2. **选择项目。** 点输入框下方的「选择项目」，打开你信任的游戏目录。

   | 游戏类型 | 选择哪个目录 | 本机需要 |
   | --- | --- | --- |
   | Web | 含 `index.html`、能离线运行的发布目录 | Chrome 或 Edge |
   | Unity | 含 `Assets`、`Packages`、`ProjectSettings` 的工程根目录 | [Unity CLI、匹配的 Editor 和测试依赖](docs/guide.md#unity-cli-接入) |

3. **先试一次本地检查。** 将输入框左下角的「自动」切换成「本地检查」，点右侧橙色箭头。无需登录或准备配置，就能检查首屏按钮是否太小、有没有被挡住，以及游戏运行时是否报错。

![已选中「潮汐灯塔」的本地检查界面，右侧可以载入配置，或直接点箭头开始检查](docs/screenshots/local-check.png)

不加载配置时，本地检查只看首屏，不改游戏。要像《潮汐灯塔》那样自动调整字号，可以用「生成配置」得到 `project.json`，填好回放步骤、可改文件和对应的 CSS 变量，再点「载入配置」。[查看这次演示的配置](docs/guide.md#示例放大按钮并复测第一关)

## 用一句话交代改动和验收条件

在「设置 → 模型与账号」登录订阅，或点「[添加 API](docs/guide.md#使用-api)」填写接口地址、模型 ID 和 API Key。选好项目，把工作方式切回「自动」。告诉助手**改哪里、什么不能变、改完怎么验证**。例如：

> 把主菜单「开始航行」的字号调到 32 px，保留原来的配色。改完点一次，确认能进入第一关「穿过浅滩」。

点 **＋** 可以指定可编辑的文件，选择试玩强度和 UI 改动幅度。只想看方案，选「先规划」；想让助手试玩并指出问题，但不改代码，选「仅评审」。

![自动模式下的任务草稿：已展开任务选项，UI 改动幅度选「小」，可以指定项目文件、试玩方式与轮数](docs/screenshots/task-options.png)

> [!NOTE]
> 使用在线模型时，相关源码、实机画面和参考图可能发送给所选提供方。请勿把密钥或个人资料放进项目。只想在本机运行，可在「设置 → 隐私与数据」开启「仅本地模式」。

## 看结果，再决定是否采纳

点 **完整报告**，按操作步骤查看游戏画面。下图选中了「进入第一关」：左边显示点击后出现的关卡，右边列出改动文件和复测结果。原来发现的 1 个问题已经解决。

![本地实机报告：「主菜单」和「进入第一关」两步都已回放，第一关显示「穿过浅滩」，本次检查全部通过](docs/screenshots/replay-report.png)

**想知道动了哪一行？** 展开「本次编辑 1 个文件」，再点文件名。这次只改了 `menu.css` 里的一行：

![menu.css 的实际差异：--start-size 从 14px 改为 32px](docs/screenshots/file-diff.png)

- **先自己玩：** 点「仅试玩」打开通过检查的副本。想单独保存，点「导出工程副本」。
- **继续调整：** 点「实机对照 → 框选反馈」，圈出想改的地方，点「附到下一条」，再补充要求。
- **写回原工程：** 核对路径和文件清单后，Web 选「采纳并试玩」，Unity 选「采纳到原工程」。之后可在同一任务里「撤销采纳」。

<details>
<summary><strong>查看框选反馈示例</strong> · 只想调整按钮，不动背景</summary>

![实机对照中框选「开始航行」按钮，可将对应画面和坐标附到下一条消息](docs/screenshots/feedback.png)

例如：「保留按钮的位置和大小，按下时让它轻轻下沉，再弹回原位。不要改背景。」发送时会附上整帧画面和选区坐标。

</details>

## 继续阅读

| 想做什么 | 从这里开始 |
| --- | --- |
| 让助手自己找路线、比较不同版本 | [自主试玩与版本对比](docs/guide.md#自主试玩与版本对比) · [实验与证据](docs/guide.md#实验与证据) |
| 配置账号、管理本地数据 | [设置中心](docs/guide.md#设置中心) · [模型与生图](docs/guide.md#chatgpt-订阅与生图) · [存储与写回](docs/guide.md#存储与写回) |
| 给项目加入设计规范 | [游戏 UI](skills/mini-game-design/SKILL.md) · [战斗反馈](skills/combat-feedback/SKILL.md) · [精细特效](skills/fine-vfx-production/SKILL.md) · [扩展技能](docs/guide.md#扩展技能) |
| 从源码运行或参与开发 | [构建与 CLI](docs/guide.md#源码与命令行) · [工程结构与回归](docs/guide.md#工程结构与回归) · [设计书](GameEvolve-PLAN.md) |
