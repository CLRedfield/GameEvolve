import { z } from 'zod'

// These three switches predate the generic extension allowlist. One mapping
// keeps discovery, mentions, the composer and portable preferences consistent.
export const builtinSwitches: ReadonlyMap<string, 'uiSkill' | 'feedbackSkill' | 'vfxSkill'> = new Map([
  ['mini-game-design', 'uiSkill'],
  ['combat-feedback', 'feedbackSkill'],
  ['fine-vfx-production', 'vfxSkill'],
])

// This contract is shared by the renderer, preferences and Pi. Persist identifiers only;
// neither IPC nor a saved task can supply instructions or executable policy.
export const skillIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i)
  .refine((value) => !Object.hasOwn(Object.prototype, value) && value !== 'prototype')
const selection = z.record(skillIdSchema, skillIdSchema).refine((values) => Object.keys(values).length <= 16)
export const skillOptionsSchema = z
  .record(skillIdSchema, selection)
  .refine((skills) => Object.keys(skills).length <= 128)
export type SkillOptions = z.infer<typeof skillOptionsSchema>

export function portableOptions(options: SkillOptions, local: SkillOptions = {}): SkillOptions {
  return Object.fromEntries([
    ...Object.entries(options).filter(([name]) => builtinSwitches.has(name)),
    ...Object.entries(local).filter(([name]) => !builtinSwitches.has(name)),
  ])
}

const scopes = ['small', 'balanced', 'large'] as const
const utf8 = new TextEncoder()
export type VisualScope = (typeof scopes)[number]
const label = z.string().trim().min(1).max(48)
const description = z.string().trim().min(1).max(240)
const choice = z.strictObject({
  value: skillIdSchema,
  label,
  description,
  instruction: z.string().trim().min(1).max(1200),
  // Legacy manifests remain readable; these phrases are never used for routing.
  autoSelect: z.array(z.string().trim().min(2).max(80)).max(32).optional(),
  policy: z.strictObject({ visualScope: z.enum(scopes) }).optional(),
})
const parameter = z
  .strictObject({
    key: skillIdSchema,
    label,
    description,
    default: skillIdSchema,
    choices: z.array(choice).min(2).max(16),
  })
  .refine(({ choices, default: fallback }) => {
    const values = new Set(choices.map((item) => item.value))
    return values.size === choices.length && values.has(fallback)
  })
export const skillManifestSchema = z.strictObject({
  version: z.literal(1),
  parameters: z
    .array(parameter)
    .min(1)
    .max(16)
    .refine((items) => new Set(items.map((item) => item.key)).size === items.length),
})
export type SkillManifest = z.infer<typeof skillManifestSchema>
export type SkillParameter = Omit<z.infer<typeof parameter>, 'choices'> & {
  choices: (Pick<z.infer<typeof choice>, 'value' | 'label' | 'description'> & { offersEntry?: boolean })[]
}

/** The UI can discover controls, never the private guidance or engine policies. */
export function publicParameters(manifest: SkillManifest): SkillParameter[] {
  return manifest.parameters.map(({ choices, ...fields }) => ({
    ...fields,
    choices: choices.map(({ value, label, description, policy }) => ({
      value,
      label,
      description,
      ...(policy?.visualScope === 'large' ? { offersEntry: true } : {}),
    })),
  }))
}

export interface SkillProfile {
  values: SkillOptions
  instructions: string[]
  visualScope?: VisualScope
  /** Only applied to a visual experiment, never to source access or non-visual work. */
  visualDefault?: 'large'
}

export function selectedParameter(skill: string, parameter: SkillParameter, options: SkillOptions) {
  const value = options[skill]?.[parameter.key]
  if (skill === 'mini-game-design' && parameter.key === 'scope') {
    if (value === 'auto') return ''
    return parameter.choices.some((c) => c.value === value) ? value : parameter.default
  }
  return value
}

/** Resolve only matched, authorized manifests. Never interpolate raw options or requests. */
export function resolveProfile(
  skills: Iterable<{ name: string; manifest?: SkillManifest; source?: string }>,
  options: SkillOptions = {},
): SkillProfile {
  const profile: SkillProfile = { values: {}, instructions: [] }
  let budget = 24 * 1024
  for (const { name, manifest } of skills) {
    if (!manifest) continue
    const values: Record<string, string> = {}
    const instructions: string[] = []
    let visualScope = profile.visualScope
    for (const param of manifest.parameters) {
      const explicit = options[name]?.[param.key]
      // Automatic layout is a decision about the current experiment, not a default permission.
      const item =
        param.choices.find((c) => c.value === explicit) ??
        param.choices.find((c) => c.value === param.default)!
      if (item.policy && explicit !== item.value) continue
      values[param.key] = item.value
      instructions.push(
        name + ' · ' + param.label + '：' + item.label + '（' + item.value + '）。' + item.instruction,
      )
      // Competing skills can narrow, never silently enlarge, an existing scope.
      const scope = item.policy?.visualScope
      if (scope && (!visualScope || scopes.indexOf(scope) < scopes.indexOf(visualScope))) visualScope = scope
    }
    // Reserve complete skills atomically, including their engine policy. Never
    // keep an edit scope when its corresponding guidance did not fit.
    if (!instructions.length) continue
    const bytes = utf8.encode(JSON.stringify(instructions)).byteLength
    if (bytes > budget) continue
    budget -= bytes
    if (visualScope) profile.visualScope = visualScope
    profile.instructions.push(...instructions)
    profile.values[name] = values
  }
  return profile
}
