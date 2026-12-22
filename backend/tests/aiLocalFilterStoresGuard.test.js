/**
 * AI 助手「筛选门店 P1」本机直达守卫 —— v1.13.502（2026-12-22）
 *
 * 覆盖四类本地筛选（零豆包调用、零 AI 额度、不查库、不扣配额、不耗高德）：
 *   A. 我的门店：城市 / 区县 / 门店类型 / 门店分类 / 关键词（品牌或名称）→ filter_markers
 *   B. 竞品门店 → filter_competitors；品牌门店 → filter_brand_stores；购物中心（含星级）→ filter_shopping_centers
 *   C. 问法 / 统计 / 对比 / 其它动作 / 并列多条件 ⇒ 一律 null，仍走 FAQ / AI（宁可漏拦不误伤）
 *   D. AiAssistant 在 fetch('/api/ai/chat') 之前拦截并 emit('execute', …) + return；解析器自身无网络请求
 *   E. 执行器：keyword 同时匹配品牌（本机「帮我显示大米先生的门店」按品牌/名称都能命中）；筛选条件逻辑不变
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  parseFilterStoresIntent,
  parseMapControlIntent,
  parsePurchaseSmartsteps
} from '../../frontend/src/utils/aiLocalIntent.js'
import { executeTool, getActionDescription } from '../../frontend/src/utils/aiExecutor.js'
import { matchFaq } from '../../frontend/src/utils/faqMatch.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '../..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

describe('A. 纯函数：我的门店筛选（城市 / 区县 / 类型 / 分类 / 关键词）', () => {
  it('正例：常见说法都解析成 filter_markers 条件', () => {
    const cases = [
      ['帮我显示大米先生的门店', { keyword: '大米先生' }],
      ['显示大米先生的门店', { keyword: '大米先生' }],
      ['只看上海的门店', { city: '上海' }],
      ['显示上海的已开业门店', { city: '上海', store_type: '已开业' }],
      ['显示北京的已开业门店', { city: '北京', store_type: '已开业' }],
      ['显示北京已开业门店', { city: '北京', store_type: '已开业' }],
      ['只看北京朝阳区的门店', { city: '北京', district: '朝阳区' }],
      ['显示朝阳区的门店', { district: '朝阳区' }],
      ['只看浦东新区的门店', { district: '浦东新区' }],
      ['只看商场店', { store_category: '商场店' }],
      ['只看上海的商场店', { city: '上海', store_category: '商场店' }],
      ['显示上海临街店', { city: '上海', store_category: '临街店' }],
      ['显示重点候选门店', { store_type: '重点候选' }],
      ['查看一般候选门店', { store_type: '一般候选' }],
      ['只看已开业门店', { store_type: '已开业' }],
      ['筛选出食其家的门店', { keyword: '食其家' }],
      ['查看上海闵行区已开业的社区店', { city: '上海', district: '闵行区', store_type: '已开业', store_category: '社区店' }],
      ['帮我看看上海的门店', { city: '上海' }],
      ['筛选上海的门店', { city: '上海' }],
      ['我想看上海已开业门店', { city: '上海', store_type: '已开业' }],
      ['显示上海市的重点候选门店', { city: '上海', store_type: '重点候选' }],
      ['只想看上海门店', { city: '上海' }],
      ['只看优事的门店', { keyword: '优事' }],
      ['帮我显示浦江绿地乐和城店', { keyword: '浦江绿地乐和城' }],
      ['看看和府捞面的门店', { keyword: '和府捞面' }],
      ['只看上海的门店，谢谢', { city: '上海' }],
      ['只看上海的门店吧', { city: '上海' }]
    ]
    for (const [text, expected] of cases) {
      expect(parseFilterStoresIntent(text), text).toEqual({ name: 'filter_markers', args: expected })
    }
  })
})

describe('B. 纯函数：竞品 / 品牌门店 / 购物中心筛选', () => {
  it('竞品门店 → filter_competitors', () => {
    expect(parseFilterStoresIntent('显示大米先生的竞品门店')).toEqual({ name: 'filter_competitors', args: { keyword: '大米先生' } })
    expect(parseFilterStoresIntent('只看上海的竞品')).toEqual({ name: 'filter_competitors', args: { city: '上海' } })
    expect(parseFilterStoresIntent('显示上海的竞品门店')).toEqual({ name: 'filter_competitors', args: { city: '上海' } })
  })

  it('品牌门店 → filter_brand_stores', () => {
    expect(parseFilterStoresIntent('显示星巴克的品牌门店')).toEqual({ name: 'filter_brand_stores', args: { keyword: '星巴克' } })
    expect(parseFilterStoresIntent('显示上海的品牌门店')).toEqual({ name: 'filter_brand_stores', args: { city: '上海' } })
  })

  it('购物中心 → filter_shopping_centers（含星级）', () => {
    expect(parseFilterStoresIntent('显示上海购物中心')).toEqual({ name: 'filter_shopping_centers', args: { city: '上海' } })
    expect(parseFilterStoresIntent('显示上海的购物中心')).toEqual({ name: 'filter_shopping_centers', args: { city: '上海' } })
    expect(parseFilterStoresIntent('显示4星以上购物中心')).toEqual({ name: 'filter_shopping_centers', args: { min_stars: 4 } })
    expect(parseFilterStoresIntent('显示3星以上购物中心')).toEqual({ name: 'filter_shopping_centers', args: { min_stars: 3 } })
    expect(parseFilterStoresIntent('显示五星购物中心')).toEqual({ name: 'filter_shopping_centers', args: { min_stars: 5 } })
  })
})

describe('C. 纯函数：负例不误伤（仍走 FAQ / AI）', () => {
  it('问法 / 统计 / 对比 / 无法单值表达的并列条件 ⇒ null', () => {
    const neg = [
      '怎么筛选大米先生的门店', '如何显示北京的门店', '显示上海门店吗？', '为什么看不到上海的门店',
      '对比星巴克国贸店和望京店的人口', '上海有几家门店', '上海有多少门店', '显示上海的门店数量',
      '显示上海和北京的门店', '显示大米先生和星巴克的门店', '显示上海的已开业门店的竞品对比',
      '显示候选门店', '只看上海优惠的门店'
    ]
    for (const c of neg) {
      expect(parseFilterStoresIntent(c), c).toBeNull()
    }
  })

  it('其它动作（打开/定位/热力图/清除/购买/图层）⇒ null，与 P0 / 购买解析器互不抢', () => {
    for (const c of [
      '帮我打开大米先生的门店', '定位到上海', '开启热力图', '清除所有筛选条件',
      '显示全部门店', '显示所有门店', '我的门店', '门店列表', '显示竞品门店并开启热力图',
      '去销售预测', '打开门店体检', '隐藏竞品门店图层', '帮我看看', '显示', '',
      '我想购买吴泾宝龙广场店的联通人口'
    ]) {
      expect(parseFilterStoresIntent(c), c).toBeNull()
    }
    // 分工：P0 / 购买 / FAQ 各自负责的句仍由原入口处理
    expect(parseMapControlIntent('清除所有筛选条件')).toEqual({ name: 'clear_filters', args: {} })
    expect(parsePurchaseSmartsteps('我想购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parseFilterStoresIntent('帮我显示大米先生的门店')).not.toBeNull()
    // FAQ 里没有任何筛选类条目抢走这些指令
    expect(matchFaq('帮我显示大米先生的门店')).toBeNull()
    expect(matchFaq('只看上海的门店')).toBeNull()
  })
})

describe('D. AiAssistant：在 /api/ai/chat 之前本机拦截并 emit 执行', () => {
  it('parseFilterStoresIntent 位于 fetch 之前，命中后 emit + return；解析器无网络请求', () => {
    const src = read('frontend/src/components/AiAssistant.vue')
    expect(src).toMatch(/import \{[^}]*parseFilterStoresIntent[^}]*\} from '@\/utils\/aiLocalIntent'/)
    const start = src.indexOf('async function sendMessage')
    const end = src.indexOf("fetch('/api/ai/chat'", start)
    const beforeFetch = src.slice(start, end)
    expect(beforeFetch).toMatch(/parseFilterStoresIntent\(text\)/)
    expect(beforeFetch).toMatch(/if \(filterIntent\) \{[\s\S]*?emit\('execute', filterIntent\)[\s\S]*?return\s*\n\s*\}/)
    // 顺序：购买 → 地图 P0 → 筛选门店
    expect(beforeFetch.indexOf('parsePurchaseSmartsteps(text)')).toBeLessThan(beforeFetch.indexOf('parseMapControlIntent(text)'))
    expect(beforeFetch.indexOf('parseMapControlIntent(text)')).toBeLessThan(beforeFetch.indexOf('parseFilterStoresIntent(text)'))
    const intentSrc = read('frontend/src/utils/aiLocalIntent.js')
    const fnStart = intentSrc.indexOf('export function parseFilterStoresIntent')
    expect(fnStart).toBeGreaterThan(0)
    expect(intentSrc.slice(fnStart)).not.toMatch(/fetch\s*\(|XMLHttpRequest/)
  })
})

describe('E. 执行器：筛选逻辑与 keyword 品牌兜底', () => {
  const makeCtx = () => {
    const markers = [
      { id: 1, name: '浦江绿地乐和城店', brand: '优事', city: '上海市', district: '闵行区', store_type: '重点候选', store_category: '社区店', address: '闵行区某路' },
      { id: 2, name: '北京一号店', brand: '优事', city: '北京市', district: '朝阳区', store_type: '已开业', store_category: '商场店', address: '朝阳区某路' },
      { id: 3, name: '大米先生徐汇店', brand: '', city: '上海市', district: '徐汇区', store_type: '已开业', store_category: '临街店', address: '徐汇区某路' }
    ]
    const competitors = [
      { id: 11, name: '大米先生人民广场店', brand: '大米先生', city: '上海市', district: '黄浦区', address: '黄浦区某路' },
      { id: 12, name: '食其家徐家汇店', brand: '食其家', city: '上海市', district: '徐汇区', address: '徐汇区某路' }
    ]
    const brandStores = [
      { id: 21, name: '星巴克国贸店', brand: '星巴克', city: '北京市', address: '国贸' },
      { id: 22, name: '星巴克望京店', brand: '星巴克', city: '北京市', address: '望京' }
    ]
    const centers = [
      { id: 31, name: '上海环球港', city: '上海', stars: 5 },
      { id: 32, name: '某社区商场', city: '上海', stars: 3 }
    ]
    const ctx = {
      markerStore: { markers, setVisibleIds: (ids) => { ctx.markerVisible = ids } },
      competitorStore: { activeCompetitors: competitors, setVisibleIds: (ids) => { ctx.compVisible = ids } },
      brandStoreStore: { brandStores, setVisibleIds: (ids) => { ctx.brandVisible = ids } },
      shoppingCenterStore: { shoppingCenters: centers, setVisibleIds: (ids) => { ctx.centerVisible = ids } },
      showBusinessLayer: { value: false },
      showCompetitorLayer: { value: false },
      showBrandStoreLayer: { value: false },
      showShoppingCenterLayer: { value: false }
    }
    return ctx
  }

  it('filter_markers：keyword 同时匹配 name / brand / address', async () => {
    const ctx = makeCtx()
    let r = await executeTool('filter_markers', { keyword: '大米先生' }, ctx)
    expect(r.success).toBe(true)
    expect(ctx.markerVisible).toEqual([3])
    expect(ctx.showBusinessLayer.value).toBe(true)

    r = await executeTool('filter_markers', { keyword: '优事' }, ctx)
    expect(ctx.markerVisible).toEqual([1, 2])
    expect(r.message).toContain('2 家')
  })

  it('filter_markers：city / district / store_type / store_category 组合筛选', async () => {
    const ctx = makeCtx()
    await executeTool('filter_markers', { city: '上海', store_type: '已开业' }, ctx)
    expect(ctx.markerVisible).toEqual([3])
    await executeTool('filter_markers', { district: '朝阳区' }, ctx)
    expect(ctx.markerVisible).toEqual([2])
    await executeTool('filter_markers', { store_category: '商场店' }, ctx)
    expect(ctx.markerVisible).toEqual([2])
    // 无匹配 ⇒ [?] 空数组（显示 0 家），⛔ 不能是 undefined（那会变回「显示全部」）
    await executeTool('filter_markers', { keyword: '不存在的品牌' }, ctx)
    expect(ctx.markerVisible).toEqual([])
  })

  it('filter_competitors / filter_brand_stores / filter_shopping_centers', async () => {
    const ctx = makeCtx()
    await executeTool('filter_competitors', { keyword: '大米先生' }, ctx)
    expect(ctx.compVisible).toEqual([11])
    expect(ctx.showCompetitorLayer.value).toBe(true)

    await executeTool('filter_brand_stores', { keyword: '星巴克' }, ctx)
    expect(ctx.brandVisible).toEqual([21, 22])
    expect(ctx.showBrandStoreLayer.value).toBe(true)

    await executeTool('filter_shopping_centers', { city: '上海', min_stars: 4 }, ctx)
    expect(ctx.centerVisible).toEqual([31])
    expect(ctx.showShoppingCenterLayer.value).toBe(true)
  })

  it('中文操作描述：筛选条件拼写完整', () => {
    expect(getActionDescription('filter_markers', { city: '上海', store_type: '已开业' })).toBe('筛选我的门店（城市：上海，类型：已开业）')
    expect(getActionDescription('filter_markers', { keyword: '大米先生' })).toBe('筛选我的门店（关键词：大米先生）')
    expect(getActionDescription('filter_competitors', { city: '上海' })).toBe('筛选竞品门店（城市：上海）')
    expect(getActionDescription('filter_brand_stores', { keyword: '星巴克' })).toBe('筛选品牌门店（关键词：星巴克）')
    expect(getActionDescription('filter_shopping_centers', { city: '上海', min_stars: 4 })).toBe('筛选购物中心（城市：上海，最低4星）')
  })
})
