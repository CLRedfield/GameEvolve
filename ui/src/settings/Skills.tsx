import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, RefreshCw } from 'lucide-react'
import type { SkillInfo } from '../../../src/desktop/shared.js'
import type { Preferences } from '../../../src/desktop/preferences.js'
import { api, message } from '../common.js'
import { skillFields, ParameterControl } from '../SkillControls.js'
import type { Change, Item } from './controls.js'

const sources = { builtin: '内置', user: 'GameEvolve', codex: 'Codex', pi: 'Pi' }

export function useSkills(p: Preferences, change: Change): Item[] {
  const [list, setList] = useState<SkillInfo[]>([])
  const [loading, wait] = useState(true)
  const [error, fail] = useState('')
  const refresh = useCallback(async () => {
    wait(true)
    try {
      setList(await api.skills())
      fail('')
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  const extras = list.filter((s) => s.source !== 'builtin' || s.companion)
  const { extraSkills } = p
  const names = [...new Set([...extras.map(({ name }) => name), ...extraSkills])]
  const toggle = (name: string) =>
    change({
      extraSkills: extraSkills.includes(name)
        ? extraSkills.filter((n) => n !== name)
        : [...extraSkills, name],
    })
  return [
    ...skillFields(list, p).map((field) => ({
      label: field.parameter.label + ' · ' + field.skill,
      note: field.parameter.description + ' 作为新任务默认值，可在输入框单独调整。',
      stack: true,
      keywords: '技能 参数 默认 ' + field.parameter.choices.map((c) => c.label).join(' '),
      control: (
        <ParameterControl
          field={field}
          value={p.skillOptions}
          onChange={(skillOptions) => change({ skillOptions })}
          expanded
        />
      ),
    })),
    {
      label: '本地扩展 · ' + extraSkills.length + ' 项已授权',
      note: '自动发现 GameEvolve、Codex 和 Pi 的个人技能。只向模型提供已授权的简介，按需读取 SKILL.md 和已引用的文本资料，不执行外部脚本。输入 $技能名 可指定使用。',
      keywords: 'skills 插件 目录 刷新 扫描 安装',
      stack: true,
      control: (
        <div className="skill-tools">
          <div className="row">
            <button className="subtle" onClick={() => api.openSkills()}>
              <FolderOpen />
              打开技能目录
            </button>
            <button className="flat" disabled={loading} onClick={refresh}>
              <RefreshCw className={loading ? 'spin' : ''} />
              重新扫描
            </button>
          </div>
          <small>
            {error ||
              (loading
                ? '扫描中…'
                : '新建「技能名 / SKILL.md」，同目录可添加 gameevolve.json 声明选项。保存后重新扫描。')}
          </small>
        </div>
      ),
    },
    ...names.map((name) => {
      const entry = extras.find((s) => s.name === name)
      const checked = extraSkills.includes(name)
      return {
        label: name,
        keywords: '技能 扩展 Skill ' + entry?.description,
        note: entry
          ? entry.companion
            ? '授权叠加 Codex 同名版本及其参考资料，保留内置适配规则。'
            : sources[entry.source] + ' · ' + entry.description
          : '未发现，无法使用。可关闭以移除授权。',
        control: (
          <button
            role="switch"
            aria-label={name}
            aria-checked={checked}
            disabled={loading || (!checked && extraSkills.length >= 64)}
            onClick={() => toggle(name)}
          >
            <i />
          </button>
        ),
      }
    }),
  ]
}
