/**
 * 叠加图自动识别定位（v1.13.541）—— 纯逻辑与流水线单测（不碰外网）
 *
 * 覆盖：
 *   A 视觉模型输出解析：0~1000 / 0~1 两种刻度、markdown 围栏、同名去重、脏数据过滤
 *   B 高德 POI 匹配：精确 > 包含；不把不同地标硬配
 *   C 四至拟合：RANSAC 剔离群、内点最小二乘精修；点数不足 / 方向反 / 无法对齐均拒绝
 *   D 流水线（注入假 askVision / lookupPlace）：成功、无地标、格式坏、上游报错、匹配不足
 */
import { describe, it, expect } from 'vitest'
import {
  parseLocateJson,
  pickPoiMatch,
  fitBoundsFromPoints,
  recognizeAndLocate,
  buildLocatePrompt,
  MAX_LANDMARKS
} from '../src/utils/overlayLocate.js'

// 模拟真值变换（与常州实测一致）：lng = a*x + b, lat = c*y + e
const TRUTH = { a: 0.0003, b: 119.8248, c: -0.000129, e: 31.876 }
const truthAt = (x, y) => ({ lng: TRUTH.a * x + TRUTH.b, lat: TRUTH.c * y + TRUTH.e })

describe('A. parseLocateJson', () => {
  it('A1 0~1000 刻度 + markdown 围栏 + 前后说明文字也能解析', () => {
    const text = '好的，结果如下：\n```json\n{"city":"常州市","landmarks":[{"name":"常州北站","kind":"车站","x":434,"y":166,"confidence":0.9},{"name":"中华恐龙园","kind":"景点","x":588,"y":394,"confidence":0.85}]}\n```\n以上。'
    const r = parseLocateJson(text)
    expect(r.error).toBe('')
    expect(r.city).toBe('常州市')
    expect(r.landmarks.length).toBe(2)
    expect(r.landmarks[0].name).toBe('常州北站')
    expect(r.landmarks[0].x).toBe(434)
    expect(r.landmarks[0].y).toBe(166)
  })

  it('A2 0~1 刻度自动换算成 0~1000（提示词说 0~1 时模型可能真按 0~1 输出）', () => {
    const r = parseLocateJson('{"landmarks":[{"name":"常州站","x":0.496,"y":0.691}]}')
    expect(r.landmarks[0].x).toBeCloseTo(496, 3)
    expect(r.landmarks[0].y).toBeCloseTo(691, 3)
  })

  it('A3 同名只留第一条（按可信度排序）；过短名/非数字坐标被过滤；超 30 截断', () => {
    const list = [
      { name: '常州', x: 300, y: 300, confidence: 0.8 }, // 2 字可保留
      { name: '站', x: 400, y: 400, confidence: 0.9 }, // 1 字过滤
      { name: '常州北站', x: 434, y: 166, confidence: 0.9 },
      { name: '常州北站', x: 100, y: 100, confidence: 0.4 }, // 重复
      { name: '坏坐标', x: 'abc', y: 100 }
    ]
    for (let i = 0; i < 40; i++) list.push({ name: `地标${i}号`, x: 10 + i, y: 20 + i, confidence: 0.5 })
    const r = parseLocateJson(JSON.stringify({ landmarks: list }))
    expect(r.error).toBe('')
    expect(r.landmarks.length).toBe(30)
    const names = r.landmarks.map((l) => l.name)
    expect(names.filter((n) => n === '常州北站').length).toBe(1)
    expect(names).not.toContain('站')
    expect(names).not.toContain('坏坐标')
    expect(r.landmarks[0].name).toBe('常州北站') // confidence 最高排第一
  })

  it('A3b 模型偶发坏 JSON（数字后多引号 / 全角引号 / 尾随逗号）也能容错解析', () => {
    // 2026-12-31 实测真实输出片段："x":493","point":701,"y":701
    const r = parseLocateJson('{"city":"常州市","landmarks":[{"name":"常州站","kind":"交通","x":493\",\"point\":701,\"y\":701,\"confidence\":0.9},]}')
    expect(r.error).toBe('')
    expect(r.landmarks.length).toBe(1)
    expect(r.landmarks[0].x).toBe(493)
    expect(r.landmarks[0].y).toBe(701)
    // 全角引号
    const r2 = parseLocateJson('{“city”:“常州市”,“landmarks”:[{“name”:“常州北站”,“x”:433,“y”:171}]}')
    expect(r2.error).toBe('')
    expect(r2.landmarks[0].name).toBe('常州北站')
  })

  it('A3c 前后有含 } 的说明文字时只抠第一个配对完整的 JSON 对象', () => {
    const r = parseLocateJson('结果：{"city":"常州市","landmarks":[{"name":"常州站","x":493,"y":701}]} 说明：花括号 { 不算 } 结束。')
    expect(r.error).toBe('')
    expect(r.landmarks[0].name).toBe('常州站')
  })

  it('A4 空内容 / 非 JSON / 无 landmarks 都不抛错', () => {
    expect(parseLocateJson('').error).toContain('未返回内容')
    expect(parseLocateJson('我不知道').error).toContain('JSON')
    const r = parseLocateJson('{"city":"常州市","landmarks":[]}')
    expect(r.error).toBe('')
    expect(r.landmarks).toEqual([])
  })
})

