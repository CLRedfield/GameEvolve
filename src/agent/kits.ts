import type { Kit, Design } from './production-schema.js'
import type { Proposal } from '../core/contracts.js'
import type { Sources } from '../core/edits.js'

// Small dependency-free ES modules, never loaded by the host. A plan may
// select any subset, adapt their code, use its own engine, or skip all of them.
const library: Record<Kit, { api: string; source: string }> = {
  scenes: {
    api: 'scenes(registry, shared) → {go(id,payload),current,dispose()}; enter(shared,payload) returns cleanup',
    source: `
export function scenes(registry, shared) {
  let current, leave
  function dispose() {
    const cleanup = leave
    current = leave = undefined
    cleanup?.()
  }
  return {
    get current() { return current }, dispose,
    go(id, payload) {
      if (!Object.hasOwn(registry, id)) throw Error('Unknown scene: ' + id)
      dispose()
      leave = registry[id](shared, payload)
      current = id
    }
  }
}`,
  },
  input: {
    api: 'input(element=window) → {down(code),dispose()} (KeyboardEvent.code)',
    source: `
export function input(element = window) {
  const pressed = new Set()
  const controller = new AbortController()
  const opts = { signal: controller.signal }
  element.addEventListener('keydown', e => pressed.add(e.code), opts)
  window.addEventListener('keyup', e => pressed.delete(e.code), opts)
  window.addEventListener('blur', () => pressed.clear(), opts)
  return { down: code => pressed.has(code), dispose() { controller.abort(); pressed.clear() } }
}`,
  },
  clock: {
    api: 'loop(updateSeconds, drawAlpha, hz=60) → stop(); fixed time step',
    source: `
export function loop(update, draw, hz = 60) {
  if (!Number.isFinite(hz) || hz < 1 || hz > 240) throw RangeError('hz')
  let last = performance.now(), elapsed = 0, token, running = true
  const step = 1 / hz
  function tick(now) {
    elapsed += Math.min(0.25, Math.max(0, now - last) / 1000)
    last = now
    while (running && elapsed >= step) { update(step); elapsed -= step }
    if (running) draw(elapsed / step)
    if (running) token = requestAnimationFrame(tick)
  }
  token = requestAnimationFrame(tick)
  return () => { running = false; cancelAnimationFrame(token) }
}`,
  },
  assets: {
    api: 'images({id: localURL}) → Promise<{id: HTMLImageElement}>',
    source: `
export async function images(manifest) {
  return Object.fromEntries(await Promise.all(Object.entries(manifest).map(async ([id, path]) => {
    const url = new URL(path, document.baseURI)
    if (url.origin !== location.origin) throw Error('Local assets only')
    const image = new Image()
    image.src = url.href
    await image.decode()
    return [id, image]
  })))
}`,
  },
  save: {
    api: 'slot(game,id,version,validate) → {read(fallback),write(data):boolean}; localStorage',
    source: `
export function slot(game, id, version, validate) {
  const key = 'ge:' + JSON.stringify([game, id])
  return {
    read(fallback) {
      try {
        const save = JSON.parse(localStorage.getItem(key))
        return save && save.version === version && validate(save.data) ? save.data : fallback
      } catch { return fallback }
    },
    write(data) {
      try {
        if (!validate(data)) return false
        localStorage.setItem(key, JSON.stringify({version, data}))
        return true
      } catch { return false }
    }
  }
}`,
  },
  random: {
    api: 'random(seed) → () => number in [0,1); seeded gameplay',
    source: `
export function random(seed) {
  let state = 2166136261
  for (const ch of String(seed)) state = Math.imul(state ^ ch.codePointAt(0), 16777619)
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}`,
  },
}

export const kits = Object.fromEntries(Object.entries(library).map(([id, item]) => [id, item.api]))

export function selectedKits(design: Design, selection: string[] | undefined, files: Sources) {
  return (design.architecture?.modules ?? []).flatMap((m) =>
    m.kit && selection?.includes(m.path) && files[m.path] === ''
      ? [{ path: m.path, kit: m.kit, api: library[m.kit].api }]
      : [],
  )
}

export function scaffold(selected: ReturnType<typeof selectedKits>, proposal: Proposal) {
  for (const option of [proposal, ...(proposal.alternatives ?? [])]) {
    for (const { path, kit } of selected) {
      if (option.edits.some((e) => e.path === path)) continue
      option.edits.push({ path, before: '', after: library[kit].source.trim() + '\n' })
    }
    if (option.edits.length > 32) throw Error('包含基础模块后超过候选的 32 个文件限制。')
  }
}

export function kitSource(name: string) {
  return Object.hasOwn(library, name) ? library[name as Kit].source : undefined
}
