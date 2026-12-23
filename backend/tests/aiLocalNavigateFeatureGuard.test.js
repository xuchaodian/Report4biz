/**
 * AI 助手「打开功能页 P1」本机直达守卫 —— v1.13.504（2026-12-23）
 *
 * 覆盖：
 *   A. 纯函数：打开/进入/去/带我去 + 9 个页面名（含别名）⇒ navigate_to_feature（feature=标准页名）
 *   B. 负例：问法 / 失败 / 名词短语 / 表外页面 / 其它动作 ⇒ null（仍走 FAQ / AI）
 *   C. 分工：与 FAQ / 购买 / P0 / 定位 / 筛选解析器互不抢
 *   D. AiAssistant：在 /api/ai/chat 之前拦截（FAQ → 打开功能页 → 购买 → P0 → 定位 → 筛选）并 emit + return
 *   E. 执行器：navigate_to_feature 走真实 ctx.router.push，未知页面明确失败，中文描述不裸显工具名
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  parseNavigateFeatureIntent,
  parseLocateCityIntent,
  parseFilterStoresIntent,
  parseMapControlIntent,
  parsePurchaseSmartsteps
} from '../../frontend/src/utils/aiLocalIntent.js'
import {
  executeTool,
  getActionDescription,
  NAVIGATE_FEATURE_PATHS
} from '../../frontend/src/utils/aiExecutor.js'
import { matchFaq } from '../../frontend/src/utils/faqMatch.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '../..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

const nav = (feature) => ({ name: 'navigate_to_feature', args: { feature } })

describe('A. 纯函数：打开功能页正例都解析成 navigate_to_feature', () => {
  it('9 个标准页面名都可「打开X」直达', () => {
    const expected = ['门店体检', '候选点位', '智能选址', '城市洞察', '商圈洞察', '销售预测', '品牌管理', '基础数据', '数据同步']
    expect(Object.keys(NAVIGATE_FEATURE_PATHS)).toEqual(expected)
    for (const feature of expected) {
      expect(parseNavigateFeatureIntent(`打开${feature}`), feature).toEqual(nav(feature))
    }
  })

  it('「打开门店体检」及各种前缀 / 动词 / 后缀 / 别名的说法', () => {
    const cases = [
      ['打开门店体检', '门店体检'],
      ['帮我打开门店体检', '门店体检'],
      ['请帮我打开一下门店体检页面', '门店体检'],
      ['打开门店体检的页面', '门店体检'],
      ['进入门店体检', '门店体检'],
      ['带我去门店体检', '门店体检'],
      ['去门店体检吧', '门店体检'],
      ['打开门店体检入口', '门店体检'],
      ['打开体检', '门店体检'],
      ['打开功能页：门店体检', '门店体检'],
      ['打开门店体检！', '门店体检'],
      ['打开候选点位', '候选点位'],
      ['去候选点位页面', '候选点位'],
      ['打开候选门店', '候选点位'],
      ['打开智能选址', '智能选址'],
      ['进入AI选址', '智能选址'],
      ['跳转到智能选址', '智能选址'],
      ['进入城市洞察', '城市洞察'],
      ['打开商圈洞察', '商圈洞察'],
      ['打开销售预测', '销售预测'],
      ['去销售预测', '销售预测'],
      ['我要打开销售预测', '销售预测'],
      ['打开销售预测页面吧', '销售预测'],
      ['查看销售预测', '销售预测'],
      ['打开开店测算', '销售预测'],
      ['打开品牌管理', '品牌管理'],
      ['前往品牌管理页面', '品牌管理'],
      ['打开设置图标', '品牌管理'],
      ['打开基础数据', '基础数据'],
      ['进入数据同步页面', '数据同步'],
      ['进入集团同步', '数据同步']
    ]
    for (const [text, feature] of cases) {
      expect(parseNavigateFeatureIntent(text), text).toEqual(nav(feature))
    }
  })
})

describe('B. 纯函数：负例不误伤（仍走 FAQ / AI / 各自批次）', () => {
  it('问法 / 失败 / 权限 / 名词短语 / 表外页面 / 其它动作 ⇒ null', () => {
    const neg = [
      '怎么打开门店体检', '如何进入销售预测', '销售预测怎么用', '打开基础数据吗',
      '门店体检在哪', '门店体检入口在哪', '打开门店体检吗', '打开门店体检页面吗',
      '打开门店体检失败', '打不开门店体检', '没有权限打开门店体检', '打开门店体检并导出',
      '门店体检', '销售预测', '城市洞察页面', '帮我做门店体检',
      '打开大米先生的门店', '打开地图', '打开数据', '打开', '去', '再打开门店体检',
      '帮我显示大米先生的门店', '只看上海的门店', '定位到上海', '去上海', '上海地图',
      '清除所有筛选条件', '开启热力图', '打开热力图', '打开聚合', '打开购物中心图层',
      '我想购买吴泾宝龙广场店的联通人口', ''
    ]
    for (const c of neg) {
      expect(parseNavigateFeatureIntent(c), c).toBeNull()
    }
  })
})

describe('C. 分工：与 FAQ / 购买 / P0 / 定位 / 筛选互不抢', () => {
  it('打开功能页不被其它本机解析器抢走', () => {
    const featurePhrases = [
      '打开门店体检', '去销售预测', '打开品牌管理', '进入数据同步页面',
      '打开基础数据', '打开城市洞察', '打开商圈洞察', '打开智能选址', '打开候选点位'
    ]
    for (const t of featurePhrases) {
      expect(parseNavigateFeatureIntent(t), t).not.toBeNull()
      expect(parseLocateCityIntent(t), t).toBeNull()
      expect(parseFilterStoresIntent(t), t).toBeNull()
      expect(parseMapControlIntent(t), t).toBeNull()
      expect(parsePurchaseSmartsteps(t), t).toBeNull()
    }
  })

  it('问入口的 FAQ 句仍由 FAQ 接住、导航解析器返回 null', () => {
    const faqQuestions = [
      '怎么给门店做体检？', '怎么打开门店体检', '门店体检入口在哪',
      '候选点位在哪看？', '智能选址入口在哪？', '城市洞察在哪看？',
      '商圈洞察在哪看？', '销售预测在哪看？', '设置图标在哪？',
      '基础数据在哪上传？', '数据同步在哪？'
    ]
    for (const t of faqQuestions) {
      expect(matchFaq(t), t).not.toBeNull()
      expect(parseNavigateFeatureIntent(t), t).toBeNull()
    }
  })

  it('其它批次命中句不被导航解析器吞掉', () => {
    expect(parseNavigateFeatureIntent('清除所有筛选条件')).toBeNull()
    expect(parseMapControlIntent('清除所有筛选条件')).toEqual({ name: 'clear_filters', args: {} })
    expect(parseNavigateFeatureIntent('定位到上海')).toBeNull()
    expect(parseLocateCityIntent('定位到上海')).toEqual({ name: 'locate_city', args: { location: '上海' } })
    expect(parseNavigateFeatureIntent('帮我显示大米先生的门店')).toBeNull()
    expect(parseFilterStoresIntent('帮我显示大米先生的门店')).toEqual({ name: 'filter_markers', args: { keyword: '大米先生' } })
    expect(parseNavigateFeatureIntent('我想购买吴泾宝龙广场店的联通人口')).toBeNull()
    expect(parsePurchaseSmartsteps('我想购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
  })
})

describe('D. AiAssistant：在 /api/ai/chat 之前本机拦截并 emit 执行', () => {
  it('parseNavigateFeatureIntent 位于 fetch 之前，顺序 FAQ → 打开功能页 → 购买 → P0 → 定位 → 筛选；命中后 emit + return', () => {
    const src = read('frontend/src/components/AiAssistant.vue')
    expect(src).toMatch(/import \{[^}]*parseNavigateFeatureIntent[^}]*\} from '@\/utils\/aiLocalIntent'/)
    const start = src.indexOf('async function sendMessage')
    const end = src.indexOf("fetch('/api/ai/chat'", start)
    const beforeFetch = src.slice(start, end)
    expect(beforeFetch).toMatch(/parseNavigateFeatureIntent\(text\)/)
    expect(beforeFetch).toMatch(/if \(navIntent\) \{[\s\S]*?emit\('execute', navIntent\)[\s\S]*?return\s*\n\s*\}/)
    expect(beforeFetch.indexOf('matchFaq(text')).toBeLessThan(beforeFetch.indexOf('parseNavigateFeatureIntent(text)'))
    expect(beforeFetch.indexOf('parseNavigateFeatureIntent(text)')).toBeLessThan(beforeFetch.indexOf('parsePurchaseSmartsteps(text)'))
    expect(beforeFetch.indexOf('parsePurchaseSmartsteps(text)')).toBeLessThan(beforeFetch.indexOf('parseMapControlIntent(text)'))
    expect(beforeFetch.indexOf('parseMapControlIntent(text)')).toBeLessThan(beforeFetch.indexOf('parseLocateCityIntent(text)'))
    expect(beforeFetch.indexOf('parseLocateCityIntent(text)')).toBeLessThan(beforeFetch.indexOf('parseFilterStoresIntent(text)'))
    const intentSrc = read('frontend/src/utils/aiLocalIntent.js')
    const fnStart = intentSrc.indexOf('export function parseNavigateFeatureIntent')
    expect(fnStart).toBeGreaterThan(0)
    expect(intentSrc.slice(fnStart)).not.toMatch(/fetch\s*\(|XMLHttpRequest/)
  })
})

describe('E. 执行器：打开功能页走真实 router.push，中文描述不裸显工具名', () => {
  it('「门店体检」→ /store-checkup 并返回中文消息', async () => {
    const router = { push: (p) => { router.last = p } }
    router.last = null
    const r = await executeTool('navigate_to_feature', { feature: '门店体检' }, { router })
    expect(r.success).toBe(true)
    expect(router.last).toBe('/store-checkup')
    expect(r.message).toContain('门店体检')
  })

  it('9 个页面均跳转白名单路径；未知页面明确失败、不跳路由', async () => {
    const router = { push: (p) => { router.last = p } }
    for (const [feature, p] of Object.entries(NAVIGATE_FEATURE_PATHS)) {
      router.last = null
      const r = await executeTool('navigate_to_feature', { feature }, { router })
      expect(r.success, feature).toBe(true)
      expect(router.last, feature).toBe(p)
    }
    router.last = null
    const bad = await executeTool('navigate_to_feature', { feature: '不存在' }, { router })
    expect(bad.success).toBe(false)
    expect(router.last).toBeNull()
  })

  it('中文操作描述为「打开功能页：门店体检」', () => {
    expect(getActionDescription('navigate_to_feature', { feature: '门店体检' })).toBe('打开功能页：门店体检')
  })
})
