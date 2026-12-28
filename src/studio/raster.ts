import { extname } from 'node:path'
import { imageLimit } from './artwork.js'

// Reject oversized and multi-frame sources before handing bytes to a decoder.
// A matching extension alone does not make two sprite sheets interchangeable.
function jpeg(data: Buffer) {
  if (data.readUInt16BE(0) !== 0xffd8) return
  for (let n = 2; n + 9 < data.length; ) {
    if (data[n++] !== 255) return
    while (data[n] === 255) n++
    const kind = data[n++]
    if (kind === 0xda || kind === 0xd9 || n + 7 >= data.length) return
    const size = data.readUInt16BE(n)
    if (size < 2 || n + size > data.length) return
    if ([0xc0, 0xc1, 0xc2].includes(kind)) return [data.readUInt16BE(n + 5), data.readUInt16BE(n + 3)]
    n += size
  }
}
function png(data: Buffer) {
  if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || data.toString('ascii', 12, 16) !== 'IHDR')
    return
  for (let n = 8; n + 12 <= data.length; ) {
    const size = data.readUInt32BE(n)
    const name = data.toString('ascii', n + 4, n + 8)
    n += 12 + size
    if (name === 'acTL') return
    if (name === 'IEND' && n === data.length) return [data.readUInt32BE(16), data.readUInt32BE(20)]
  }
}
function webp(data: Buffer) {
  if (
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WEBP' ||
    data.readUInt32LE(4) + 8 !== data.length
  )
    return
  switch (data.toString('ascii', 12, 16)) {
    case 'VP8X':
      if (!(data[20] & 2)) return [1 + data.readUIntLE(24, 3), 1 + data.readUIntLE(27, 3)]
      break
    case 'VP8 ':
      return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff]
    case 'VP8L': {
      const dims = data.readUInt32LE(21)
      return [1 + (dims & 0x3fff), 1 + ((dims >>> 14) & 0x3fff)]
    }
  }
}
export function dimensions(path: string, bytes: Buffer) {
  if (bytes.length > imageLimit || bytes.length < 30) throw Error('请使用 12 MiB 以内的静态图片。')
  const ext = extname(path).toLowerCase()
  const kind =
    ext === '.jpeg' || ext === '.jpg' ? 'jpeg' : ext === '.png' ? 'png' : ext === '.webp' ? 'webp' : undefined
  const size = kind && { png, jpeg, webp }[kind](bytes)
  if (!kind || !size) throw Error('图片内容与格式不符、文件损坏或包含动画。')
  const [width, height] = size
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16777216)
    throw Error('图片边长不能超过 8192，像素总数不能超过 16777216。')
  return { width, height, kind }
}
