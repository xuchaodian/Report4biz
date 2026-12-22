/**
 * AI 助手「购买某店联通人口」修复守卫 —— v1.13.499（2026-12-22）
 *
 * 现场问题：
 *   在 AI 助手输入「我想购买XX店的联通人口」后，模型调了 filter_markers(keyword=XX店)
 *   ⇒ 地图只剩这一家店（其他门店被隐藏），且没有「联通人口数据」弹窗（工具里根本没有购买入口）。
 *
 * 本批修法（本守卫钉死）：
 *   A. 本机意图直达：parsePurchaseSmartsteps 命中购买指令 ⇒ 直接 emit open_store_smartsteps，
 *      ⛔ 不发 /api/ai/chat（零豆包调用、零 AI 额度）；疑问句不被误拦。
 *   B. 新前端工具 open_store_smartsteps：只定位 + 调 ctx.openStoreSmartsteps(store.id, {locate:true})，
 *      ⛔ 不调用 setVisibleIds / 筛选（其他门店不能被隐藏）。
 *   C. MapView.openStoreSmartsteps 支持 opts.locate ⇒ map.flyTo；handleAiExecute 把函数传进 ctx。
 *   D. 工具定义 + systemPrompt 明确购买走 open_store_smartsteps、filter_markers 仅用于筛选。
 *
 * v1.13.500（2026-12-22）放宽问法：
 *   「我怎么购买XX店的联通人口」「如何购买XX店的联通人口」「帮我购买…」「给我买…」「购买一下…」
 *   等请求/方式问法也走本机直达（零豆包）；但问价/问次数/条件询问/故障类
 *   （多少钱/几次/吗/可以吗/是否/失败/报错…）仍返回 null 交给 FAQ / AI；「一下」不得混入门店关键词。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { tools, serverSideTools } from '../src/ai/tools.js'
import { executeTool, getActionDescription } from '../../frontend/src/utils/aiExecutor.js'
import { parsePurchaseSmartsteps } from '../../frontend/src/utils/aiLocalIntent.js'
import { matchFaq } from '../../frontend/src/utils/faqMatch.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '../..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

if (typeof globalThis.window === 'undefined') globalThis.window = {}
beforeEach(() => {
  delete globalThis.window.openStoreSmartsteps
})

describe('A. 本机购买意图解析（零豆包调用）', () => {
  it('正例：常见「购买XX店的联通人口」问法都取出门店关键词', () => {
    expect(parsePurchaseSmartsteps('我想购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('帮我购买吴泾宝龙广场店联通人口数据')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('我要买星巴克国贸店的联通人口次数')).toBe('星巴克国贸店')
    expect(parsePurchaseSmartsteps('购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('我想买吴泾宝龙广场店的联通人口！')).toBe('吴泾宝龙广场店')
  })

  it('正例(v1.13.500)：怎么/如何/帮我/给我/替我/能不能帮我/购买一下 也本机直达，且关键词不带「一下」', () => {
    expect(parsePurchaseSmartsteps('我怎么购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('我怎么购买吴泾宝龙广场店的联通人口？')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('我该怎么购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('怎么购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('如何购买吴泾宝龙广场店的联通人口？')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('怎样购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('在哪购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('给我买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('替我购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('请帮我购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('能不能帮我购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('可以帮我购买吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('购买一下吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('帮我买一下吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('帮我开通吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
    expect(parsePurchaseSmartsteps('如何开通吴泾宝龙广场店的联通人口')).toBe('吴泾宝龙广场店')
  })

  it('负例：问价/问次数/条件询问/故障类/其它动作绝不被误拦（交给 FAQ / AI）', () => {
    expect(parsePurchaseSmartsteps('我想购买吴泾宝龙广场店的联通人口多少钱')).toBeNull()
    expect(parsePurchaseSmartsteps('我想购买吴泾宝龙广场店的联通人口多少钱？')).toBeNull()
    expect(parsePurchaseSmartsteps('可以帮我购买吴泾宝龙广场店的联通人口吗')).toBeNull()
    expect(parsePurchaseSmartsteps('能不能帮我购买吴泾宝龙广场店的联通人口吗')).toBeNull()
    expect(parsePurchaseSmartsteps('可不可以帮我购买吴泾宝龙广场店的联通人口')).toBeNull()
    expect(parsePurchaseSmartsteps('是否帮我购买吴泾宝龙广场店的联通人口')).toBeNull()
    expect(parsePurchaseSmartsteps('购买吴泾宝龙广场店的联通人口失败')).toBeNull()
    expect(parsePurchaseSmartsteps('为什么买不了吴泾宝龙广场店的联通人口')).toBeNull()
    expect(parsePurchaseSmartsteps('吴泾宝龙广场店的联通人口在哪买')).toBeNull()
    expect(parsePurchaseSmartsteps('吴泾宝龙广场店的联通人口怎么买')).toBeNull()
    expect(parsePurchaseSmartsteps('怎么购买联通人口')).toBeNull()
    expect(parsePurchaseSmartsteps('我想购买联通人口')).toBeNull()
    expect(parsePurchaseSmartsteps('对比门店A和门店B的联通人口')).toBeNull()
    expect(parsePurchaseSmartsteps('显示北京的已开业门店')).toBeNull()
    expect(parsePurchaseSmartsteps('')).toBeNull()
    expect(matchFaq('我想购买吴泾宝龙广场店的联通人口')).toBeNull()
  })

  it('AiAssistant 在调用 /api/ai/chat 之前先走本机拦截并直接 emit 执行', () => {
    const src = read('frontend/src/components/AiAssistant.vue')
    const start = src.indexOf('async function sendMessage')
    const end = src.indexOf("fetch('/api/ai/chat'", start)
    const beforeFetch = src.slice(start, end)
    expect(src).toMatch(/import \{[^}]*parsePurchaseSmartsteps[^}]*\} from '@\/utils\/aiLocalIntent'/)
    expect(beforeFetch).toMatch(/parsePurchaseSmartsteps\(text\)/)
    expect(beforeFetch).toMatch(/name:\s*'open_store_smartsteps'/)
    expect(beforeFetch).toMatch(/emit\('execute', toolCall\)/)
    // 拦截分支必须 return，不得落到后面的 loading/fetch
    expect(beforeFetch).toMatch(/if \(purchaseKeyword\) \{[\s\S]*?emit\('execute', toolCall\)[\s\S]*?return\s*\n\s*\}/)
  })
})

describe('B. 新工具定义与系统提示（模型变体问法也走对）', () => {
  it('open_store_smartsteps 已注册、参数必填 store_keyword、纯前端工具', () => {
    const tool = tools.find(t => t.function.name === 'open_store_smartsteps')
    expect(tool).toBeTruthy()
    expect(tool.function.parameters.required).toEqual(['store_keyword'])
    expect(tool.function.parameters.properties.store_keyword.type).toBe('string')
    expect(serverSideTools).not.toContain('open_store_smartsteps')
    expect(tools.length).toBe(22)
    expect(tools.filter(t => t.function.name === 'open_store_smartsteps').length).toBe(1)
  })

  it('filter_markers 描述与 systemPrompt 都明确购买不要用它筛选', () => {
    const fm = tools.find(t => t.function.name === 'filter_markers')
    expect(fm.function.description).toContain('open_store_smartsteps')
    expect(fm.function.description).toMatch(/⛔ 不要用本工具/)
    const aiSrc = read('backend/src/routes/ai.js')
    expect(aiSrc).toContain('open_store_smartsteps')
    expect(aiSrc).toMatch(/只定位到该店并打开「联通人口数据」弹窗/)
    expect(aiSrc).toMatch(/勿用 filter_markers/)
  })

  it('执行器有中文操作描述（不裸显工具名）', () => {
    const d = getActionDescription('open_store_smartsteps', { store_keyword: '吴泾宝龙广场店' })
    expect(d).toContain('吴泾宝龙广场店')
    expect(d).toContain('联通人口数据弹窗')
  })
})

describe('C. 执行器：只跳转+弹窗，⛔ 不筛选', () => {
  const markerStore = {
    markers: [
      { id: 1, name: '吴泾宝龙广场店', address: '上海闵行', latitude: 31.05, longitude: 121.46 },
      { id: 2, name: '星巴克国贸店', address: '北京朝阳', latitude: 39.9, longitude: 116.46 }
    ],
    hiddenCalls: [],
    setVisibleIds(ids) { this.hiddenCalls.push(ids) }
  }

  it('命中门店 ⇒ 以 (id,{locate:true}) 打开弹窗，且不调用 setVisibleIds', async () => {
    const calls = []
    const r = await executeTool('open_store_smartsteps', { store_keyword: '吴泾宝龙' }, {
      markerStore,
      openStoreSmartsteps: (id, opts) => calls.push([id, opts])
    })
    expect(r.success).toBe(true)
    expect(calls).toEqual([[1, { locate: true }]])
    expect(markerStore.hiddenCalls).toEqual([])
    expect(r.message).toContain('吴泾宝龙广场店')
    expect(r.message).toContain('联通人口数据')
  })

  it('未找到 / 缺坐标 / 弹窗函数未就绪 ⇒ 失败且不打开弹窗', async () => {
    const calls = []
    const r1 = await executeTool('open_store_smartsteps', { store_keyword: '不存在店' }, {
      markerStore, openStoreSmartsteps: (...a) => calls.push(a)
    })
    expect(r1.success).toBe(false)
    expect(r1.message).toContain('未找到')
    const r2 = await executeTool('open_store_smartsteps', { store_keyword: '吴泾宝龙' }, { markerStore })
    expect(r2.success).toBe(false)
    expect(r2.message).toContain('未就绪')
    const r3 = await executeTool('open_store_smartsteps', { store_keyword: '吴泾宝龙' }, {
      markerStore: { markers: [{ id: 1, name: '吴泾宝龙广场店', latitude: null, longitude: null }] },
      openStoreSmartsteps: (...a) => calls.push(a)
    })
    expect(r3.success).toBe(false)
    expect(r3.message).toContain('缺少坐标')
    expect(calls).toEqual([])
    expect(markerStore.hiddenCalls).toEqual([])
  })

  it('源码守卫：open_store_smartsteps 分支内不得出现 setVisibleIds/filter 调用', () => {
    const src = read('frontend/src/utils/aiExecutor.js')
    const start = src.indexOf("case 'open_store_smartsteps': {")
    const end = src.indexOf('default:', start)
    expect(start).toBeGreaterThan(-1)
    const block = src.slice(start, end)
    expect(block).toContain('openDialog(store.id, { locate: true })')
    // ⛔ 不碰可见性（visibleIds/setVisibleIds），也不可以转去调 filter_markers
    expect(block).not.toMatch(/setVisibleIds|visibleIds|filter_markers/)
  })

  it('MapView：openStoreSmartsteps 支持 opts.locate 定位且函数体不筛选；ctx 已传入', () => {
    const src = read('frontend/src/views/MapView.vue')
    expect(src).toContain('const openStoreSmartsteps = (storeId, opts = {}) => {')
    const start = src.indexOf('const openStoreSmartsteps = (storeId, opts = {}) => {')
    const end = src.indexOf('// ====== 相似店', start)
    const body = src.slice(start, end > start ? end : start + 1500)
    expect(body).toMatch(/opts\.locate && map/)
    expect(body).toMatch(/map\.flyTo\(\[store\.latitude, store\.longitude\], 16/)
    expect(body).not.toMatch(/setVisibleIds/)
    const execStart = src.indexOf('const handleAiExecute = async')
    const execEnd = src.indexOf('// 在地图上显示POI标记', execStart)
    const execBlock = src.slice(execStart, execEnd > execStart ? execEnd : execStart + 3000)
    expect(execBlock).toContain('openStoreSmartsteps')
    // 失败结果不能被弹成绿色成功提示
    expect(execBlock).toMatch(/result\.success === false/)
  })
})
