import { createContext, useContext, useEffect, useState } from 'react'
import { BookOpen, Plus, Sparkles, Trash2 } from 'lucide-react'
import type { Suggestion } from '../../src/desktop/learning.js'
import type { Lesson, LessonInput, SkillDraft } from '../../src/agent/lessons.js'
import type { Preferences } from '../../src/desktop/preferences.js'
import { builtinSwitches } from '../../src/skill-options.js'
import { api, Dialog, message, leaf, type Job } from './common.js'

type Request = { job?: Job; prompt?: string; note?: boolean; fact?: { title: string; detail: string } }
export const StudioContext = createContext<(request: Request) => void>(() => {})
export function useStudio() {
  const open = useContext(StudioContext)
  return {
    open,
    compose(text: string, job?: Job) {
      if (
        !/^(?:\/skill\b|\$skill-creator\b|(?:请|帮我|请帮我)?(?:创建|新建|写|生成|制作|设计)(?:一个|个|一份)?\s*skill\b)|(?:整理|提炼|沉淀|保存|写|做)(?:为|成)(?:一个|个|一份)?\s*skill\b/iu.test(
          text.trim(),
        )
      )
        return false
      open({ job, prompt: text })
      return true
    },
  }
}

const labels = { project: '仅此项目', personal: '个人通用', skill: '随技能使用' }
const blank: SkillDraft = { name: '', description: '', triggers: [], instructions: '' }
export function Studio({
  request,
  prefs,
  changed,
  close,
}: {
  request: Request
  prefs: Preferences
  changed: (next: Preferences) => void
  close: () => void
}) {
  const { prompt, note } = request
  const job = request.job?.task.site ? request.job : undefined
  const suggestion = request.fact ?? (note ? job?.lesson : undefined)
  const [tab, show] = useState(prompt ? 'skill' : 'notes')
  const [trends, setTrends] = useState<Suggestion[]>([])
  const [items, list] = useState<Lesson[]>([])
  const [names, allow] = useState<string[]>([])
  const [rule, set] = useState<LessonInput>({
    scope: job ? 'project' : 'personal',
    title: suggestion?.title ?? '',
    detail: suggestion?.detail ?? '',
  })
  const [text, describe] = useState(
    [prompt, prompt && job && (job.lesson?.detail || job.notes || job.outcome)]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 5000),
  )
  const [draft, edit] = useState<SkillDraft>()
  const [keywords, type] = useState('')
  const [status, notify] = useState('')
  const [busy, wait] = useState(false)
  const project = job && leaf(job.originalSite ?? job.task.site)
  useEffect(() => {
    void api
      .patterns()
      .then(setTrends)
      .catch((e) => notify(message(e)))
    void api
      .lessons(job?.id)
      .then(list)
      .catch((e) => notify(message(e)))
    void api
      .skills()
      .then((entries) =>
        allow(
          entries
            .filter((s) => {
              const option = builtinSwitches.get(s.name)
              return option ? prefs[option] : prefs.extraSkills.includes(s.name)
            })
            .map((s) => s.name),
        ),
      )
      .catch((e) => notify(message(e)))
  }, [job?.id, prefs])
  async function run(fn: () => Promise<void>) {
    if (busy) return
    wait(true)
    notify('')
    try {
      await fn()
    } catch (e) {
      notify(message(e))
    } finally {
      wait(false)
    }
  }
  function preview(value: SkillDraft) {
    edit(value)
    type(value.triggers.join('、'))
  }
  const change = (to: string) => {
    notify('')
    show(to)
  }
  return (
    <Dialog
      title="经验与技能"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="form studio">
        <div className="row" role="group" aria-label="工作区">
          <button
            disabled={busy}
            className="flat"
            aria-pressed={tab === 'notes'}
            onClick={() => change('notes')}
          >
            <BookOpen />
            经验库
          </button>
          <button
            disabled={busy}
            className="flat"
            aria-pressed={tab === 'skill'}
            onClick={() => change('skill')}
          >
            <Plus />
            新建技能
          </button>
          <button
            disabled={busy}
            className="flat"
            aria-pressed={tab === 'patterns'}
            onClick={() => change('patterns')}
          >
            实测经验
          </button>
        </div>
        {tab === 'patterns' ? (
          <>
            <small>
              {prefs.learnFromRuns ? '自动积累已开启' : '已暂停积累与引用'} · 可在「隐私与数据」切换。最近 384
              条按引擎、问题和改动类别统计。本机用匿名标记区分项目，不保存源码和游戏状态。至少 2 个项目、3
              次独立任务复现，且无退步、解决占比不低于 75% 时生成技能草稿。
            </small>
            {!trends.length && <p>还没有可用记录。完成有改动和实机复测的迭代后，相关结果会出现在这里。</p>}
            {trends.map((p) => (
              <div className="rule" key={p.engine + ':' + p.title}>
                <div className="row wrap">
                  <small>{p.engine === 'web' ? 'Web' : 'Unity'}</small>
                  <strong>{p.title}</strong>
                  <div className="grow" />
                  {p.draft &&
                    (names.includes(p.draft.name) ? (
                      <small>技能已启用</small>
                    ) : (
                      <button
                        className="subtle"
                        disabled={busy}
                        onClick={() => {
                          preview(p.draft!)
                          change('skill')
                        }}
                      >
                        <Sparkles />
                        查看技能草稿
                      </button>
                    ))}
                  <button
                    className="flat"
                    disabled={busy}
                    onClick={() => {
                      set({ scope: 'personal', title: p.title, detail: p.detail })
                      change('notes')
                    }}
                  >
                    起草经验
                  </button>
                </div>
                <small>
                  已解决 {p.verified} · 未解决 {p.missed} · 退步 {p.regressed}
                  {p.projects > 0 ? ' · 已在 ' + p.projects + ' 个项目的 ' + p.runs + ' 次任务中解决' : ''}
                </small>
                <p>{p.detail}</p>
              </div>
            ))}
            {!!trends.length && (
              <div className="row">
                <button
                  className="subtle"
                  disabled={busy}
                  onClick={() => run(async () => setTrends(await api.patterns(true)))}
                >
                  清空统计
                </button>
              </div>
            )}
          </>
        ) : tab === 'notes' ? (
          <>
            <small>
              {suggestion
                ? '这是待确认的建议，保存后才会作为经验复用。'
                : '保存的经验会按范围和任务相关性提供给模型。'}
              {project ? ' 当前项目：' + project : ' 项目经验请从会话中查看。'}
            </small>
            <label className="stack">
              经验标题
              <input
                type="text"
                placeholder="例如：桌面菜单可读性"
                maxLength={80}
                value={rule.title}
                onChange={(e) => set({ ...rule, title: e.target.value })}
              />
            </label>
            <label className="stack">
              适用条件与做法
              <textarea
                rows={4}
                maxLength={1200}
                value={rule.detail}
                placeholder="遇到什么问题、如何处理、怎样验证？"
                onChange={(e) => set({ ...rule, detail: e.target.value })}
              />
            </label>
            <div className="row">
              <select
                aria-label="使用范围"
                value={rule.scope}
                onChange={(e) =>
                  set({
                    ...rule,
                    scope: e.target.value as LessonInput['scope'],
                    skill: e.target.value === 'skill' ? names[0] : undefined,
                  })
                }
              >
                {job && <option value="project">{labels.project}</option>}
                <option value="personal">{labels.personal}</option>
                <option value="skill" disabled={!names.length}>
                  {labels.skill}
                </option>
              </select>
              {rule.scope === 'skill' && (
                <select
                  aria-label="关联技能"
                  value={rule.skill}
                  onChange={(e) => set({ ...rule, skill: e.target.value })}
                >
                  {names.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              )}
              <div className="grow" />
              <button
                className="primary"
                disabled={busy || !rule.title.trim() || !rule.detail.trim()}
                onClick={() =>
                  run(async () => {
                    list(await api.lessons(job?.id, rule))
                    set({ ...rule, title: '', detail: '' })
                    notify('已保存，下次任务生效。')
                  })
                }
              >
                保存经验
              </button>
            </div>
            {items
              .slice()
              .reverse()
              .map((item) => (
                <div className="rule" key={item.id}>
                  <div className="row">
                    <strong>{item.title}</strong>
                    <small>{item.skill || labels[item.scope]}</small>
                    <div className="grow" />
                    <button
                      className="flat"
                      disabled={busy}
                      onClick={() => {
                        describe(item.title + '\n' + item.detail)
                        edit(undefined)
                        change('skill')
                      }}
                    >
                      整理成技能
                    </button>
                    <button
                      className="icon"
                      aria-label={'删除 ' + item.title}
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          if (window.confirm('删除经验「' + item.title + '」？'))
                            list(await api.lessons(job?.id, item.id))
                        })
                      }
                    >
                      <Trash2 />
                    </button>
                  </div>
                  <p>{item.detail}</p>
                </div>
              ))}
          </>
        ) : (
          <>
            {!draft ? (
              <>
                <label className="stack">
                  希望它在哪些时候、按什么方法改进游戏？
                  <textarea
                    rows={6}
                    value={text}
                    maxLength={5000}
                    onChange={(e) => describe(e.target.value)}
                    placeholder="例如：每次修改关卡节奏时，先测前 30 秒的操作密度，再调整教学提示…"
                  />
                </label>
                <small>
                  {prefs.localOnly
                    ? '本地模式可手写技能。'
                    : '只发送上方文字。使用自定义 API 前会先询问，生成后可再编辑。'}
                </small>
                <div className="row">
                  <button
                    className="flat"
                    disabled={busy}
                    onClick={() => preview({ ...blank, instructions: text })}
                  >
                    手写技能
                  </button>
                  <div className="grow" />
                  {!prefs.localOnly && (
                    <button
                      className="primary"
                      disabled={!text.trim() || busy}
                      onClick={() => run(async () => preview(await api.draftSkill(text)))}
                    >
                      <Sparkles />
                      {busy ? '正在起草…' : '生成草稿'}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <label className="stack">
                  技能名
                  <input
                    type="text"
                    value={draft.name}
                    placeholder="game-pacing"
                    maxLength={64}
                    onChange={(e) => edit({ ...draft, name: e.target.value })}
                  />
                </label>
                <label className="stack">
                  说明
                  <textarea
                    rows={2}
                    value={draft.description}
                    maxLength={300}
                    onChange={(e) => edit({ ...draft, description: e.target.value })}
                  />
                </label>
                <label className="stack">
                  适用场景示例
                  <input
                    type="text"
                    placeholder="关卡节奏、教学提示"
                    value={keywords}
                    onChange={(e) => type(e.target.value)}
                  />
                </label>
                <label className="stack">
                  SKILL.md 正文
                  <textarea
                    rows={9}
                    value={draft.instructions}
                    maxLength={8000}
                    onChange={(e) => edit({ ...draft, instructions: e.target.value })}
                  />
                </label>
                <small>
                  保存在 D:\GameEvolve\Skills\，不会覆盖同名技能。启用后，相关任务可向模型发送该技能内容。
                </small>
                <div className="row">
                  <button className="flat" disabled={busy} onClick={() => edit(undefined)}>
                    返回
                  </button>
                  <div className="grow" />
                  <button
                    className="primary"
                    disabled={
                      busy || !draft.name.trim() || !draft.instructions.trim() || !draft.description.trim()
                    }
                    onClick={() =>
                      run(async () => {
                        const next = await api.installSkill({
                          ...draft,
                          triggers: keywords
                            .split(/[、，,\n]/)
                            .map((x) => x.trim())
                            .filter(Boolean),
                        })
                        changed(next)
                        notify('已启用 $' + draft.name + '，下次任务可以直接引用。')
                        edit(undefined)
                        describe('')
                      })
                    }
                  >
                    保存并启用
                  </button>
                </div>
              </>
            )}
          </>
        )}
        {status && <p role="status">{status}</p>}
      </div>
    </Dialog>
  )
}
