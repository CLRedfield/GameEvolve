# 来源、版本与事实边界

整理日期：2026-10-31。

## 内容来源

1. 用户提供的打击感视频截图：可直接识别圆环/粒子、卡帧、受击抖动、屏幕震动、蓄力/受击/击退、运镜六类条目。没有完整视频，不能宣称作者未讲某个主题或转述其完整观点。
2. 本次讨论补充：音画同步、非匀速动作、材质与实际结果、逻辑/表现分离、群战优先级与预算、阻挡/控制/死亡、调参和验收。
3. 用户当前会话提供的 `深渊_打击感实验场.html` 和源码压缩包：检查了界面、默认配置、JSON 导出和说明文件，将实验方法提炼为可复用流程，没有把示意原型当成正式《深渊》工程。

本包的数值范围、优先级和工程建议属于制作起点，并非声称引用了学术实验或通用行业标准。

## 旧 demo 中核实的参考内容

- 原型导出标记：`abyss-feedback-profile-v1`。
- 七个视觉开关：`anticipation`、`particles`、`flash`、`hitstop`、`recoil`、`numbers`、`shake`。
- 默认 `hitstopMs = 45`、`intensity = 100`、`shake = false`、预算开启；低动态初始值读取环境偏好。
- 推荐粒子/声部上限 260/10，放宽后仍有 1800/24 硬上限。
- 导出同时包含 simulation、feedback、scenario、archetypes、budget，不能把整个文件直接塞进正式项目配置。
- 同步对照共用一个模拟；README 说明音效也是一套共享事件声音。

这些说明不能推导正式项目必定是 Canvas、固定 Tick、三路防线或四职业。不要继承旧回复中未经仓库核实的项目架构断言。

## Codex 技能格式核对

以下官方页面在整理时访问。格式/发现目录会随产品变化，安装异常时以当前官方文档为准。

- Build skills：`https://developers.openai.com/codex/skills/`，访问时转到 `https://learn.chatgpt.com/docs/build-skills`。核对了 `SKILL.md` 的 name/description、可选 references/scripts/assets、`agents/openai.yaml`、项目 `.agents/skills/`、用户 `$HOME/.agents/skills/` 和 `$skill-name` 显式调用。
- Build skills, Plugins：`https://developers.openai.com/plugins/build/skills`。核对主文件精简、支持资源按需加载、脚本仅用于需要确定性处理的工作。

本技能不依赖 MCP、在线服务、API Key 或外部插件。参数校验脚本仅依赖 Python 标准库；Python 不是阅读和使用技能指令的必要条件。

## 证据优先顺序

当前用户要求与项目规范 → 当前仓库和实测 → 本次讨论已确认的范围 → 旧原型参考 → 本包建议起点。

引擎/浏览器具体 API、插件存在性和产品性能需要在目标项目重新核实。本包未在用户实际 Codex 安装中加载，也未替用户的正式 Unity/网页工程执行效果接入或验收。
