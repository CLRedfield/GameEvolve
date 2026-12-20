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
      label:
        field.skill === 'mini-game-design'
          ? field.parameter.label
          : field.parameter.label + ' · ' + field.skill,
      note: field.parameter.description,
      stack: true,
      keywords: '技能 参数 默认 ' + field.skill + ' ' + field.parameter.choices.map((c) => c.label).join(' '),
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
      note: '开启后，模型可查看技能说明和引用的文本资料，不会执行脚本。在输入框键入 $ 可指定技能。',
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
            {error || (loading ? '扫描中…' : '把 SKILL.md 放进以技能名命名的文件夹，再点「重新扫描」。')}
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
            ? '同时使用 Codex 的同名技能和参考资料，保留内置规则。'
            : sources[entry.source] + ' · ' + entry.description
          : '找不到这个技能。关闭开关可取消授权。',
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
