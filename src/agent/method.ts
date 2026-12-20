import { z } from 'zod'
import type { SkillProfile, VisualScope } from '../skill-options.js'

// Independent choices: e.g. a new paint style needn't move a single control.
// Only the execution host can grant paths, unlock a direction, or authorize image service use.
export const methodSchema = z.strictObject({
  layout: z.enum(['preserve', 'local', 'recompose']).optional(),
  art: z.enum(['preserve', 'refine', 'redirect']).optional(),
  assets: z.enum(['reuse', 'illustration', 'backdrop']).optional(),
  interaction: z.enum(['preserve', 'change']).optional(),
  rules: z.enum(['preserve', 'change']).optional(),
  edit: z.enum(['fragments', 'file']).optional(),
})
export type Method = z.infer<typeof methodSchema>

export function resolveMethod(
  choice: Method = {},
  pinned: SkillProfile | undefined,
  visual: boolean,
  locked: boolean,
  localOnly = false,
) {
  const scope = visual ? (pinned?.visualScope ?? (localOnly ? undefined : pinned?.visualDefault)) : undefined
  if (locked && choice.art === 'redirect') throw Error('方向已锁定，不能重新定稿。')
  const layouts = { small: 'preserve', balanced: 'local', large: 'recompose' } as const
  const layout = scope ? layouts[scope] : (choice.layout ?? 'preserve')
  const edit = scope === 'small' ? 'fragments' : (choice.edit ?? (scope ? 'file' : 'fragments'))
  const method: Required<Method> = {
    layout,
    edit,
    art: choice.art ?? 'preserve',
    assets: choice.assets ?? 'reuse',
    interaction: choice.interaction ?? 'preserve',
    rules: choice.rules ?? 'preserve',
  }
  if (!visual && (layout !== 'preserve' || method.art !== 'preserve' || method.assets !== 'reuse'))
    throw Error('视觉变化需要开启画面对照；纯逻辑改动可以独立选择代码编辑方式。')
  const visualScope: VisualScope | undefined = !visual
    ? undefined
    : layout === 'recompose'
      ? 'large'
      : layout === 'local' || method.art !== 'preserve' || method.assets !== 'reuse'
        ? 'balanced'
        : 'small'
  return { method, visualScope }
}
