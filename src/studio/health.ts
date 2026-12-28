import { z } from 'zod'
import type { Job } from '../desktop/shared.js'
import type { Brief } from './changes.js'

export const finding = z.strictObject({
  key: z.string().max(72),
  severity: z.enum(['failure', 'risk', 'gap']),
  title: z.string().max(90),
  route: z.string().max(120).optional(),
  step: z.string().max(120).optional(),
  fact: z.string().max(600),
  hypothesis: z.string().max(360),
  suggestion: z.string().max(400),
})
export type Finding = z.infer<typeof finding>
export const inspectionSchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  time: z.int().positive(),
  routes: z
    .array(
      z.strictObject({
        id: z.string().max(120),
        width: z.int().positive(),
        height: z.int().positive(),
        steps: z.int().nonnegative(),
        complete: z.boolean(),
        stable: z.boolean(),
        passed: z.boolean(),
        observed: z.int().nonnegative(),
        assertions: z.int().nonnegative(),
        wins: z.boolean(),
        losses: z.boolean(),
        p95: z.number().nonnegative().optional(),
      }),
    )
    .max(20),
  findings: z.array(finding).max(64),
  total: z.int().nonnegative(),
  boundaries: z.array(z.string().max(320)).max(12),
})
export type Inspection = z.infer<typeof inspectionSchema>
export const severityLabel = { failure: '实测失败', risk: '待验证', gap: '覆盖缺口' }
export function initialFindings(job: Job, brief?: Brief): Finding[] {
  const point = job.quality?.retained
  const findings: Finding[] = []
  if (point?.issues)
    findings.push({
      key: 'issues',
      severity: 'failure',
      title: '保留版仍有未满足的检查',
      fact: '最近一次实测留下 ' + point.issues + ' 项非主观问题。',
      hypothesis: '可能是要求还没达成，也可能是目标与现在的入口不符。',
      suggestion: '先查看实机对照。用相同的输入重跑，核对第一个失败的步骤。',
    })
  if (point && point.probes > point.visible)
    findings.push({
      key: 'visibility',
      severity: 'risk',
      title: '部分探针未能完整显示',
      fact: '完整可见 ' + point.visible + ' / ' + point.probes + ' 次。',
      hypothesis: '控件可能被覆盖、裁切，或本就不该在那个时刻出现。',
      suggestion: '在相同视口重跑并核对遮挡层，不要直接删除原探针。',
    })
  const missing = brief?.routes.filter((r) => !r.checks)
  if (missing?.length)
    findings.push({
      key: 'assertions',
      severity: 'gap',
      title: '有路线没写状态或文字断言',
      fact: missing.length + ' 条路线未配置这两种断言；仍可能有其他检查。',
      route: missing[0].name,
      hypothesis: '操作可执行，不代表反馈符合预期。',
      suggestion: '用演示与回归补上预期读数或可见文字，再从头双测。',
    })
  if (point?.steps && !point.wins && !point.losses)
    findings.push({
      key: 'endpoint',
      severity: 'gap',
      title: '路线的最后一步没有明确胜负',
      fact: '归档摘要只统计每条路线的最后一帧，没有找到胜负标记。',
      hypothesis: '可能在结局后重开了，或作品本来没有胜负。',
      suggestion: '先运行项目体检查看途中读数，再决定是否补充结局路线。',
    })
  const failed = job.tours?.filter((t) => t.result === 'failed' || t.result === 'drift')
  if (failed?.length)
    findings.push({
      key: 'tours',
      severity: 'risk',
      title: '演示还有复现问题',
      fact: failed.length + ' 份演示上次双测未通过或状态漂移。',
      hypothesis: '场景时机、坐标或期望可能已经变化。',
      suggestion: '在演示与回归里逐步核对读数，优先使用控件 ID。',
    })
  return findings
}
export function describeFinding(f: Finding) {
  return [
    f.route && '路线：' + f.route + (f.step ? ' / ' + f.step : ''),
    '证据：' + f.fact,
    '可能原因：' + f.hypothesis,
    '建议：' + f.suggestion,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 1000)
}
