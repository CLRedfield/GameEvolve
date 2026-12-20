import { useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { api, Dialog, message, type Job } from './common.js'

// Decode in the sandboxed renderer. No original file names, metadata or
// external URLs enter the privileged process or the model's context.
async function raster(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw Error('请使用 PNG、JPEG 或 WebP 图片。')
  if (file.size > 16 * 1024 * 1024) throw Error('单张原图不能超过 16 MB。')
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error('读不出这张图片，请换一张。')
  })
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('暂时无法处理图片。')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const image = canvas.toDataURL('image/jpeg', 0.91)
    return image.length < 4 * 1024 * 1024 ? image : canvas.toDataURL('image/jpeg', 0.76)
  } finally {
    bitmap.close()
  }
}

function Thumbnail({ image, index, remove }: { image: string; index: number; remove?: () => void }) {
  const [zoom, open] = useState(false)
  const name = '参考图 ' + (index + 1)
  return (
    <div className="reference-thumb">
      <button title={'查看' + name} onClick={() => open(true)}>
        <img src={image} alt={name} />
      </button>
      {remove && (
        <button className="remove-image" aria-label={'移除' + name} onClick={remove}>
          <X />
        </button>
      )}
      {zoom && (
        <Dialog title={name} close={() => open(false)}>
          <img className="reference-full" src={image} alt={name} />
        </Dialog>
      )}
    </div>
  )
}

export function TurnImages({ job }: { job: Job }) {
  const [images, set] = useState<string[]>([])
  const strip = useRef<HTMLDivElement>(null)
  const [error, fail] = useState('')
  const count = job.references?.length ?? 0
  useEffect(() => {
    let active = true
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        void Promise.all(Array.from({ length: count }, (_, i) => api.reference(job.id, i)))
          .then((list) => {
            if (active) set(list)
          })
          .catch((e) => {
            if (active) fail(message(e))
          })
      },
      { rootMargin: '480px 0px' },
    )
    observer.observe(strip.current!)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [job.id, count])
  return (
    <div ref={strip} className="reference-strip" style={{ minHeight: 56 }}>
      {error || images.map((image, i) => <Thumbnail key={i} image={image} index={i} />)}
    </div>
  )
}

// Unsent reference images stay in this window only. Never place the
// base64 bytes in localStorage, the thread index or another branch.
const imageDrafts = new Map<string, string[]>()
const empty: string[] = []
const watchers = new Set<() => void>()
const subscribe = (notify: () => void) => {
  watchers.add(notify)
  return () => {
    watchers.delete(notify)
  }
}
export function moveImages(from: string, to: string) {
  const pending = imageDrafts.get(from)
  if (!pending?.length || from === to) return false
  imageDrafts.set(to, pending)
  forgetImages(from)
  return true
}
export function forgetImages(key?: string) {
  if (key === undefined) imageDrafts.clear()
  else imageDrafts.delete(key)
  for (const notify of watchers) notify()
}
export function useImages(enabled: boolean, key: string, busy: boolean) {
  const images = useSyncExternalStore(subscribe, () => imageDrafts.get(key) ?? empty)
  const set = (list: string[]) => {
    imageDrafts.delete(key)
    if (list.length) imageDrafts.set(key, list)
    if (imageDrafts.size > 12) imageDrafts.delete(imageDrafts.keys().next().value!)
    for (const notify of watchers) notify()
  }
  const [loading, load] = useState(false)
  const [error, fail] = useState('')
  const [drag, hover] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  useEffect(() => {
    load(false)
    fail('')
    hover(false)
    return () => {
      sequence.current++
    }
  }, [key])
  async function add(files: FileList) {
    if (loading || busy || !files.length || !enabled) return
    if (images.length + files.length > 3) return fail('每条消息最多附 3 张参考图。')
    load(true)
    fail('')
    const ticket = ++sequence.current
    try {
      const next: string[] = []
      for (const item of Array.from(files)) next.push(await raster(item))
      if (ticket === sequence.current) set([...new Set([...images, ...next])])
    } catch (e) {
      if (ticket === sequence.current) fail(message(e))
    } finally {
      if (ticket === sequence.current) load(false)
    }
  }
  const events = {
    onPaste(e: ClipboardEvent) {
      if (!enabled || !e.clipboardData.files.length) return
      e.preventDefault()
      void add(e.clipboardData.files)
    },
    onDragOver(e: DragEvent) {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault()
        hover(enabled && !busy)
      }
    },
    onDragLeave(e: DragEvent) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover(false)
    },
    onDrop(e: DragEvent) {
      if (!e.dataTransfer.files.length) return
      e.preventDefault()
      hover(false)
      void add(e.dataTransfer.files)
    },
    'data-drag': enabled && drag,
  }
  const picker = enabled && (
    <>
      <input
        ref={file}
        type="file"
        hidden
        multiple
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          if (e.target.files) void add(e.target.files)
          e.target.value = ''
        }}
      />
      <button
        title="选择、粘贴或拖入参考图（最多 3 张）"
        className="icon add-image"
        aria-label="添加参考图"
        disabled={busy || loading || images.length >= 3}
        onClick={() => file.current?.click()}
      >
        <ImagePlus />
      </button>
    </>
  )
  const strip = enabled && (loading || !!images.length || error) && (
    <div className="reference-strip">
      {images.map((image, i) => (
        <Thumbnail
          key={i}
          image={image}
          index={i}
          remove={
            busy || loading
              ? undefined
              : () => {
                  fail('')
                  set(images.filter((item) => item !== image))
                }
          }
        />
      ))}
      {error ? (
        <button role="alert" onClick={() => fail('')}>
          {error}
          <X />
        </button>
      ) : (
        <small>{loading ? '正在处理图片…' : '随本条消息发送，保存在会话中'}</small>
      )}
    </div>
  )
  return {
    events,
    picker,
    strip,
    pending: images.length,
    images: enabled && images.length ? images : undefined,
    loading: enabled && loading,
  }
}
