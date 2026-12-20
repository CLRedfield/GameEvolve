import type { Trial } from './actions.js'
import type { Edit, Proposal } from '../core/contracts.js'
import { InvalidEdit, patch, type Sources } from '../core/edits.js'
import { checkSize, draftEdit, editorView, exactEdits } from './editing.js'

type Fragment = Edit & { through?: string }

// In-memory overlays are scoped to one proposal and one immutable retained version.
// Rebase to exact before-values so multi-step drafts follow the same replay, rollback,
// archive verification and file whitelist as ordinary substitutions.
export class Drafts {
  private versions = new Map<string, Sources>()
  private current?: string
  private repair?: string
  constructor(
    private readonly base: Sources,
    private readonly rewrite: boolean,
  ) {}

  get files() {
    return this.current ? this.get(this.current) : this.base
  }
  get summary() {
    return { active: this.current, names: [...this.versions.keys()], repair: this.repair }
  }
  private get(name: string) {
    const result = this.versions.get(name)
    if (!result) throw new InvalidEdit('没有这个工作稿：' + name)
    return result
  }
  // A failed replay leaves the retained base intact. Keep its proposed edits
  // available to fix in place, but only within this same experiment and base.
  recover(rejected: Edit[]) {
    const name = '上次试改'
    try {
      const files = { ...this.base, ...patch(this.base, rejected, this.rewrite) }
      checkSize(files)
      this.versions.set(name, files)
      this.repair = name
    } catch (error) {
      if (!(error instanceof InvalidEdit)) throw error
    }
  }
  private edit(files: Sources, input: Fragment[], partial: ReadonlySet<string>) {
    const truncated =
      files === this.files ? partial : new Set([...partial, ...Object.keys(editorView(files).partialFiles)])
    const edits = exactEdits(files, input, truncated)
    const next = { ...files, ...patch(files, edits, this.rewrite) }
    checkSize(next)
    return { next, edits }
  }
  update(name: string, edits: Fragment[], from?: string, partial: ReadonlySet<string> = new Set()) {
    const prior = this.versions.get(name)
    if (prior && from) throw new InvalidEdit('已有工作稿不能再次指定来源。')
    if (!prior && this.versions.size >= 4) throw new InvalidEdit('已达到工作稿上限，请提交候选或返回规划。')
    const files = prior ?? (from ? this.get(from) : this.base)
    const next = edits.length ? this.edit(files, edits, partial).next : files
    this.versions.set(name, next)
    this.current = name
  }
  changes(name: string) {
    return this.difference(this.get(name))
  }
  private difference(next: Sources) {
    const edits: Edit[] = []
    for (const [path, after] of Object.entries(next)) {
      const before = this.base[path]
      if (before !== after) edits.push(draftEdit(path, before, after))
    }
    if (!edits.length || edits.length > 32) throw new InvalidEdit('每个候选需要 1–32 个有净变化的文件。')
    return edits
  }
  proposal(
    step: Extract<Trial['action'], { tool: 'trial' }>,
    remaining: number,
    partial: ReadonlySet<string> = new Set(),
  ): Proposal {
    const { tool, title, candidates, from, ...proposal } = step
    if (!candidates) {
      if (!proposal.edits.length && !from) return proposal
      const source = from ? this.get(from) : this.base
      const checked = proposal.edits.length
        ? this.edit(source, proposal.edits, partial)
        : { next: source, edits: [] }
      return { ...proposal, edits: from ? this.difference(checked.next) : checked.edits }
    }
    if (proposal.edits.length || proposal.prototype || from)
      throw new InvalidEdit('候选对照只提交稿名，不混用单次编辑或原型。')
    const [first, ...alternatives] = this.candidates(candidates, remaining)
    return {
      ...proposal,
      edits: first.edits,
      hypothesis: first.name + ' · ' + proposal.hypothesis,
      alternatives,
    }
  }
  candidates(names: string[], remaining: number) {
    if (names.length > remaining || new Set(names).size !== names.length)
      throw new InvalidEdit('候选重复或超过剩余轮数：' + remaining)
    const candidates = names.map((name) => ({ name, edits: this.changes(name) }))
    if (new Set(candidates.map((c) => JSON.stringify(c.edits))).size !== candidates.length)
      throw new InvalidEdit('多个工作稿没有实际差异，请只选择一份。')
    return candidates
  }
}
