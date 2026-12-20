import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

// Playwright resolves its ffmpeg directory once, at module initialization.
const bundled = resolve(import.meta.dirname, '../../../browsers')
if (existsSync(bundled)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= bundled