describe('B. pickPoiMatch', () => {
  it('B1 精确同名优先于包含匹配', () => {
    const pois = [
      { name: '常州新北万达广场', lng: 119.97, lat: 31.82 },
      { name: '万达广场', lng: 119.9, lat: 31.8 }
    ]
    expect(pickPoiMatch('万达广场', pois).name).toBe('万达广场')
  })

  it('B2 地图搜索带分店后缀也能匹配（吾悦广场 ↔ 吾悦广场(常州钟楼店)）', () => {
    const pois = [{ name: '吾悦广场(常州钟楼店)', lng: 119.9, lat: 31.79 }]
    expect(pickPoiMatch('吾悦广场', pois).name).toBe('吾悦广场(常州钟楼店)')
  })

  it('B3 不含关系的名字不硬配（宁缺毋滥，交给 RANSAC 判离群）', () => {
    const pois = [{ name: '常州万象城', lng: 119.9, lat: 31.8 }]
    expect(pickPoiMatch('万达广场', pois)).toBeNull()
    expect(pickPoiMatch('', pois)).toBeNull()
    expect(pickPoiMatch('万达广场', null)).toBeNull()
  })
})

describe('C. fitBoundsFromPoints（RANSAC + 精修）', () => {
  // 8 个内点（带 ±2 单位噪声）+ 3 个错配点
  const inliersBase = [
    [120, 130], [430, 170], [590, 400], [500, 520], [490, 700],
    [480, 790], [370, 680], [310, 640]
  ]
  const pts = inliersBase.map(([x, y], i) => ({ name: `内点${i}`, x: x + (i % 3 === 0 ? 1.5 : -1), y: y + (i % 2 ? 1.5 : -1.5), ...truthAt(x, y) }))
  const outliers = [
    { name: '错配1', x: 900, y: 100, ...truthAt(150, 850) },
    { name: '错配2', x: 100, y: 900, ...truthAt(880, 60) },
    { name: '错配3', x: 600, y: 600, ...truthAt(200, 200) }
  ]
  const all = [...pts, ...outliers]

  it('C1 找出全部内点并剔除离群，四至与真值一致', () => {
    const r = fitBoundsFromPoints(all)
    expect(r.ok).toBe(true)
    expect(r.inliers.length).toBe(8)
    expect(r.outliers.length).toBe(3)
    expect(r.outliers.map((o) => o.name).sort()).toEqual(['错配1', '错配2', '错配3'])
    expect(r.bounds.north).toBeCloseTo(TRUTH.e, 2)
    expect(r.bounds.south).toBeCloseTo(TRUTH.e + TRUTH.c * 1000, 2)
    expect(r.bounds.west).toBeCloseTo(TRUTH.b, 2)
    expect(r.bounds.east).toBeCloseTo(TRUTH.b + TRUTH.a * 1000, 2)
    expect(r.residualMeters).toBeLessThan(80)
  })

  it('C2 少于 3 个点 ⇒ insufficient', () => {
    const r = fitBoundsFromPoints(pts.slice(0, 2))
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('insufficient')
    expect(r.message).toContain('至少需 3 个')
  })

  it('C3 x 全挤在一起（无经度跨度）⇒ 拒绝', () => {
    const r = fitBoundsFromPoints([
      { name: 'a', x: 500, y: 100, ...truthAt(500, 100) },
      { name: 'b', x: 501, y: 500, ...truthAt(501, 500) },
      { name: 'c', x: 502, y: 900, ...truthAt(502, 900) }
    ])
    expect(r.ok).toBe(false)
  })

  it('C4 坐标全是随机乱配 ⇒ 无一致变换，拒绝（不返回垃圾四至）', () => {
    const r = fitBoundsFromPoints([
      { name: 'a', x: 100, y: 100, lng: 116.4, lat: 39.9 },
      { name: 'b', x: 900, y: 200, lng: 121.5, lat: 31.2 },
      { name: 'c', x: 200, y: 900, lng: 120.1, lat: 30.2 },
      { name: 'd', x: 500, y: 500, lng: 113.2, lat: 23.1 }
    ])
    expect(r.ok).toBe(false)
    expect(['no_consistent', 'insufficient']).toContain(r.reason)
  })
})

