import { policies } from '../storage/policy.js'
import { z } from 'zod'
import { skillOptionsSchema } from '../skill-options.js'
import { thinkingSchema, imageModeSchema, visualReviewSchema } from '../model-controls.js'
import type { Task } from '../engine.js'

// Shared by the renderer, disk migration and IPC. Paths granted by native
// dialogs and all authentication material deliberately live outside this object.
export const preferencesSchema = z.strictObject({
  ...policies.shape,
  theme: z.enum(['light', 'dark', 'system']).default('light'),
  accent: z.enum(['orange', 'blue', 'green', 'purple', 'rose']).default('orange'),
  density: z.enum(['regular', 'compact']).default('regular'),
  quietMotion: z.boolean().default(false),
  startup: z.enum(['new', 'project', 'history', 'resume']).default('new'),
  sidebar: z.boolean().default(true),
  suggestions: z.boolean().default(true),
  submitKey: z.enum(['enter', 'ctrl']).default('enter'),
  notifications: z.enum(['off', 'all', 'attention']).default('off'),
  selectedModel: z.string().max(320).default(''),
  thinking: thinkingSchema.default('auto'),
  mode: z.enum(['pi', 'local', 'init']).default('pi'),
  rounds: z.int().min(0).max(20).default(5),
  patience: z.int().min(1).max(10).default(2),
  budgetMinutes: z.int().min(1).max(1440).nullable().default(null),
  timeout: z.int().min(1).max(3600).default(180),
  uiSkill: z.boolean().default(true),
  feedbackSkill: z.boolean().default(true),
  vfxSkill: z.boolean().default(true),
  skillOptions: skillOptionsSchema.default({}),
  extraSkills: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i))
    .max(64)
    .default([]),
  imageMode: imageModeSchema.default('auto'),
  visualReview: visualReviewSchema.default('preview'),
  confirmImage: z.boolean().default(false),
  imageService: z.string().max(320).default(''),
  artGuide: z.string().max(2000).default(''),
  browser: z.enum(['chrome', 'msedge', 'chromium']).default('chrome'),
  entry: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((value) => {
      try {
        const path = decodeURIComponent(value.split(/[?#]/)[0])
        return !!path && !path.startsWith('/') && !/[:\\\0]/.test(path) && !path.split('/').includes('..')
      } catch {
        return false
      }
    }, '入口必须是项目内的相对路径，例如 index.html')
    .default('index.html'),
  width: z.int().min(240).max(4096).default(1280),
  height: z.int().min(200).max(4096).default(720),
  smallScreen: z.boolean().default(true),
  reducedMotion: z.boolean().default(false),
  muted: z.boolean().default(true),
  maxP95Ms: z.number().positive().max(10000).nullable().default(null),
  video: z.boolean().default(true),
  learnFromRuns: z.boolean().default(true),
  localOnly: z.boolean().default(false),
  confirmPi: z.boolean().default(false),
})
export type Preferences = z.infer<typeof preferencesSchema>
export const defaults = preferencesSchema.parse({})

export function validatePrefs(input: unknown): Preferences {
  const result = preferencesSchema.safeParse(input)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw Error('偏好设置格式无效：' + (issue.path.join('.') || '未知字段') + ' · ' + issue.message)
  }
  return result.data
}

export function newTask(p: Preferences, site = ''): Task {
  const { mode, rounds, browser, width, height, entry, timeout, video, budgetMinutes } = p
  return {
    site,
    mode: p.localOnly && mode === 'pi' ? 'local' : mode,
    rounds,
    browser,
    width,
    height,
    entry,
    timeout,
    video,
    budgetMinutes: budgetMinutes ?? undefined,
  }
}

// Preserve deliberate task overrides and loaded project settings when the user
// changes defaults mid-draft. A fresh run always reads the latest defaults.
export function refreshDraft(
  task: Task,
  before: Preferences,
  after: Preferences,
  continuation: boolean,
): Task {
  const old = newTask(before)
  const next = newTask(after)
  const updated = { ...task }
  if (!continuation) {
    for (const key of Object.keys(old) as (keyof Task)[]) {
      if (key === 'site' || (task.config && ['mode', 'rounds', 'width', 'height', 'entry'].includes(key)))
        continue
      if (task[key] === old[key]) Object.assign(updated, { [key]: next[key] })
    }
  }
  if (after.localOnly && updated.mode === 'pi') updated.mode = 'local'
  return updated
}

export function withDefaults(task: Task, p: Preferences): Task {
  const opts = { ...task }
  if (opts.mode === 'pi') {
    if (p.localOnly) throw Error('已启用仅本地模式，请先在「隐私与数据」中关闭。')
    opts.uiSkill = p.uiSkill
    opts.feedbackSkill = p.feedbackSkill
    opts.vfxSkill = p.vfxSkill
    opts.extraSkills = [...p.extraSkills]
    opts.skillOptions ??= p.skillOptions
    opts.thinking ??= p.thinking
    opts.visualReview =
      p.writeMode === 'direct' || opts.rounds === 0 ? 'blind' : (opts.visualReview ?? p.visualReview)
    opts.imageMode ??= opts.imageModel ? 'always' : p.imageMode
    if (opts.imageMode !== 'off' && !opts.imageModel && !opts.imageProvider && p.imageService) {
      const separator = p.imageService.indexOf(':')
      if (separator < 1) throw Error('请重新选择图像模型。')
      opts.imageProvider = p.imageService.slice(0, separator)
      opts.imageModel = p.imageService.slice(separator + 1)
    }
    if (!opts.config) opts.artGuide = p.artGuide.trim() || undefined
  }
  if (!opts.config) {
    opts.patience = p.patience
    opts.maxP95Ms = p.maxP95Ms ?? undefined
    opts.muted = p.muted
    opts.reducedMotion = p.reducedMotion
    if (opts.mode === 'pi') opts.smallScreen = p.smallScreen
  }
  return opts
}
