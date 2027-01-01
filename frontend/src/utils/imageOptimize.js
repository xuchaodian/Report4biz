/**
 * 叠加图上传前优化（v1.13.543）
 * ---------------------------------------------------------------------------
 * 目的：① 控制服务器磁盘占用（业主担心图片多了撑爆容量）；② 加快地图叠加与
 *   弹窗缩略图的下载/解码/GPU 合成速度（十几张 5MB 原图会让合成明显变卡）。
 *
 * 规则：
 *  - 只处理「大图」：原文件 > 1.5MB 或 长边 > 4096px；小图原样上传（不重编码，不损画质）
 *  - 长边压到 ≤ 4096px（保留宽高比；Leaflet imageOverlay 按四至拉伸，等比缩放不影响配准）
 *  - 输出 WebP q=0.9（保留透明通道；地图截图/热力 PNG 通常可压掉 70%~90%）
 *  - 只有输出明显更小（< 原大小 95%）才采用，否则保留原文件
 *  - 浏览器不支持 WebP 编码 / 解码失败 / 无 canvas：一律静默退回原文件（不阻断上传）
 *
 * ⚠️ 配准四至只跟图片的包围盒有关，改尺寸/格式不影响已算好的 north/south/east/west。
 * ⚠️ 自动识别（豆包视觉）对 ≤4096px 的图更稳，也减少外发体积。
 */

export const OPTIMIZE_BYTES_THRESHOLD = 1.5 * 1024 * 1024
export const MAX_IMAGE_EDGE = 4096
export const WEBP_QUALITY = 0.9
export const MIN_SAVE_RATIO = 0.95 // 至少省 5% 才值得替换

/** 等比缩到长边 ≤ maxEdge；不放大 */
export function fitImageSize(w, h, maxEdge = MAX_IMAGE_EDGE) {
  const nw = Number(w) || 0
  const nh = Number(h) || 0
  if (nw <= 0 || nh <= 0) return null
  const edge = Math.max(nw, nh)
  if (edge <= maxEdge) return { width: Math.round(nw), height: Math.round(nh), scaled: false }
  const k = maxEdge / edge
  return {
    width: Math.max(1, Math.round(nw * k)),
    height: Math.max(1, Math.round(nh * k)),
    scaled: true
  }
}

/** 是否需要走优化（体积超阈值 或 长边超上限） */
export function shouldOptimizeImage(bytes, width, height, opts = {}) {
  const threshold = opts.bytesThreshold ?? OPTIMIZE_BYTES_THRESHOLD
  const maxEdge = opts.maxEdge ?? MAX_IMAGE_EDGE
  if (!(Number(bytes) > threshold) && !(Number(bytes) > 0)) return false
  if (Number(bytes) > threshold) return true
  return Math.max(Number(width) || 0, Number(height) || 0) > maxEdge
}

export function extForMime(mime) {
  if (mime === 'image/webp') return '.webp'
  if (mime === 'image/jpeg') return '.jpg'
  if (mime === 'image/png') return '.png'
  return ''
}

export function optimizedFileName(name, mime) {
  const base = String(name || 'overlay').replace(/\.[^.]+$/, '') || 'overlay'
  return base + extForMime(mime)
}

/** 输出比原图至少小 5% 才采用 */
export function adoptOptimizedResult(originalBytes, outBlob) {
  if (!outBlob || !(Number(outBlob.size) > 0)) return false
  return outBlob.size < Number(originalBytes) * MIN_SAVE_RATIO
}

let webpEncodeSupport = null
function supportsWebpEncode() {
  if (webpEncodeSupport !== null) return webpEncodeSupport
  webpEncodeSupport = false
  try {
    if (typeof document === 'undefined') return webpEncodeSupport
    const c = document.createElement('canvas')
    c.width = 1
    c.height = 1
    const url = c.toDataURL ? c.toDataURL('image/webp') : ''
    webpEncodeSupport = /^data:image\/webp/i.test(url)
  } catch (_) {
    webpEncodeSupport = false
  }
  return webpEncodeSupport
}

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch (_) {
      try { return await createImageBitmap(file) } catch (_) { /* 继续降级 */ }
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return null
  return await new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null) }
    img.src = url
  })
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => {
    if (!canvas || typeof canvas.toBlob !== 'function') { resolve(null); return }
    try {
      canvas.toBlob((b) => resolve(b || null), mime, quality)
    } catch (_) {
      resolve(null)
    }
  })
}

/**
 * 上传前优化入口
 * @param {File} file
 * @returns {Promise<{file: File, originalBytes: number, bytes: number, width: number, height: number, mime: string, optimized: boolean, scaled: boolean}>}
 */
export async function optimizeImageForUpload(file, opts = {}) {
  const originalBytes = Number(file && file.size) || 0
  const base = {
    file,
    originalBytes,
    bytes: originalBytes,
    width: 0,
    height: 0,
    mime: (file && file.type) || '',
    optimized: false,
    scaled: false
  }
  if (!file || typeof document === 'undefined') return base
  try {
    const src = await decodeImage(file)
    if (!src) return base
    const sw = Number(src.width || src.naturalWidth) || 0
    const sh = Number(src.height || src.naturalHeight) || 0
    const out = { ...base, width: sw, height: sh }
    // 小图不动；浏览器不支持 WebP 编码也不动（避免透明通道转 JPEG 变黑底）
    if (shouldOptimizeImage(originalBytes, sw, sh, opts) && supportsWebpEncode()) {
      const fit = fitImageSize(sw, sh, opts.maxEdge ?? MAX_IMAGE_EDGE)
      if (fit) {
        const canvas = document.createElement('canvas')
        canvas.width = fit.width
        canvas.height = fit.height
        const ctx = canvas.getContext ? canvas.getContext('2d') : null
        if (ctx) {
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(src, 0, 0, fit.width, fit.height)
          const blob = await canvasToBlob(canvas, 'image/webp', opts.quality ?? WEBP_QUALITY)
          if (blob && adoptOptimizedResult(originalBytes, blob)) {
            const name = optimizedFileName(file.name, blob.type || 'image/webp')
            let newFile = blob
            try {
              newFile = new File([blob], name, { type: blob.type || 'image/webp', lastModified: Date.now() })
            } catch (_) {
              // 极老浏览器无 File 构造器 ⇒ 直接传 Blob（multipart 仍可上传，文件名由后端兜底）
            }
            try { if (typeof src.close === 'function') src.close() } catch (_) { /* 忽略 */ }
            return {
              file: newFile,
              originalBytes,
              bytes: blob.size,
              width: fit.width,
              height: fit.height,
              mime: blob.type || 'image/webp',
              optimized: true,
              scaled: fit.scaled
            }
          }
        }
      }
    }
    try { if (typeof src.close === 'function') src.close() } catch (_) { /* 忽略 */ }
    return out
  } catch (_) {
    return base
  }
}
