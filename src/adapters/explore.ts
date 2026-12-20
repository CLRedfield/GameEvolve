import { ScenarioSchema, type Discovery, type View } from '../browser/contracts.js'

type Control = Discovery['controls'][number]
type Route = NonNullable<Discovery['route']>['steps']

// An automatically chosen action is more constrained than an authored scenario.
const local =
  /^(?:[1-4]\s*v[s]?\s*[1-4]|玩家\s*(?:vs\.?|对战)\s*(?:电脑|AI)|人机|单人|本地|训练|教学|教程|练习|试玩|开始游戏|进入游戏|快速开始|选择关卡|新手引导|开始对战|开始战斗|pve\b|play\b|start\b|single.player\b|tutorial\b|practice\b|training\b|local\b)/i
const settings = /^(设置|选项|玩法指南|settings|options|how to play)$/i
export const unsafe =
  /登录|登出|账号|连接|联机|联网|在线|网络|房间|邀请|商城|交易|消费|购买|支付|下载|领取|保存|清除|删除|重置|重开|覆盖|注册|分享|绑定|授权|发送|提交|付费|匹配|充值|退出|login|save|reset|submit|delete|online|connect|purchase|logout|sign.?in|sign.?up|send|upload|store|trade|(?:join|create).?room|redeem|invite|multiplayer|telemetry|buy|network|payment|download|share|account|quit|https?:/i
function uniqueSelectors(items: Control[]) {
  const counts = new Map<string, number>()
  for (const { selector } of items) counts.set(selector, (counts.get(selector) ?? 0) + 1)
  return (c: Control) => c.ready !== false && c.selector.length <= 120 && counts.get(c.selector) === 1
}
export function entrance(controls: Control[], steps: Route) {
  const usable = uniqueSelectors(controls)
  const allowed = controls.filter(
    (c) =>
      usable(c) &&
      c.label.length <= 120 &&
      !unsafe.test(c.label + ' ' + c.selector) &&
      !steps.some((s) => s.selector === c.selector),
  )
  return (
    allowed.find((c) => local.test(c.label.trim())) ??
    (!steps.length ? allowed.find((c) => settings.test(c.label.trim())) : undefined)
  )
}
export function transition(before: Control[], after: Control[]) {
  const old = new Set(before.map((item) => item.selector))
  const usable = uniqueSelectors(after)
  return after.find((c) => usable(c) && !old.has(c.selector))?.selector
}

export function routeScene(view: View, id: string, steps: Route) {
  return ScenarioSchema.parse({
    ...view,
    id,
    steps: steps.map(({ label, selector, target }, i) => ({
      id: (i + 1 + ' · ' + label).slice(0, 120),
      click: selector,
      guarded: true,
      wait_for: target,
      delay_ms: 450,
      probes: target ? { ['试玩入口 ' + (i + 1)]: target } : {},
    })),
  })
}
