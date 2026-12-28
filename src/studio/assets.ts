import { z } from 'zod'

export const assetLabels = {
  image: '图片',
  sound: '声音',
  font: '字体',
  video: '视频',
  model: '模型与图集',
}
export type AssetKind = keyof typeof assetLabels
export type Asset = {
  name: string
  kind: AssetKind
  bytes: number
  digest: string
  replaceable: boolean
  refs: { file: string; line: number }[]
  references: number
}
export type Catalog = {
  assets: Asset[]
  digest: string
  count: number
  partial: boolean
  style: {
    name: string
    brief: string
    rules: string[]
    palette: Record<string, string>
    refinements: string[]
  }
}
export type Trace = {
  digest: string
  time: number
  routes: { id: string; steps: number; stable: boolean; reads: string[]; intermittent: string[] }[]
}
export type ImageSample = { width: number; height: number; image: string; colors: string[] }
export type Candidate = { token: string; sample: ImageSample }
export type Compared = {
  path: string
  step: string
  before: string
  after: string
  difference: number
  noise: number
  controls?: number
}
export type ArtReview = {
  routes: string[]
  issues: string[]
  frames: Compared[]
  tested: number
  allowed: boolean
}
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
export const replacementSchema = z.strictObject({
  source: z.string().uuid(),
  path: z.string().min(1).max(4096),
  before: fingerprint,
  after: fingerprint,
  width: z.int().positive(),
  height: z.int().positive(),
  note: z.string().trim().min(1).max(500),
  routes: z.array(z.string().max(120)).min(1).max(20),
})
export type Replacement = z.infer<typeof replacementSchema>
export type ReplacementFile = { stamp: Pick<Replacement, 'path' | 'before' | 'after'>; data: Uint8Array }
export type ArtworkInput = { stamp: Replacement; data: Uint8Array; recipe: string }