describe('D. recognizeAndLocate（注入假上游）', () => {
  const names = ['常州北站', '中华恐龙园', '常州站', '天宁禅寺', '东坡公园', '紫荆公园']
  const norm = [
    [434, 166], [588, 394], [496, 691], [481, 767], [509, 823], [605, 644]
  ]
  const visionPayload = JSON.stringify({
    city: '常州市',
    landmarks: names.map((n, i) => ({ name: n, kind: '地标', x: norm[i][0], y: norm[i][1], confidence: 0.9 }))
  })
  const fakeVision = async () => ({ content: visionPayload, model: 'fake-vision', usage: { prompt_tokens: 1500, completion_tokens: 700, total_tokens: 2200 } })
  const fakeLookup = async (name) => {
    const i = names.indexOf(name)
    if (i < 0) return null
    return { ...truthAt(norm[i][0], norm[i][1]), matchedName: name, source: 'poi' }
  }

  it('D1 正常链路：5+ 个地标一致 ⇒ ok，返回四至/内点/残差/token 用量', async () => {
    const r = await recognizeAndLocate({ buffer: Buffer.from('fake-png'), mime: 'image/png' }, { askVision: fakeVision, lookupPlace: fakeLookup })
    expect(r.ok).toBe(true)
    expect(r.city).toBe('常州市')
    expect(r.inliers.length).toBe(6)
    expect(r.outliers.length).toBe(0)
    expect(r.bounds.north).toBeCloseTo(TRUTH.e, 1)
    expect(r.bounds.west).toBeCloseTo(TRUTH.b, 1)
    expect(r.usage.total_tokens).toBe(2200)
    expect(r.total).toBe(6)
    expect(r.matchedCount).toBe(6)
  })

  it('D2 有一处错配（同名异地）⇒ 被 RANSAC 判离群，不影响四至', async () => {
    const lookup = async (name) => {
      if (name === '东坡公园') return { lng: 120.9, lat: 31.1, matchedName: '东坡公园(外地)', source: 'poi' }
      return fakeLookup(name)
    }
    const r = await recognizeAndLocate({ buffer: Buffer.from('x'), mime: 'image/png' }, { askVision: fakeVision, lookupPlace: lookup })
    expect(r.ok).toBe(true)
    expect(r.inliers.length).toBe(5)
    expect(r.outliers.map((o) => o.name)).toContain('东坡公园')
  })

  it('D3 模型没认出地标（如透明热力图）⇒ NO_LANDMARKS 并提示改用四角坐标/手柄', async () => {
    const v = async () => ({ content: '{"city":"常州市","landmarks":[]}', usage: { total_tokens: 900 } })
    const r = await recognizeAndLocate({ buffer: Buffer.from('x'), mime: 'image/png' }, { askVision: v, lookupPlace: fakeLookup })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('NO_LANDMARKS')
    expect(r.message).toContain('四角坐标')
    expect(r.usage.total_tokens).toBe(900)
  })

  it('D4 模型返回非 JSON ⇒ BAD_AI_OUTPUT；上游抛错 ⇒ UPSTREAM', async () => {
    const bad = await recognizeAndLocate({ buffer: Buffer.from('x'), mime: 'image/png' }, { askVision: async () => ({ content: '抱歉我看不清' }), lookupPlace: fakeLookup })
    expect(bad.ok).toBe(false)
    expect(bad.code).toBe('BAD_AI_OUTPUT')
    const up = await recognizeAndLocate({ buffer: Buffer.from('x'), mime: 'image/png' }, { askVision: async () => { throw new Error('AI 服务暂时不可用（503）') }, lookupPlace: fakeLookup })
    expect(up.ok).toBe(false)
    expect(up.code).toBe('UPSTREAM')
    expect(up.message).toContain('503')
  })

  it('D5 高德只查到 2 个地标 ⇒ INSUFFICIENT（不硬凑）', async () => {
    const lookup = async (name) => (name === '常州北站' || name === '常州站' ? fakeLookup(name) : null)
    const r = await recognizeAndLocate({ buffer: Buffer.from('x'), mime: 'image/png' }, { askVision: fakeVision, lookupPlace: lookup })
    expect(r.ok).toBe(false)
    expect(r.code).toBe('INSUFFICIENT')
    expect(r.matchedCount).toBe(2)
    expect(r.unresolved.length).toBe(4)
  })

  it('D6 最多只拿 MAX_LANDMARKS 个地标去查高德（控 QPS / 耗时）', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ name: `地标${i}号`, kind: '', x: i * 30 + 10, y: 100 + i * 20, confidence: 0.9 }))
    const v = async () => ({ content: JSON.stringify({ city: '常州市', landmarks: many }) })
    let calls = 0
    const lookup = async (name) => { calls++; return fakeLookup(name) }
    const r = await recognizeAndLocate({ buffer: Buffer.from('x'), mime: 'image/png', cityHint: '常州市' }, { askVision: v, lookupPlace: lookup })
    expect(calls).toBe(MAX_LANDMARKS)
    expect(r.total).toBe(25)
    expect(r.ok).toBe(false) // 假 lookup 对不存在的名字返回 null ⇒ 0 匹配
  })

  it('D7 提示词要求 0~1000 坐标与只输出 JSON', () => {
    const p = buildLocatePrompt('常州市')
    expect(p).toContain('0~1000')
    expect(p).toContain('只输出 JSON')
    expect(p).toContain('常州市')
  })
})
