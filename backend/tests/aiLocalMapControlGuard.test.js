/**
 * AI 助手「地图操作 P0」本机直达守卫 —— v1.13.501（2026-12-22）
 *
 * 覆盖三类固定枚举指令（零豆包调用、零 AI 额度、零成本）：
 *   A. 清除筛选 / 显示全部门店 → clear_filters
 *   B. 图层开关（我的/竞品/品牌/购物中心）→ toggle_layer
 *   C. 热力图/聚合 开·关、测距/测面积/画圆/清除绘制 → activate_tool（新增 args.enable 支持关闭）
 *
 * 钉死：
 *   1. 正例解析正确（含「帮我…」「把…关闭」与关闭热力图/聚合）；
 *   2. 带疑问词（怎么/如何/吗/是否…）与非固定枚举句（显示大米先生的门店等）一律 null，仍走 FAQ/AI；
 *   3. AiAssistant 在 fetch('/api/ai/chat') 之前拦截并 emit('execute', …) + return；
 *   4. 执行器带 enable=false 时能真正关闭已开启的热力图/聚合（原来只支持开启）。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { parseMapControlIntent, parsePurchaseSmartsteps } from '../../frontend/src/utils/aiLocalIntent.js'
import { executeTool, getActionDescription } from '../../frontend/src/utils/aiExecutor.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '../..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

describe('A. 纯函数：清除筛选 / 显示全部门店', () => {
  it('正例：常见清除筛选说法 → clear_filters', () => {
    const cases = [
      '清除所有筛选条件', '清除所有筛选', '清除筛选', '清空筛选条件',
      '取消筛选', '重置筛选', '帮我清除一下筛选',
      '显示全部门店', '显示所有门店', '查看全部门店', '帮我显示全部门店'
    ]
    for (const c of cases) {
      expect(parseMapControlIntent(c)).toEqual({ name: 'clear_filters', args: {} })
    }
  })
})

describe('B. 纯函数：图层开关', () => {
  it('正例：隐藏/显示 4 类图层（含「把」字句）', () => {
    expect(parseMapControlIntent('隐藏竞品门店图层')).toEqual({ name: 'toggle_layer', args: { layer: 'competitors', visible: false } })
    expect(parseMapControlIntent('关闭竞品门店')).toEqual({ name: 'toggle_layer', args: { layer: 'competitors', visible: false } })
    expect(parseMapControlIntent('把竞品图层关闭')).toEqual({ name: 'toggle_layer', args: { layer: 'competitors', visible: false } })
    expect(parseMapControlIntent('显示竞品图层')).toEqual({ name: 'toggle_layer', args: { layer: 'competitors', visible: true } })
    expect(parseMapControlIntent('打开我的门店')).toEqual({ name: 'toggle_layer', args: { layer: 'markers', visible: true } })
    expect(parseMapControlIntent('隐藏我的门店图层')).toEqual({ name: 'toggle_layer', args: { layer: 'markers', visible: false } })
    expect(parseMapControlIntent('把我的门店图层打开')).toEqual({ name: 'toggle_layer', args: { layer: 'markers', visible: true } })
    expect(parseMapControlIntent('显示品牌门店')).toEqual({ name: 'toggle_layer', args: { layer: 'brand_stores', visible: true } })
    expect(parseMapControlIntent('关闭品牌门店图层')).toEqual({ name: 'toggle_layer', args: { layer: 'brand_stores', visible: false } })
    expect(parseMapControlIntent('显示购物中心')).toEqual({ name: 'toggle_layer', args: { layer: 'shopping_centers', visible: true } })
    expect(parseMapControlIntent('打开购物中心图层')).toEqual({ name: 'toggle_layer', args: { layer: 'shopping_centers', visible: true } })
  })
})

describe('C. 纯函数：热力图 / 聚合 / 测绘工具', () => {
  it('正例：开启与关闭都返回 enable 标记', () => {
    expect(parseMapControlIntent('开启热力图')).toEqual({ name: 'activate_tool', args: { tool: 'heatmap', enable: true } })
    expect(parseMapControlIntent('打开热力图')).toEqual({ name: 'activate_tool', args: { tool: 'heatmap', enable: true } })
    expect(parseMapControlIntent('关闭热力图')).toEqual({ name: 'activate_tool', args: { tool: 'heatmap', enable: false } })
    expect(parseMapControlIntent('关掉热力图')).toEqual({ name: 'activate_tool', args: { tool: 'heatmap', enable: false } })
    expect(parseMapControlIntent('打开聚合')).toEqual({ name: 'activate_tool', args: { tool: 'cluster', enable: true } })
    expect(parseMapControlIntent('开启聚合显示')).toEqual({ name: 'activate_tool', args: { tool: 'cluster', enable: true } })
    expect(parseMapControlIntent('关闭聚合')).toEqual({ name: 'activate_tool', args: { tool: 'cluster', enable: false } })
    expect(parseMapControlIntent('关闭聚合显示')).toEqual({ name: 'activate_tool', args: { tool: 'cluster', enable: false } })
    expect(parseMapControlIntent('清除绘制')).toEqual({ name: 'activate_tool', args: { tool: 'clear' } })
    expect(parseMapControlIntent('清除所有绘制')).toEqual({ name: 'activate_tool', args: { tool: 'clear' } })
    expect(parseMapControlIntent('测量距离')).toEqual({ name: 'activate_tool', args: { tool: 'measure' } })
    expect(parseMapControlIntent('开始测距')).toEqual({ name: 'activate_tool', args: { tool: 'measure' } })
    expect(parseMapControlIntent('帮我测距')).toEqual({ name: 'activate_tool', args: { tool: 'measure' } })
    expect(parseMapControlIntent('测量面积')).toEqual({ name: 'activate_tool', args: { tool: 'area' } })
    expect(parseMapControlIntent('开始测面积')).toEqual({ name: 'activate_tool', args: { tool: 'area' } })
    expect(parseMapControlIntent('画圆')).toEqual({ name: 'activate_tool', args: { tool: 'circle' } })
    expect(parseMapControlIntent('绘制圆形')).toEqual({ name: 'activate_tool', args: { tool: 'circle' } })
  })
})

describe('D. 纯函数：负例不误伤（仍走 FAQ / AI）', () => {
  it('带疑问词 / 问方法不执行', () => {
    for (const c of ['怎么清除筛选', '如何开启热力图', '开启热力图吗', '热力图怎么开', '我该怎么关闭聚合', '为什么要清除筛选']) {
      expect(parseMapControlIntent(c)).toBeNull()
    }
  })
  it('非固定枚举的复杂句（筛选品牌/城市、打开功能页、定位城市、购买等）返回 null', () => {
    for (const c of [
      '显示大米先生的门店', '帮我显示大米先生的门店', '只看上海的门店', '显示北京的已开业门店',
      '对比门店A和门店B的联通人口', '打开门店体检', '去销售预测', '定位到上海',
      '隐藏', '显示', '图层', '把筛选清除了', '清除选中的门店', '显示所有竞品',
      '关闭竞品门店图层并显示购物中心', '我想购买吴泾宝龙广场店的联通人口', ''
    ]) {
      expect(parseMapControlIntent(c)).toBeNull()
    }
    // 购买句仍由购买解析器负责（两者互不抢）
    expect(parsePurchaseSmartsteps('我想购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
  })
})

describe('E. AiAssistant：在 /api/ai/chat 之前本机拦截并 emit 执行', () => {
  it('parseMapControlIntent 位于 fetch 之前，命中后 emit + return', () => {
    const src = read('frontend/src/components/AiAssistant.vue')
    expect(src).toContain("import { parsePurchaseSmartsteps, parseMapControlIntent } from '@/utils/aiLocalIntent'")
    const start = src.indexOf('async function sendMessage')
    const end = src.indexOf("fetch('/api/ai/chat'", start)
    const beforeFetch = src.slice(start, end)
    expect(beforeFetch).toMatch(/parseMapControlIntent\(text\)/)
    expect(beforeFetch).toMatch(/if \(mapIntent\) \{[\s\S]*?emit\('execute', mapIntent\)[\s\S]*?return\s*\n\s*\}/)
    // 本机解析器自身不得发任何网络请求
    const intentSrc = read('frontend/src/utils/aiLocalIntent.js')
    const fnStart = intentSrc.indexOf('export function parseMapControlIntent')
    const fnBody = intentSrc.slice(fnStart)
    expect(fnBody).not.toMatch(/fetch\s*\(|XMLHttpRequest/)
  })
})

describe('F. 执行器行为：enable=false 能关闭已开启的热力图/聚合', () => {
  const makeCtx = () => {
    const calls = []
    const ctx = {
      calls,
      showHeatmap: { value: false },
      showCluster: { value: false },
      toggleHeatmap: () => { calls.push('toggleHeatmap'); ctx.showHeatmap.value = !ctx.showHeatmap.value },
      toggleCluster: () => { calls.push('toggleCluster'); ctx.showCluster.value = !ctx.showCluster.value },
      clearDrawings: () => calls.push('clearDrawings'),
      setTool: (t) => calls.push(`setTool:${t}`)
    }
    return ctx
  }

  it('热力图：开→不再重复 toggle；关→只在已开时 toggle', async () => {
    const ctx = makeCtx()
    let r = await executeTool('activate_tool', { tool: 'heatmap', enable: true }, ctx)
    expect(ctx.showHeatmap.value).toBe(true)
    expect(r.message).toContain('已激活工具')
    await executeTool('activate_tool', { tool: 'heatmap', enable: true }, ctx) // 已开不重复
    expect(ctx.calls.filter(c => c === 'toggleHeatmap').length).toBe(1)
    r = await executeTool('activate_tool', { tool: 'heatmap', enable: false }, ctx)
    expect(ctx.showHeatmap.value).toBe(false)
    expect(r.message).toBe('已关闭热力图')
    await executeTool('activate_tool', { tool: 'heatmap', enable: false }, ctx) // 已关不重复
    expect(ctx.calls.filter(c => c === 'toggleHeatmap').length).toBe(2)
  })

  it('聚合：同样支持开启/关闭；测量/清除工具走原逻辑', async () => {
    const ctx = makeCtx()
    await executeTool('activate_tool', { tool: 'cluster', enable: true }, ctx)
    expect(ctx.showCluster.value).toBe(true)
    await executeTool('activate_tool', { tool: 'cluster', enable: false }, ctx)
    expect(ctx.showCluster.value).toBe(false)
    await executeTool('activate_tool', { tool: 'measure' }, ctx)
    await executeTool('activate_tool', { tool: 'clear' }, ctx)
    expect(ctx.calls).toContain('setTool:measure')
    expect(ctx.calls).toContain('clearDrawings')
  })

  it('clear_filters 调四个 store 的 clearFilters；toggle_layer 写对应 ref', async () => {
    const cleared = []
    const r = await executeTool('clear_filters', {}, {
      markerStore: { clearFilters: () => cleared.push('markers') },
      competitorStore: { clearFilters: () => cleared.push('competitors') },
      brandStoreStore: { clearFilters: () => cleared.push('brand_stores') },
      shoppingCenterStore: { clearFilters: () => cleared.push('shopping_centers') }
    })
    expect(r.success).toBe(true)
    expect(cleared.sort()).toEqual(['brand_stores', 'competitors', 'markers', 'shopping_centers'])

    const showCompetitorLayer = { value: true }
    const showShoppingCenterLayer = { value: false }
    const r1 = await executeTool('toggle_layer', { layer: 'competitors', visible: false }, { showCompetitorLayer })
    expect(showCompetitorLayer.value).toBe(false)
    expect(r1.message).toContain('已隐藏')
    const r2 = await executeTool('toggle_layer', { layer: 'shopping_centers', visible: true }, { showShoppingCenterLayer })
    expect(showShoppingCenterLayer.value).toBe(true)
    expect(r2.message).toContain('已显示')
  })

  it('中文操作描述：开启/关闭 热力图 文案不同', () => {
    expect(getActionDescription('activate_tool', { tool: 'heatmap', enable: true })).toBe('激活工具：热力图')
    expect(getActionDescription('activate_tool', { tool: 'heatmap', enable: false })).toBe('关闭热力图')
    expect(getActionDescription('toggle_layer', { layer: 'competitors', visible: false })).toBe('隐藏 竞品门店 图层')
    expect(getActionDescription('clear_filters', {})).toBe('清除所有筛选条件')
  })
})
