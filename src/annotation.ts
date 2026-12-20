// The renderer only identifies a replay. The desktop resolves the trusted
// archive and PNG in the current conversation, never an arbitrary path.
export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}
export function region(job: string, round: number, scene: number, step: number, box: Rect) {
  return (
    '[实机#' +
    job.slice(0, 8) +
    ' 第' +
    round +
    '轮 场景' +
    (scene + 1) +
    ' 步骤' +
    (step + 1) +
    ' 区域' +
    [box.left, box.top, box.right, box.bottom].join(',') +
    '%]'
  )
}
export function annotation(text: string) {
  const matches = [
    ...text.matchAll(
      /\[实机#([a-f0-9]{8}) 第(\d{1,2})轮 场景(\d{1,2}) 步骤(\d{1,3}) 区域(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})%\]/g,
    ),
  ]
  if (!matches.length) return
  if (matches.length > 1) throw Error('每次可附一张实机标注，请保留一个区域。')
  const [label, key, ...fields] = matches[0]
  const [round, scene, step, l, t, r, b] = fields.map(Number)
  if (!scene || !step || l >= r || t >= b || r > 100 || b > 100)
    throw Error('实机标注超出画面范围，请重新框选。')
  return {
    key,
    round,
    scene: scene - 1,
    step: step - 1,
    description:
      label + ' 为历史截图，区域为左、上、右、下相对整帧的百分比，左上角是原点；不是当前版本的验收证据。',
  }
}
