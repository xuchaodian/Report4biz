/**
 * AI 助手「定位城市 P1」本机直达守卫 —— v1.13.503（2026-12-22）
 *
 * 覆盖：
 *   A. 纯函数：定位到上海 / 跳转到北京 / 切换到上海 / 去上海 / 上海地图 等 ⇒ locate_city（location=城市）
 *   B. 负例：问法 / 统计 / 门店筛选 / 其它动作 / 我的位置 / 区县 / 购买 / P0 指令 ⇒ null（仍走 FAQ / AI）
 *   C. 分工：P0 / 筛选 / 购买 / FAQ 与定位解析器互不抢
 *   D. AiAssistant：在 /api/ai/chat 之前拦截（购买 → 地图 P0 → 定位 → 筛选门店）并 emit + return；解析器无网络请求
 *   E. 执行器：内置城市中心坐标纯本机 setView（不 fetch）；区县等表外地点回退 nominatim 地理编码
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  parseLocateCityIntent,
  parseFilterStoresIntent,
  parseMapControlIntent,
  parsePurchaseSmartsteps
} from '../../frontend/src/utils/aiLocalIntent.js'
import { executeTool, getActionDescription } from '../../frontend/src/utils/aiExecutor.js'
import { CITY_CENTERS, lookupCityCenter } from '../../frontend/src/utils/cityCenters.js'
import { matchFaq } from '../../frontend/src/utils/faqMatch.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '../..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

describe('A. 纯函数：定位类正例都解析成 locate_city', () => {
  it('定位/跳转/移动/切换/前往/去/到 + 城市', () => {
    const cases = [
      ['定位到上海', '上海'],
      ['定位上海', '上海'],
      ['帮我定位到上海', '上海'],
      ['请帮我定位到上海', '上海'],
      ['麻烦定位到上海', '上海'],
      ['我想定位到上海', '上海'],
      ['我要定位到北京', '北京'],
      ['把地图定位到上海', '上海'],
      ['将地图移动到上海', '上海'],
      ['地图跳转到北京', '北京'],
      ['跳转到北京', '北京'],
      ['跳到北京', '北京'],
      ['跳转至上海', '上海'],
      ['移动到上海', '上海'],
      ['移到上海', '上海'],
      ['切换到上海', '上海'],
      ['切换到北京', '北京'],
      ['转到上海', '上海'],
      ['前往上海', '上海'],
      ['去上海', '上海'],
      ['到上海', '上海'],
      ['定位到上海市', '上海市'],
      ['定位到北京朝阳区', '北京朝阳区'],
      ['定位到上海市浦东新区', '上海市浦东新区'],
      ['定位到北京朝阳区三里屯', '北京朝阳区三里屯'],
      ['定位到上海！', '上海'],
      ['定位一下上海', '上海'],
      ['定位到苏州吧', '苏州'],
      ['定位到昆山市', '昆山市'],
      ['定位到义乌', '义乌']
    ]
    for (const [text, loc] of cases) {
      expect(parseLocateCityIntent(text), text).toEqual({ name: 'locate_city', args: { location: loc } })
    }
  })

  it('显示/查看/打开 + 城市 + 地图/视图，或无动词的「上海地图」', () => {
    const cases = [
      ['显示上海地图', '上海'],
      ['显示上海的地图', '上海'],
      ['打开上海地图', '上海'],
      ['打开上海的地图', '上海'],
      ['查看上海地图', '上海'],
      ['看看上海地图', '上海'],
      ['帮我显示上海地图', '上海'],
      ['请帮我看看北京地图', '北京'],
      ['上海地图', '上海'],
      ['上海的视图', '上海']
    ]
    for (const [text, loc] of cases) {
      expect(parseLocateCityIntent(text), text).toEqual({ name: 'locate_city', args: { location: loc } })
    }
  })
})

describe('B. 纯函数：负例不误伤（仍走 FAQ / AI / 各自批次）', () => {
  it('问法 / 失败 / 统计 / 我的位置 / 区县 / 其它动作 ⇒ null', () => {
    const neg = [
      '怎么定位到上海', '如何定位到上海', '怎样跳转到北京', '定位到上海吗', '是否能定位到上海',
      '能否定位到上海', '定位到上海失败', '为什么定位不到上海', '定位到哪', '定位到上海的时刻',
      '上海有几家门店', '上海有多少门店', '显示上海的门店', '只看上海的门店', '帮我显示大米先生的门店',
      '显示上海的购物中心', '显示上海的品牌门店', '显示上海的竞品门店', '帮我打开大米先生的门店',
      '打开门店体检', '去销售预测', '打开销售预测', '定位到我的位置', '定位到当前位置', '定位到门店',
      '定位到浦东新区', '定位到上海门店', '定位到上海附近', '我想购买吴泾宝龙广场店的联通人口',
      '清除所有筛选条件', '开启热力图', '隐藏竞品门店图层', '上海天气', '去上海出差', '去上海旅游',
      '对比上海和北京的人口', '查看上海', '打开上海', '上海', '帮我看看', '显示', '',
      '查找上海的餐厅', '去上海吃火锅', '显示上海地图吗', '上海地图怎么打开'
    ]
    for (const c of neg) {
      expect(parseLocateCityIntent(c), c).toBeNull()
    }
  })
})

describe('C. 分工：与 P0 / 筛选 / 购买 / FAQ 互不抢', () => {
  it('定位句不被筛选解析器当关键词；筛选句不被定位解析器抢走', () => {
    expect(parseFilterStoresIntent('定位到上海')).toBeNull()
    expect(parseMapControlIntent('定位到上海')).toBeNull()
    expect(parsePurchaseSmartsteps('定位到上海')).toBeNull()
    expect(matchFaq('定位到上海')).toBeNull()

    expect(parseFilterStoresIntent('帮我显示大米先生的门店')).toEqual({ name: 'filter_markers', args: { keyword: '大米先生' } })
    expect(parseLocateCityIntent('帮我显示大米先生的门店')).toBeNull()
    expect(parseMapControlIntent('清除所有筛选条件')).toEqual({ name: 'clear_filters', args: {} })
    expect(parseLocateCityIntent('清除所有筛选条件')).toBeNull()
    expect(parsePurchaseSmartsteps('我想购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parseLocateCityIntent('我想购买吴泾宝龙广场店的联通人口')).toBeNull()
  })

  it('「去上海」「上海地图」虽会被筛选解析器误当关键词，但定位解析器优先命中', () => {
    expect(parseLocateCityIntent('去上海')).toEqual({ name: 'locate_city', args: { location: '上海' } })
    expect(parseLocateCityIntent('上海地图')).toEqual({ name: 'locate_city', args: { location: '上海' } })
  })
})

describe('D. AiAssistant：在 /api/ai/chat 之前本机拦截并 emit 执行', () => {
  it('parseLocateCityIntent 位于 fetch 之前，顺序 购买 → 地图 P0 → 定位 → 筛选；命中后 emit + return', () => {
    const src = read('frontend/src/components/AiAssistant.vue')
    expect(src).toMatch(/import \{[^}]*parseLocateCityIntent[^}]*\} from '@\/utils\/aiLocalIntent'/)
    const start = src.indexOf('async function sendMessage')
    const end = src.indexOf("fetch('/api/ai/chat'", start)
    const beforeFetch = src.slice(start, end)
    expect(beforeFetch).toMatch(/parseLocateCityIntent\(text\)/)
    expect(beforeFetch).toMatch(/if \(locateIntent\) \{[\s\S]*?emit\('execute', locateIntent\)[\s\S]*?return\s*\n\s*\}/)
    expect(beforeFetch.indexOf('parsePurchaseSmartsteps(text)')).toBeLessThan(beforeFetch.indexOf('parseMapControlIntent(text)'))
    expect(beforeFetch.indexOf('parseMapControlIntent(text)')).toBeLessThan(beforeFetch.indexOf('parseLocateCityIntent(text)'))
    expect(beforeFetch.indexOf('parseLocateCityIntent(text)')).toBeLessThan(beforeFetch.indexOf('parseFilterStoresIntent(text)'))
    const intentSrc = read('frontend/src/utils/aiLocalIntent.js')
    const fnStart = intentSrc.indexOf('export function parseLocateCityIntent')
    expect(fnStart).toBeGreaterThan(0)
    expect(intentSrc.slice(fnStart)).not.toMatch(/fetch\s*\(|XMLHttpRequest/)
  })
})

describe('E. 执行器：内置城市中心纯本机定位，表外地点回退地理编码', () => {
  it('内置城市表覆盖上海等主要城市，查询容忍「市」后缀', () => {
    expect(CITY_CENTERS['上海']).toEqual([31.2304, 121.4737])
    expect(lookupCityCenter('上海')).toEqual([31.2304, 121.4737])
    expect(lookupCityCenter('上海市')).toEqual([31.2304, 121.4737])
    expect(lookupCityCenter('北京朝阳区')).toBeNull()
  })

  it('locate_city 命中内置城市 ⇒ map.setView(center, 11)，零网络请求', async () => {
    const origFetch = globalThis.fetch
    let fetched = []
    globalThis.fetch = async (url) => { fetched.push(String(url)); throw new Error('should not fetch') }
    try {
      let view = null
      let bounds = null
      const ctx = { map: { setView: (c, z) => { view = [c, z] }, fitBounds: (b) => { bounds = b } } }
      const r = await executeTool('locate_city', { location: '上海' }, ctx)
      expect(r.success).toBe(true)
      expect(r.message).toContain('上海')
      expect(view).toEqual([[31.2304, 121.4737], 11])
      expect(bounds).toBeNull()
      expect(fetched).toEqual([])

      view = null
      const r2 = await executeTool('locate_city', { location: '上海市' }, ctx)
      expect(r2.success).toBe(true)
      expect(view).toEqual([[31.2304, 121.4737], 11])
      expect(fetched).toEqual([])
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('表外地点（区县）仍回退 nominatim 地理编码并 fitBounds', async () => {
    const origFetch = globalThis.fetch
    let fetched = []
    globalThis.fetch = async (url) => {
      fetched.push(String(url))
      return {
        json: async () => [{ lat: '39.92', lon: '116.44', boundingbox: ['39.8', '40.1', '116.2', '116.6'] }]
      }
    }
    try {
      let bounds = null
      let view = null
      const ctx = { map: { setView: (c, z) => { view = [c, z] }, fitBounds: (b) => { bounds = b } } }
      const r = await executeTool('locate_city', { location: '北京朝阳区' }, ctx)
      expect(r.success).toBe(true)
      expect(fetched.length).toBe(1)
      expect(fetched[0]).toContain('nominatim.openstreetmap.org')
      expect(fetched[0]).toContain(encodeURIComponent('北京朝阳区'))
      expect(bounds).toEqual([[39.8, 116.2], [40.1, 116.6]])
      expect(view).toBeNull()
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('地理编码请求异常 / 无结果 ⇒ 失败返回而不是抛错', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = async () => { throw new Error('network down') }
    try {
      const ctx = { map: { setView: () => {}, fitBounds: () => {} } }
      const r = await executeTool('locate_city', { location: '北京朝阳区' }, ctx)
      expect(r.success).toBe(false)
      expect(r.message).toContain('定位失败')
    } finally {
      globalThis.fetch = origFetch
    }
    globalThis.fetch = async () => ({ json: async () => [] })
    try {
      const ctx = { map: { setView: () => {}, fitBounds: () => {} } }
      const r = await executeTool('locate_city', { location: '北京朝阳区' }, ctx)
      expect(r.success).toBe(false)
      expect(r.message).toContain('未找到')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('中文操作描述保持「定位到：上海」', () => {
    expect(getActionDescription('locate_city', { location: '上海' })).toBe('定位到：上海')
  })
})
