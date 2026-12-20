// One vocabulary for source hints and safe runtime observation in both adapters.
// A name in source is never proof that the value is observable at runtime.
export const signalNames = [
  'score',
  'points',
  'level',
  'stage',
  'round',
  'progress',
  'lives',
  'life',
  'health',
  'hp',
  'coins',
  'stars',
  'distance',
  'positionX',
  'positionY',
  'moves',
  'turn',
  'combo',
  'checkpoint',
  'currentLevel',
  'currentScore',
  'currentHealth',
  'gameOver',
  'isGameOver',
  'dead',
  'isDead',
  'lost',
  'hasLost',
  'failed',
  'won',
  'hasWon',
  'victory',
  'completed',
  'isComplete',
  'paused',
  'isPaused',
] as const
export const autoSource = '@auto'

export function sourceSignals(files: Record<string, string>) {
  const hints: { file: string; fields: string[] }[] = []
  const names = new Set(signalNames.map((k) => k.toLowerCase()))
  let remaining = 1_000_000
  for (const [file, body] of Object.entries(files)) {
    if (!/\.(?:cs|[cm]?[jt]sx?|html?)$/i.test(file)) continue
    const fields = new Set<string>()
    const sample = body.slice(0, Math.min(remaining, 150000))
    remaining -= sample.length
    for (const match of sample.matchAll(
      /(?:\b(?:const|let|var|int|float|bool|double|long|short)\s+|\.|[{,]\s*)([a-zA-Z][\w]{0,40})\b/g,
    )) {
      if (names.has(match[1].toLowerCase())) fields.add(match[1])
      if (fields.size === 10) break
    }
    if (fields.size) hints.push({ file, fields: [...fields] })
    if (remaining <= 0 || hints.length === 12) break
  }
  return hints
}
