import { nativeImage, type NativeImage } from 'electron'
import { readFile, lstat } from 'node:fs/promises'
import { contentId, imageLimit } from '../studio/artwork.js'
import { dimensions } from '../studio/raster.js'
import type { ImageSample } from '../studio/assets.js'
import { grid, type Thumbnail } from '../studio/compare-art.js'
import { plainPath } from '../storage/layout.js'

function palette(image: NativeImage) {
  const bytes = image.resize({ width: 64, height: 64 }).toBitmap()
  const colors = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i < bytes.length; i += 4) {
    const alpha = bytes[i + 3]
    if (alpha < 220) continue
    const b = bytes[i],
      g = bytes[i + 1],
      r = bytes[i + 2]
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)
    const group = colors.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    group.n++
    group.r += r
    group.g += g
    group.b += b
    colors.set(key, group)
  }
  return [...colors.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 6)
    .map(
      (c) =>
        '#' +
        [c.r, c.g, c.b]
          .map((n) =>
            Math.round(n / c.n)
              .toString(16)
              .padStart(2, '0'),
          )
          .join(''),
    )
}

function scaled(image: NativeImage, extent = 500) {
  const { width, height } = image.getSize()
  return image.resize({ width: Math.min(width, Math.round(extent * Math.min(1, width / height)) || 1) })
}

export function screen(png: Buffer): Thumbnail {
  const image = nativeImage.createFromBuffer(png)
  if (image.isEmpty()) throw Error('无法读取回放画面。')
  const preview = scaled(image, 900)
  return {
    image: 'data:image/jpeg;base64,' + preview.toJPEG(86).toString('base64'),
    pixels: preview.resize(grid).toBitmap(),
  }
}

export async function readImage(file: string, name: string, expected?: string) {
  const info = await lstat(plainPath(file))
  if (!info.isFile() || info.nlink !== 1 || info.size > imageLimit)
    throw Error('只支持 12 MiB 以内的独立图片文件。')
  const data = await readFile(file)
  const digest = contentId(data)
  if (expected && expected !== digest) throw Error('此资源与对应保存点不符。')
  const { width, height, kind } = dimensions(name, data)
  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty() || image.getSize().width !== width || image.getSize().height !== height)
    throw Error('无法在本机解码这张静态图片，或其显示方向与像素尺寸不一致。')
  const sample: ImageSample = { image: scaled(image).toDataURL(), width, height, colors: palette(image) }
  return { data, digest, sample, kind }
}
