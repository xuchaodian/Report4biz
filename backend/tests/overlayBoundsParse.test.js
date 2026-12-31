/**
 * 叠加图四角坐标解析（v1.13.540）—— frontend/src/utils/overlayBounds.js
 */
import { describe, it, expect } from 'vitest'
import { parseCornerCoords } from '../../frontend/src/utils/overlayBounds.js'

describe('parseCornerCoords', () => {
  it('空串 ⇒ bounds null 且无 error（按未配准处理）', () => {
    const r = parseCornerCoords('   ')
    expect(r.bounds).toBeNull()
    expect(r.error).toBe('')
  })

  it('四个角点（带「左上/右下」标签，经度在前）⇒ 外接矩形四至', () => {
    const r = parseCornerCoords('左上 119.824834, 31.874901\n右上 120.124345, 31.874901\n左下 119.824834, 31.745085\n右下 120.124345, 31.745085')
    expect(r.error).toBe('')
    expect(r.points.length).toBe(4)
    expect(r.bounds).toEqual({ north: 31.874901, south: 31.745085, east: 120.124345, west: 119.824834 })
  })

  it('只给两个对角 + 顺序颠倒也能算对（取 min/max）', () => {
    const r = parseCornerCoords('120.124345 31.745085\n119.824834 31.874901')
    expect(r.error).toBe('')
    expect(r.bounds.north).toBeCloseTo(31.874901, 6)
    expect(r.bounds.west).toBeCloseTo(119.824834, 6)
  })

  it('明确标 lat/lon 的顺序按标签走', () => {
    const r = parseCornerCoords('lat: 31.874901, lon: 119.824834\nlat: 31.745085, lon: 120.124345')
    expect(r.error).toBe('')
    expect(r.bounds).toEqual({ north: 31.874901, south: 31.745085, east: 120.124345, west: 119.824834 })
  })

  it('只给一个角点 ⇒ 报错提示至少两个', () => {
    const r = parseCornerCoords('119.824834, 31.874901')
    expect(r.bounds).toBeNull()
    expect(r.error).toContain('至少')
  })

  it('同纬度/同经度无法构成区域 ⇒ 报错', () => {
    const r = parseCornerCoords('119.824834, 31.874901\n120.124345, 31.874901')
    expect(r.bounds).toBeNull()
    expect(r.error.length).toBeGreaterThan(0)
  })

  it('无法识别 ⇒ 报错带格式示例', () => {
    const r = parseCornerCoords('常州北站 到 恐龙园')
    expect(r.bounds).toBeNull()
    expect(r.error).toContain('经度, 纬度')
  })
})
