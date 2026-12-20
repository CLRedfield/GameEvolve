# 参考 JSON 格式与旧 demo 对照

## 定位

`assets/feedback-profile.example.json` 使用本技能自行定义的 `combat-feedback-profile-v1`，是引擎无关的调参起点，不是 Codex 官方配置，不是 Unity 可直接导入的资产，也不是旧网页导出文件的同义格式。

字段全部显式填写。接入时先沿用项目配置系统，把值映射成项目现有数据；不要为了使用 JSON 推倒已有 ScriptableObject、表格或资源规范。

## 字段约定

| 部分 | 含义 |
| --- | --- |
| `schema` | 本包格式版本，必须为 `combat-feedback-profile-v1` |
| `genre` | `tower-defense` / `action` / `rts` / `other`，仅作表现约束，不修改游戏类型 |
| `timing.hitstopScope` | 本包固定为 `visual-only` |
| `timing.hitstopTimeDomain` | `unscaled-presentation`，普通运行以显示时间计量，真正暂停时仍停止；详见架构文档 |
| `maxContinuousHoldMs` | 同一显示对象连续保持的上限，单位 ms |
| `sameTargetHoldCooldownMs` | 同一目标重新触发局部保持的最小间隔，单位 ms |
| `invariants.feedbackChangesSimulation` | 必须为 false，提醒适配层不得修改逻辑 |
| `separatePresentationRandom` | 必须为 true，表现不能消耗战斗 RNG |
| `preserveCriticalSignals` | 必须为 true，危险/状态信号有独立保底路径 |
| `accessibility.cameraShakeEnabled` | 玩家级开关，默认 false；为 false 时所有模板镜头幅度归零 |
| `respectSystemReducedMotion` | 初始设置参考系统偏好，用户显式设置可覆盖 |
| `allowFullScreenFlash` | 本包固定为 false，不提供全屏频闪通道 |
| `reducedFlashMultiplier` | 用户选择降闪光时的乘数，0–1，不是认证阈值 |
| `reducedMotionMultipliers` | 低动态时各通道乘数；cameraShake 必须为 0，其他 0–1；不乘到伤害/状态/移动 |
| `budget.enabled` | 控制推荐预算；关闭后仍不得突破硬上限 |
| `maxParticles` / `hardMaxParticles` | 活跃粒子的推荐/硬上限，不是每击粒子数 |
| `maxAudioVoices` / `hardMaxAudioVoices` | 同时占用的声部上限，不是每秒可播放数量 |
| `reservedCriticalAudioVoices` | 从推荐总声部中预留的数量，不额外加到总上限上 |
| `sameTargetFeedbackIntervalMs` | 普通同目标装饰合并窗口；关键结果可升级，不丢逻辑 |
| `maxFloatingNumbers` | 同时显示的装饰数字上限，必要状态条/危险标记不受它控制 |
| `maxCameraAmplitudeViewportRatio` | 所有镜头冲量合成后的幅度上限，按视口短边比例 |
| `cameraCooldownMs` | 新镜头冲量的最小间隔，单位 ms |

## 每条 profile

| 字段 | 含义与约束 |
| --- | --- |
| `id` | 唯一小写短横线名称 |
| `result` | 配方检索标签，不代表真实结果只能有一种 |
| `priority` | routine / important / critical |
| `hitstopMs` | 单次视觉停顿；不得大于连续保持上限 |
| `flashMs` | 局部高亮时长；仍需同目标限频和降闪光覆盖 |
| `recoilTargetHeight` | 偏移占目标显示高度的比例，如 0.03 表示 3% |
| `recoilReturnMs` | 视觉偏移回位时长；不为 0 的偏移需要正恢复时长 |
| `particleCount` | 每次获准播放该配方时申请的粒子数；最终受预算限制 |
| `impactLifetimeMs` | 该配方主要装饰的寿命；有粒子时需要正寿命 |
| `cameraAmplitudeViewportRatio` | 单次镜头请求幅度；塔防 routine 必须为 0 |
| `cameraDurationMs` | 单次震动包络长度；幅度为 0 时应为 0 |
| `audioGroup` | 项目音效组的占位 ID，不是本包附带的音频文件 |
| `damageNumbers` | aggregate / individual / off，独立于真实血量/状态显示 |
| `notes` | 配方用途与注意事项 |

允许的结果标签：`damage`、`resisted`、`blocked`、`immune`、`miss`、`shield-hit`、`shield-break`、`critical`、`control`、`kill`、`danger`、`healing`。

多个配方可共享 `result`。选择还应参考攻击类型、材质与所有结果标记，不能只用 `result` 字符串做唯一查找。复合结果先合成再申请预算，避免一击播放多个完整主爆发。

示例中写下的规则必须由项目适配层真正实现；字段为 true 不等于程序已经满足它。校验脚本检查静态配置，运行时不变量仍须测试。

## 校验方式

Python 3.9+，无需第三方包。在项目工作目录下用实际路径调用：

```bash
python <skill目录>/scripts/validate_profile.py <配置.json>
python <skill目录>/scripts/validate_profile.py <配置.json> --strict
python <skill目录>/scripts/test_validate_profile.py
```

退出码：0 通过；1 参数错误或 strict 模式下有警告；2 文件读取/JSON 解析/用法错误。

脚本会拒绝：未知字段、缺少字段、重复 JSON 键、NaN/Infinity、把布尔值当数字、重复 profile ID、错误单位类型、超出硬上限、塔防普攻震屏、反馈改逻辑等。过长停顿/闪光或明显过大回弹等会产生需要人工调参的警告。

它不写文件，不联网，不安装依赖，不检测真实帧率、音质、用户舒适度或引擎代码。约束范围是本包格式，不能直接验证任意游戏配置。

## 旧《深渊》demo 的映射

旧导出标记为 `abyss-feedback-profile-v1`，不是本包版本。不要直接交给本包校验器，先做显式映射：

| 旧导出字段 | 建议用途 |
| --- | --- |
| `feedback.anticipation` | 动作层开关；不改真实前摇 |
| `feedback.particles` | 拖尾/粒子装饰开关 |
| `feedback.flash` | 局部高亮开关，与降闪光覆盖组合 |
| `feedback.hitstop` / `hitstopMs` | 局部视觉保持的开关与全局起调参考，按攻击类型细分 |
| `feedback.recoil` | 视觉后坐/回弹开关 |
| `feedback.numbers` | 浮动数字开关，不关闭实际状态 |
| `feedback.shake` | 玩家级震屏开关 |
| `feedback.intensity` | 表现强度百分比；不能统一乘到逻辑数值或无限放大镜头 |
| `feedback.budget` | 推荐预算开关，始终保留硬上限 |
| `feedback.reduced` | 低动态偏好，适配各通道覆盖 |
| `feedback.pixel` | 纯渲染风格，不属于本包反馈参数 |
| `budget.particles` / `voices` | 该 demo 的活跃资源上限参考 |
| `simulation` | 仅核查架构，不能强行覆盖项目时间模型 |
| `scenario` | 测试场景和播放速度，不是反馈资产 |
| `archetypes` | 演示角色与数值，不导入正式平衡表 |

本包未提供“通用自动转换器”，因为旧 demo 的全局标量无法无损还原每类攻击的正式表现规格。手工或 Codex 辅助映射时，应保留原文件并说明转换假设。
