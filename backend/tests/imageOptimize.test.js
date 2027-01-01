/**
 * 叠加图上传前优化工具（v1.13.543）单元测试
 * 纯函数：fitImageSize / shouldOptimizeImage / optimizedFileName / adoptOptimizedResult
 */
import { describe, it, expect } from 'vitest'
import {
  fitImageSize,
  shouldOptimizeImage,
  optimizedFileName,
  adoptOptimizedResult,
  extForMime,
  OPTIMIZE_BYTES_THRESHOLD,
  MAX_IMAGE_EDGE,
  MIN_SAVE_RATIO
} from '../../frontend/src/utils/imageOptimize.js'

describe('fitImageSize', () => {
  it('小图不放大，scaled=false', () => {
    expect(fitImageSize(1744, 891)).toEqual({ width: 1744, height: 891, scaled: false })
  })
  it('长边超 4096 等比缩到 4096', () => {
    expect(fitImageSize(8192, 4096)).toEqual({ width: 4096, height: 2048, scaled: true })
    expect(fitImageSize(3000, 9000)).toEqual({ width: 1365, height: 4096, scaled: true })
  })
  it('长边恰好 4096 不缩', () => {
    const r = fitImageSize(4096, 1000)
    expect(r.scaled).toBe(false)
    expect(r.width).toBe(4096)
  })
  it('非法尺寸返回 null', () => {
    expect(fitImageSize(0, 100)).toBe(null)
    expect(fitImageSize(NaN, 100)).toBe(null)
  })
  it('可自定义 maxEdge', () => {
    expect(fitImageSize(2000, 1000, 1000)).toEqual({ width: 1000, height: 500, scaled: true })
  })
})

describe('shouldOptimizeImage', () => {
  it('小图且边长正常：不处理', () => {
    expect(shouldOptimizeImage(200 * 1024, 1744, 891)).toBe(false)
  })
  it('体积超过 1.5MB：处理', () => {
    expect(shouldOptimizeImage(OPTIMIZE_BYTES_THRESHOLD + 1, 1744, 891)).toBe(true)
  })
  it('体积不大但长边超过 4096：处理', () => {
    expect(shouldOptimizeImage(500 * 1024, MAX_IMAGE_EDGE + 1, 1000)).toBe(true)
  })
  it('可自定义阈值/边长上限', () => {
    expect(shouldOptimizeImage(500 * 1024, 1000, 1000, { bytesThreshold: 400 * 1024 })).toBe(true)
    expect(shouldOptimizeImage(100, 1000, 1000, { maxEdge: 800 })).toBe(true)
  })
  it('无体积信息（0）不处理', () => {
    expect(shouldOptimizeImage(0, 100, 100)).toBe(false)
  })
})

describe('extForMime / optimizedFileName', () => {
  it('按 MIME 给扩展名', () => {
    expect(extForMime('image/webp')).toBe('.webp')
    expect(extForMime('image/jpeg')).toBe('.jpg')
    expect(extForMime('image/png')).toBe('.png')
    expect(extForMime('application/octet-stream')).toBe('')
  })
  it('替换原扩展名；无扩展名也安全', () => {
    expect(optimizedFileName('常州热力.png', 'image/webp')).toBe('常州热力.webp')
    expect(optimizedFileName('heat', 'image/webp')).toBe('heat.webp')
    expect(optimizedFileName('', 'image/webp')).toBe('overlay.webp')
  })
})

describe('adoptOptimizedResult', () => {
  it('输出显著更小（<95%）才采用', () => {
    expect(adoptOptimizedResult(1000, { size: 500 })).toBe(true)
    expect(adoptOptimizedResult(1000, { size: 1000 * MIN_SAVE_RATIO - 1 })).toBe(true)
    expect(adoptOptimizedResult(1000, { size: 1000 * MIN_SAVE_RATIO })).toBe(false)
    expect(adoptOptimizedResult(1000, { size: 980 })).toBe(false)
  })
  it('空/0 字节输出不采用', () => {
    expect(adoptOptimizedResult(1000, null)).toBe(false)
    expect(adoptOptimizedResult(1000, { size: 0 })).toBe(false)
  })
})
