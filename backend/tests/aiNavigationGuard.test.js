/**
 * AI 功能导航守卫 —— v1.13.443（2026-12-02）/ v1.13.449 加固
 *
 * 背景：AI 助手的 20 个工具 + systemPrompt 只覆盖「地图操作 + 数据查询」，
 *   门店体检 / 候选点位 / 智能选址 / 城市洞察 / 商圈洞察 / 销售预测 / 品牌管理 /
 *   基础数据 / 数据同步 9 项已开发功能完全没有入口。
 *
 * 修法：单一工具 navigate_to_feature（不新增 9 个，避免每次 prompt 计费翻几倍）。
 *
 * 🔴 本守卫钉住四件事：
 *   ① 前后端两份白名单逐项一致（防只改一边）
 *   ② 工具定义 / 执行 case / 描述文字三处齐全（防「模型会调、前端没实现」的假按钮）
 *   ③ ⛔ 不依赖 window.__navigateToData 那类没人注册的假钩子；
 *      admin 功能靠既有路由守卫，不用 AI 自行放行。
 *   ④ v1.13.449：compare_stores / store_ranking 两处历史假动作也走真实 router，
 *      并且 DataView 真消费对应 pending（防「跳过去了但弹窗没开」）。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { tools, serverSideTools, NAVIGATE_FEATURE_PATHS as BE_PATHS } from '../src/ai/tools.js'
import { executeTool, getActionDescription, NAVIGATE_FEATURE_PATHS as FE_PATHS } from '../../frontend/src/utils/aiExecutor.js'
import { matchFaq, listFaqs } from '../../frontend/src/utils/faqMatch.js'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '../..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

// Node 测试环境没有 window；浏览器里 window === globalThis，pending 由 DataView 消费。
if (typeof globalThis.window === 'undefined') globalThis.window = {}
beforeEach(() => {
  window.__pendingCompareStores = null
  window.__pendingStoreRanking = null
})

describe('A. 前后端白名单必须逐项一致', () => {
  it('9 项页面名 → 路由一一对应', () => {
    expect(Object.keys(BE_PATHS).sort()).toEqual(Object.keys(FE_PATHS).sort())
    for (const [name, route] of Object.entries(BE_PATHS)) {
      expect(FE_PATHS[name], `${name} 两端路由不一致`).toBe(route)
    }
    expect(Object.keys(FE_PATHS).length).toBe(9)
  })

  it('路由值都落在 router/index.js 里（防拼错路径跳 404）', () => {
    const routerSrc = read('frontend/src/router/index.js')
    for (const [name, route] of Object.entries(FE_PATHS)) {
      const tail = route.split('/').filter(Boolean).pop()
      expect(routerSrc, `「${name}」的路由 ${route} 不在路由表里`).toContain(`path: '${tail}'`)
    }
  })

  it('Frozen 防止运行时被改', () => {
    expect(Object.isFrozen(BE_PATHS)).toBe(true)
    expect(Object.isFrozen(FE_PATHS)).toBe(true)
  })
})

describe('B. 工具定义 / 执行 / 描述三处齐全', () => {
  const navTool = tools.find(t => t.function.name === 'navigate_to_feature')

  it('工具已注册、且仅此一个新增工具', () => {
    expect(navTool).toBeTruthy()
    expect(tools.filter(t => t.function.name === 'navigate_to_feature').length).toBe(1)
    expect(tools.length).toBe(22) // 原 20 + navigate_to_feature + open_store_smartsteps（v1.13.499）
  })

  it('参数用 enum 收口，模型不能传任意路径', () => {
    const p = navTool.function.parameters
    expect(p.required).toEqual(['feature'])
    expect(p.properties.feature.enum).toEqual(Object.keys(BE_PATHS))
  })

  it('⛔ 不进服务端执行列表（纯前端导航，不读库不扣费）', () => {
    expect(serverSideTools).not.toContain('navigate_to_feature')
  })

  it('systemPrompt 里有工具说明，且明确「只导航不扣配额」', () => {
    const aiSrc = read('backend/src/routes/ai.js')
    expect(aiSrc).toContain('navigate_to_feature')
    expect(aiSrc).toMatch(/只导航、不扣配额/)
  })

  it('描述文字在对话框里有中文，不裸显 tool name', () => {
    const d = getActionDescription('navigate_to_feature', { feature: '门店体检' })
    expect(d).toContain('门店体检')
    expect(d).not.toBe('navigate_to_feature')
  })

  it('执行器源码里三处导航都走 ctx.router.push，⛔ 全文件无假钩子', () => {
    const src = read('frontend/src/utils/aiExecutor.js')
    expect(src).toMatch(/ctx\.router\.push\(path\)/)
    expect(src).toMatch(/ctx\.router\.push\(DATA_VIEW_PATH\)/)
    // v1.13.449：历史遗留两处已清，全文件不许再出现假钩子
    expect(src).not.toMatch(/__navigateToData|__pendingStoreCompare/)
    // 负样本自检：防正则写错变成假绿
    expect(/__navigateToData|__pendingStoreCompare/.test('window.__navigateToData()')).toBe(true)
    expect(/__navigateToData|__pendingStoreCompare/.test('window.__pendingStoreCompare(a)')).toBe(true)
  })

  it('MapView 把真实 router 传进执行 ctx', () => {
    const src = read('frontend/src/views/MapView.vue')
    const block = src.slice(src.indexOf('const handleAiExecute'), src.indexOf('const handleAiExecute') + 1200)
    expect(block).toMatch(/router,/)
  })
})

describe('C. 执行行为', () => {
  const router = { push: (p) => { router.last = p } }

  it('传页面名 → 调用真实路由并回中文消息', async () => {
    router.last = null
    const r = await executeTool('navigate_to_feature', { feature: '商圈洞察' }, { router })
    expect(r.success).toBe(true)
    expect(router.last).toBe('/district-insight')
    expect(r.message).toContain('商圈洞察')
  })

  it('未知页面 → 明确失败，不跳任何路由', async () => {
    router.last = null
    const r = await executeTool('navigate_to_feature', { feature: '不存在的页面' }, { router })
    expect(r.success).toBe(false)
    expect(router.last).toBe(null)
  })

  it('无 router 的环境 → 失败而非静默假装成功', async () => {
    const r = await executeTool('navigate_to_feature', { feature: '候选点位' }, {})
    expect(r.success).toBe(false)
    expect(r.message).toContain('无法跳转')
  })

  it('🔴 admin 页面仍交给路由守卫：工具只负责 push，不自行判权', async () => {
    // 若工具自己放行 admin，会绕过 requiresAdmin；这里断言它不读 userStore/role。
    const src = read('frontend/src/utils/aiExecutor.js')
    const start = src.indexOf("case 'navigate_to_feature'")
    const end = src.indexOf('default:', start)
    const block = src.slice(start, end)
    expect(block).not.toMatch(/isAdmin|role ===|userStore/)
  })
})

describe('D. FAQ 与工具不互相打架', () => {
  it('「问入口」走 FAQ（零 token），「带我去」才走工具', () => {
    // FAQ 侧：疑问形态命中本机指引
    expect(matchFaq('商圈洞察在哪看')?.id).toBe('district-insight')
    expect(matchFaq('智能选址入口在哪')?.id).toBe('site-select')
    // 工具提示词侧：明确要求「只是问在哪」时不要跳走
    const aiSrc = read('backend/src/routes/ai.js')
    expect(aiSrc).toMatch(/优先按操作指引回答/)
    // 真指令（带动作意图）不被 FAQ 误伤，交给 AI 决定是否调工具
    expect(matchFaq('帮我打开商圈洞察')).toBeNull()
  })

  it('9 项功能都有 FAQ 兜底（快捷问句列表 >= 15）', () => {
    const ids = listFaqs().map(f => f.id)
    for (const id of ['store-checkup', 'candidates', 'site-select', 'city-insight',
      'district-insight', 'sales-forecast', 'brand-icons', 'base-data', 'data-sync']) {
      expect(ids, `缺 ${id} 的 FAQ`).toContain(id)
    }
  })
})

describe('E. 历史两处假动作已真跳转（v1.13.449）', () => {
  const router = { last: null, push(p) { this.last = p } }
  const markerStore = {
    markers: [
      { id: 11, name: '吴泾宝龙广场店', address: '上海闵行' },
      { id: 22, name: '成都世茂广场店', address: '成都锦江' },
      { id: 33, name: '徐家汇店', address: '上海徐汇' }
    ]
  }
  const ctx = () => ({ router, markerStore })

  it('compare_stores：匹配门店 → 写 pending → router.push(/data)', async () => {
    router.last = null
    const r = await executeTool('compare_stores', { store_keywords: ['吴泾', '成都'], radius: 3 }, ctx())
    expect(r.success).toBe(true)
    expect(router.last).toBe('/data')
    expect(window.__pendingCompareStores).toEqual({ storeIds: [11, 22], radius: 3 })
    expect(r.message).toContain('数据管理页')
  })

  it('store_ranking：写 pending(radius) → router.push(/data)', async () => {
    router.last = null
    const r = await executeTool('store_ranking', { radius: 4 }, ctx())
    expect(r.success).toBe(true)
    expect(router.last).toBe('/data')
    expect(window.__pendingStoreRanking).toEqual({ radius: 4 })
    expect(r.message).toContain('数据管理页')
  })

  it('门店不足 / 无 router → 失败，⛔ 不写 pending 留脏状态', async () => {
    const r1 = await executeTool('compare_stores', { store_keywords: ['吴泾'] }, ctx())
    expect(r1.success).toBe(false)
    const r2 = await executeTool('compare_stores', { store_keywords: ['吴泾', '成都'] }, { markerStore })
    const r3 = await executeTool('store_ranking', { radius: 2 }, {})
    expect(r2.success).toBe(false)
    expect(r3.success).toBe(false)
    expect(r2.message).toContain('无法跳转')
    expect(window.__pendingCompareStores).toBe(null)
    expect(window.__pendingStoreRanking).toBe(null)
  })

  it('DataView 真消费 pending，且 /data 路由存在（不是跳到 404）', () => {
    const dv = read('frontend/src/views/DataView.vue')
    expect(dv).toMatch(/window\.__pendingCompareStores/)
    expect(dv).toMatch(/window\.__pendingStoreRanking/)
    const r = read('frontend/src/router/index.js')
    expect(r).toMatch(/path: 'data'/)
  })
})
