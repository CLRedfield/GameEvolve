import type { Lesson, LessonInput, SkillDraft } from '../agent/lessons.js'
import type { Book, Action } from '../routes.js'
import type { Command, Strategy, Workflow } from '../agent/contracts.js'
import type { Task } from '../engine.js'
import type { Preferences } from './preferences.js'
import type { summary, ArtifactKind } from '../report/results.js'
import type { ChangeStats, PatchPreview } from '../core/changes.js'
import type { SkillInfo } from '../pi/skills.js'
import type { QueueMessage } from './inbox.js'
import type { ContinueOptions, ResumeOptions } from './thread.js'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { ApiConnection, ApiInput, ModelControls } from '../model-controls.js'
export type { QueueMessage, SkillInfo }
export type Result = Awaited<ReturnType<typeof summary>> & {
  trend?: import('./trends.js').Trend
  exportable?: boolean
  detached?: boolean
}
export type Model = {
  provider: string
  id: string
  name: string
  vision: boolean
  levels: ModelThinkingLevel[]
  automatic: boolean
  subscription: boolean
}
export type ImageModel = { provider: string; id: string; name: string; subscription: boolean }
export type Provider = import('../model-controls.js').LoginProvider
export type Theme = 'light' | 'dark' | 'system'
export type Job = {
  producer?: import('../studio/producer.js').Episode
  revision?: import('../studio/changes.js').RevisionRecord
  replacement?: import('../studio/assets.js').Replacement
  exportOnly?: boolean
  experiments?: import('../studio/balance.js').Experiment[]
  inspection?: import('../studio/health.js').Inspection
  tours?: import('../studio/tours.js').SavedTour[]
  firstPlayableAt?: number
  usage?: import('../storage/meter.js').UsageSummary
  id: string
  workflow?: Workflow
  originalSite?: string
  references?: string[]
  resumed?: boolean
  visualPreview?: boolean
  writeMode?: Preferences['writeMode']
  delivery?: import('../storage/delivery.js').Delivery
  storageNotice?: string
  evidenceExpired?: boolean
  quality?: import('../core/quality.js').Quality
  checkpoint?: boolean
  frozen?: { site: boolean; config: boolean; digest: string; seed?: string }
  notes?: string
  learnedCount?: number
  usedPatterns?: string[]
  lesson?: { title: string; detail: string }
  forkRound?: number
  archiveDigest?: string
  threadId?: string
  answer?: string
  outcome?: string
  task: Task
  output: string
  outputBase?: string
  started: number
  ended?: number
  logs: string[]
  changes?: ChangeStats
  messages?: QueueMessage[]
  status: 'running' | 'stopping' | 'stopped' | 'passed' | 'partial' | 'failed'
  parent?: string
}
export type Snapshot = {
  books?: Record<string, Book>
  lessons?: Lesson[]
  experience?: import('./learning.js').Ledger
  learningSalt?: string
  sites: string[]
  jobs: Job[]
  prefs: Preferences
  outputBase?: string
}
export type Account = { provider: Provider; subscription: boolean; available: boolean; installed?: boolean }
export type Diagnostic = { name: string; ok: boolean; detail: string }
export type StorageInfo = {
  bytes: number
  folders: number
  partial: boolean
  groups?: Record<string, number>
  available?: number
  freeMemory?: number
  appMemory?: number
}
export type SystemInfo = {
  version: string
  electron: string
  platform: string
  userData: string
  locationSource?: 'default' | 'environment' | 'preference'
  notifications: boolean
}
export type DesktopMethod = Exclude<keyof Desktop, 'authEvent' | 'track' | 'progress' | 'studyProgress'>
export type Expose = <K extends DesktopMethod>(name: K, handler: Desktop[K]) => void
export interface Desktop {
  stageDiff(id: string): Promise<PatchPreview>
  produce(id: string, plan: import('../studio/producer.js').ProducerPlan): Promise<Job | null>
  productionAction(id: string, action: import('../studio/producer.js').ProducerAction): Promise<Job | null>
  brief(id: string): Promise<import('../studio/changes.js').Brief>
  planChange(
    id: string,
    change: import('../studio/changes.js').Revision,
  ): Promise<import('../studio/changes.js').RevisionRecord>
  applyChange(id: string, change: import('../studio/changes.js').RevisionRecord): Promise<Job | null>
  assets(id: string): Promise<import('../studio/assets.js').Catalog>
  traceAssets(id: string): Promise<import('../studio/assets.js').Trace>
  assetPreview(id: string, name: string): Promise<import('../studio/assets.js').ImageSample>
  chooseArtwork(id: string, name: string): Promise<import('../studio/assets.js').Candidate | null>
  reviewArtwork(id: string, token: string): Promise<import('../studio/assets.js').ArtReview>
  keepArtwork(id: string, token: string, note: string): Promise<Job | null>
  discardArtwork(id: string, token: string): Promise<void>
  labOptions(id: string): Promise<import('../studio/balance.js').LabOptions>
  experiment(
    id: string,
    plan: import('../studio/balance.js').LabPlan,
  ): Promise<import('../studio/balance.js').Experiment>
  studyProgress(fn: (id: string, done: number, total: number) => void): () => void
  inspect(id: string): Promise<import('../studio/health.js').Inspection>
  tours(id: string): Promise<import('../studio/tours.js').TourData>
  recordTour(
    id: string,
    command: 'start' | 'poll' | 'mark' | 'stop',
    view?: string,
  ): Promise<import('../studio/tours.js').Recording>
  saveTour(
    id: string,
    tour: import('../studio/tours.js').Tour,
    existing?: string,
  ): Promise<import('../studio/tours.js').SavedTour>
  deleteTour(id: string, key: string): Promise<void>
  testTour(id: string, key: string): Promise<import('../studio/tours.js').TourResult>
  promoteTour(id: string, key: string): Promise<Job>
  cancelStudy(id: string): Promise<void>
  projectInfo(site: string): Promise<import('../adapters/project.js').ProjectInfo>
  patterns(reset?: boolean): Promise<import('./learning.js').Suggestion[]>
  lessons(job?: string, input?: LessonInput | string): Promise<Lesson[]>
  draftSkill(text: string): Promise<SkillDraft>
  installSkill(input: SkillDraft): Promise<Preferences>
  copy(text: string): Promise<void>
  forgetThread(thread: string): Promise<boolean>
  manage(thread: string, action: Action): Promise<Book>
  retry(id: string, edit?: { goal?: string; feedback?: string }, options?: ResumeOptions): Promise<Job | null>
  snapshot(): Promise<Snapshot>
  example(): Promise<Job>
  chooseSite(): Promise<string | null>
  sources(site: string): Promise<string[]>
  forget(site: string): Promise<void>
  chooseConfig(): Promise<{ path: string; goal: string; rounds: number } | null>
  preferences(settings: Preferences, outputBase?: string): Promise<void>
  transfer(id: string, undo: boolean): Promise<boolean>
  cleanStorage(project?: string): Promise<string>
  exportPrefs(): Promise<boolean>
  importPrefs(): Promise<Preferences | null>
  clearRecent(kind: 'sites' | 'jobs'): Promise<boolean>
  chooseData(): Promise<string | undefined>
  openData(): Promise<void>
  inspectData(): Promise<StorageInfo>
  info(): Promise<SystemInfo>
  diagnose(browser: Preferences['browser'], video: boolean): Promise<Diagnostic[]>
  accounts(): Promise<Account[]>
  apiConnections(): Promise<ApiConnection[]>
  saveApi(input: ApiInput): Promise<ApiConnection>
  removeApi(provider: string): Promise<boolean>
  logout(provider: Provider): Promise<boolean>
  models(): Promise<Model[]>
  testModel(selection: string): Promise<{ model: string; elapsed: number } | undefined>
  imageModels(): Promise<ImageModel[]>
  skills(): Promise<SkillInfo[]>
  openSkills(): Promise<void>
  login(provider: Provider): Promise<void>
  respond(value: string | null): Promise<void>
  authEvent(callback: (message: string, manual: boolean) => void): () => void
  reference(id: string, index: number): Promise<string>
  start(task: Task, parent?: string, images?: string[]): Promise<Job | null>
  entryCandidate(id: string): Promise<string | null>
  fork(id: string, round: number): Promise<Job>
  continueThread(
    id: string,
    message: string,
    options: ContinueOptions,
    images?: string[],
  ): Promise<Job | null>
  stop(id?: string): Promise<void>
  control(id: string, command: Command, options?: ResumeOptions): Promise<Job | null>
  post(
    id: string,
    text: string,
    kind: QueueMessage['kind'],
    options?: QueueMessage['skillOptions'],
    controls?: ModelControls,
    rounds?: number,
    strategy?: Strategy,
  ): Promise<boolean>
  revise(
    id: string,
    messageId: string,
    action: 'remove' | 'edit' | 'first' | 'steer',
    text?: string,
    options?: QueueMessage['skillOptions'],
    controls?: ModelControls,
  ): Promise<boolean>
  diff(id: string): Promise<PatchPreview>
  concept(id: string): Promise<string | null>
  progress(callback: (id: string, event?: import('../core/contracts.js').RunProgress) => void): () => void
  track(callback: (job: Job, book?: Book) => void): () => void
  summary(id: string): Promise<Result>
  frame(id: string, version: number, scene: number, step: number): Promise<string>
  buttonFrames(id: string, version: number, scene: number, step: number): Promise<string[]>
  reveal(id: string, kind: ArtifactKind): Promise<void>
  preview(id: string, adopted?: boolean | 'first'): Promise<void>
  exportProject(id: string): Promise<string | undefined>
}
