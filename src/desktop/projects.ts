import type { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { stateAndTextChecks } from '../core/criteria.js'
import { privateText } from '../adapters/project.js'
import { checkoutDigest, loadIndex } from '../storage/versions.js'
import { reviseProject } from '../studio/revision.js'
import { revisionRecord } from '../studio/changes.js'
import { confirm } from './settings-ipc.js'
import type { Expose } from './shared.js'
import type { Workshop } from './workshop.js'
import { current } from '../routes.js'

export function registerProjects(
  win: BrowserWindow,
  work: Workshop,
  expose: Expose,
  trust: (site: string, project?: string) => Promise<boolean>,
) {
  expose('brief', async (id) => {
    const { project } = await work.source(id)
    return {
      name: project.name,
      goal: project.goal,
      style: project.style.name,
      production: project.production,
      routes: project.scenarios.map((s) => ({
        name: s.id,
        steps: s.steps.length,
        frames: s.steps.map((frame) => frame.id),
        hasState: !!s.state,
        checks: stateAndTextChecks(project, s),
      })),
    }
  })
  expose('planChange', async (id, change) => {
    const { project } = await work.source(id)
    const { record } = reviseProject(id, project, change)
    if (privateText.test(JSON.stringify(record.input))) throw Error('新要求或原因中疑似包含凭据。')
    return record
  })
  expose('applyChange', async (id, submitted) => {
    const { store } = work
    const accepted = await store.study(async () => {
      const input = revisionRecord.parse(submitted)
      const { job, project } = await work.source(id)
      const route = () => current(store.data.books![job.threadId ?? id])
      const branch = route().id
      if (route().tip !== id) throw Error('请从当前分支末尾建变更分支；较早的版本请先开分支。')
      const { record } = reviseProject(id, project, input.input)
      if (!isDeepStrictEqual(record, input) || privateText.test(JSON.stringify(input.input)))
        throw Error('内容已有变化，请重新核对。')
      if (project.questions.length) throw Error('此项目需要模型评审画面，不能用本地复测代替。')
      const digest = checkoutDigest(await loadIndex(job.output, 'play'))
      if (
        !(await confirm(
          win,
          '确认需求变更并新建独立分支？',
          [
            record.label + '：' + record.before,
            '改为：' + record.input.after,
            '原因：' + record.input.reason,
            record.recheck.length ? '以下阶段需重新验收：' + record.recheck.join('、') : '原有检查不变。',
            '仅在副本上复测已有功能。这不会实现新要求，也不会把它标为已完成。原分支保留。',
          ].join('\n'),
          '确认并开分支',
        ))
      )
        return
      if (!(await trust(join(job.output, 'play'), job.originalSite))) return
      if (route().id !== branch || route().tip !== id) throw Error('当前分支已改变，请重新核对。')
      return { job, record, digest }
    })
    return accepted
      ? store.extend(accepted.job, { digest: accepted.digest, revision: accepted.record })
      : null
  })
}
