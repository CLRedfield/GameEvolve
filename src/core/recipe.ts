import { createHash } from 'node:crypto'
import type { Project } from './contracts.js'

// Fingerprint the normalized project before any session-specific guidance.
export const recipeId = (value: Project) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
