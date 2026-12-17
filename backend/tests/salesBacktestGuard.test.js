/**
 * 销售预测 · 投后回测守卫（v1.13.493 / I7）
 *
 * 钉住五类「改完不报错、但数字会说谎」的错法：
 *   A. 回测不剔除目标店 / 不复用预测核心 ⇒ 自己预测自己（泄漏）或两套链路分叉；
 *   B. 非 admin 越权读别人销售、admin 拿到门店金额/明细；
 *   C. 空样本 / 无效百分比直接显示 0 或 NaN；
 *   D. 前端漏掉「回算（非真实预测留痕）」声明、缺空态引导、缺图表释放/竞态保护；
 *   E. ECharts 未按需注册 ScatterChart/AriaComponent（静默不画）。
 *
 * ⚠️ 断言前必须剥注释（解释性注释里写着旧写法/字样会假红）。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')

function stripComments(src) {
  let out = ''
  let i = 0
  let state = 'code'
  const isJs = (v) => v === "'" || v === '"' || v === '`'
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (isJs(c)) { state = c === "'" ? 'single' : c === '"' ? 'double' : 'template'; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } i++; continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i += 2; continue } i++; continue }
    out += c
    if (c === '\\') { out += n || ''; i += 2; continue }
    if (state === 'single' && c === "'") state = 'code'
    else if (state === 'double' && c === '"') state = 'code'
    else if (state === 'template' && c === '`') state = 'code'
    i++
  }
  return out.replace(/<!--[\s\S]*?-->/g, '')
}

function auditRoute(raw) {
  const problems = []
  const bad = (code, msg) => problems.push(`${code}: ${msg}`)
  const v = stripComments(raw)

  if (!/async function predictCore\(db, opts\)/.test(v)) bad('A1', '未抽出共用预测核心 predictCore')
  const coreCalls = v.match(/await predictCore\(db,\s*\{/g) || []
  if (coreCalls.length !== 2) bad('A2', `predictCore 应被 /predict 与 /backtest 各调用 1 次（当前 ${coreCalls.length}）`)
  const bt = v.slice(v.indexOf("router.get('/backtest'"))
  if (!/excludeStoreId:\s*t\.store\.id/.test(bt)) bad('A3', '回测未把目标店 id 作为 excludeStoreId 传入（自身泄漏）')
  if (!/withPoints:\s*false/.test(bt)) bad('A3b', '回测未关闭点位环境（每家店会多发高德请求）')
  if (!/year:\s*t\.actual\.year/.test(bt)) bad('A3c', '回测未按实际年度作为年份特征')
  const pred = v.slice(v.indexOf("router.post('/predict'"), v.indexOf("router.get('/backtest'"))
  if (!/excludeStoreId:\s*null/.test(pred)) bad('A4', '在线候选预测应保持 excludeStoreId=null（不改变在线口径）')
  if (!/getReferenceStores\(db,\s*userId,\s*isAdmin,\s*excludeStoreId\)/.test(v)) bad('A5', '预测核心未把 excludeStoreId 传给参照池')
  if (!/buildTrainingSet\(db,\s*userId,\s*isAdmin,\s*excludeStoreId,\s*replayOpts\)/.test(v)) bad('A5b', '预测核心未把 excludeStoreId 传给训练集')
  if (!/function getReferenceStores\(db, userId, isAdmin, excludeStoreId = null\)/.test(v)) bad('A5c', 'getReferenceStores 未接收 excludeStoreId')
  if (!/function buildTrainingSet\(db, userId, isAdmin, excludeStoreId = null, opts = \{\}\)/.test(v)) bad('A5d', 'buildTrainingSet 未接收 excludeStoreId')
  if (!/\+\s*\(excludeStoreId != null \? '_x' \+ excludeStoreId : ''\)/.test(v)) bad('A6', 'L3 缓存 key 未含剔除目标店，样本数相同的店会复用模型（泄漏）')
  if (!/router\.get\('\/backtest',\s*authenticate,\s*requireVip/.test(v)) bad('B1', '/backtest 未挂 VIP 门禁')
  if (!/if \(isAdmin\) out = toAdminBacktest\(out\)/.test(v)) bad('B2', 'admin 回测结果未收窄（会泄露金额/明细）')
  if (!/WHERE user_id = \?/.test(bt)) bad('B3', '回测未按 user_id 过滤销售行（非 admin 可能读到他人数据）')
  if (!/function backtestFingerprint/.test(v) || !/MAX\(updated_at\)/.test(v)) bad('C1', '回测缓存指纹未含 updated_at（改数据仍命中旧缓存）')
  if (!/const BACKTEST_TTL = 10 \* 60 \* 1000/.test(v)) bad('C2', '回测缓存 TTL 不是 10 分钟')
  if (!/req\.query\.refresh === '1'/.test(v)) bad('C3', '缺刷新重算参数')
  if (!/aggregateActuals\(salesRows\)/.test(v) || !/selectBacktestTargets\(markers, agg\.byStore, \{ limit \}\)/.test(v)) {
    bad('C4', '回测未走纯函数 aggregateActuals/selectBacktestTargets')
  }
  return problems
}

function auditPanel(raw) {
  const problems = []
  const bad = (code, msg) => problems.push(`${code}: ${msg}`)
  const v = stripComments(raw)

  if (!/不是开业当时的真实预测留痕/.test(v)) bad('D1', '面板缺「回算 / 非真实预测留痕」声明')
  if (!/data\.status !== 'ok'/.test(v)) bad('D2', '面板缺数据不足时的空态分支')
  if (!/function goSale\(\) \{ router\.push\(\{ path: '\/data', query: \{ sale: '1' \} \}\) \}/.test(v)) bad('D3', '空态缺「去录入销售」引导')
  if (!/function fmtPct\(v\) \{\s*if \(v == null \|\| !Number\.isFinite\(Number\(v\)\)\) return '—'/.test(v)) {
    bad('D4', 'fmtPct 未对 null/非有限值返回 —（会显示 NaN% 或 0%）')
  }
  if (!/function fmtSigned\(v\) \{\s*if \(v == null \|\| !Number\.isFinite\(Number\(v\)\)\) return '—'/.test(v)) {
    bad('D4b', 'fmtSigned 未对 null/非有限值返回 —')
  }
  if (!/function escHtml\(s\)/.test(v) || !/escHtml\(it\.name\)/.test(v)) bad('D5', 'tooltip 未转义门店名（XSS）')
  if (!/new ResizeObserver/.test(v) || !/onBeforeUnmount\(\(\) => \{ disposeCharts\(\) \}\)/.test(v)) bad('D6', '图表缺 ResizeObserver 或卸载释放')
  if (!/if \(items\.value !== list\) return/.test(v)) bad('D7', 'watch 未防陈旧结果（连续刷新会把旧图盖到新数据上）')
  if (!/data\.adminLimited/.test(v)) bad('D8', '未展示 admin 仅聚合提示（或未处理 admin 模式）')
  if (!/@media \(max-width: 520px\)/.test(v)) bad('D9', '缺窄屏（390px）适配样式')
  if (!/role="tablist"/.test(v) || !/:aria-selected="groupDim === d\.key"/.test(v)) bad('D10', '归因维度切换缺可访问 tab 语义')
  if (/innerHTML/.test(v)) bad('D11', '面板出现 innerHTML（易 XSS）')
  return problems
}

function auditView(raw) {
  const problems = []
  const bad = (code, msg) => problems.push(`${code}: ${msg}`)
  const v = stripComments(raw)
  if (!/role="tablist"/.test(v) || !/>单店预测<\/button>/.test(v) || !/>投后回测<\/button>/.test(v)) bad('E1', '销售预测页缺 单店预测 / 投后回测 tab')
  if (!/import SalesBacktestPanel from '@\/components\/SalesBacktestPanel\.vue'/.test(v)) bad('E2', '未引入 SalesBacktestPanel')
  if (!/<SalesBacktestPanel v-if="activeTab === 'backtest'" \/>/.test(v)) bad('E3', '回测面板未按 tab 懒加载挂载')
  if (!/const activeTab = ref\('predict'\)/.test(v)) bad('E4', 'activeTab 默认值不是 predict')
  return problems
}

const ROUTE = fs.readFileSync(path.join(ROOT, 'backend/src/routes/sales-forecast.js'), 'utf8')
const PANEL = fs.readFileSync(path.join(ROOT, 'frontend/src/components/SalesBacktestPanel.vue'), 'utf8')
const VIEW = fs.readFileSync(path.join(ROOT, 'frontend/src/views/SalesForecastView.vue'), 'utf8')

describe('投后回测后端守卫（v1.13.493）', () => {
  it('现状：全部检查通过', () => {
    expect(auditRoute(ROUTE)).toEqual([])
  })
  it('负变异：回测不传 excludeStoreId ⇒ A3 报红', () => {
    const mutated = ROUTE.replace('excludeStoreId: t.store.id', 'excludeStoreId: null')
    expect(mutated).not.toBe(ROUTE)
    expect(auditRoute(mutated).some(p => p.startsWith('A3:'))).toBe(true)
  })
  it('负变异：去掉 admin 收窄 ⇒ B2 报红', () => {
    const mutated = ROUTE.replace('if (isAdmin) out = toAdminBacktest(out)', 'if (false) out = toAdminBacktest(out)')
    expect(mutated).not.toBe(ROUTE)
    expect(auditRoute(mutated).some(p => p.startsWith('B2:'))).toBe(true)
  })
  it('负变异：L3 缓存 key 去掉目标店后缀 ⇒ A6 报红', () => {
    const mutated = ROUTE.replace(/\+\s*\(excludeStoreId != null \? '_x' \+ excludeStoreId : ''\)/, '')
    expect(mutated).not.toBe(ROUTE)
    expect(auditRoute(mutated).some(p => p.startsWith('A6:'))).toBe(true)
  })
  it('注释里写禁用写法不算违规（剥注释生效）', () => {
    const mutated = ROUTE.replace('export default router', '// 说明：excludeStoreId: null 不能出现在回测里\n/* withPoints: true */\nexport default router')
    expect(auditRoute(mutated)).toEqual([])
  })
})

describe('投后回测前端守卫（v1.13.493）', () => {
  it('面板现状：全部检查通过', () => {
    expect(auditPanel(PANEL)).toEqual([])
  })
  it('负变异：fmtPct 去掉 null 防护 ⇒ D4 报红', () => {
    const mutated = PANEL.replace("if (v == null || !Number.isFinite(Number(v))) return '—'", "if (v === '') return '—'")
    expect(mutated).not.toBe(PANEL)
    expect(auditPanel(mutated).some(p => p.startsWith('D4:'))).toBe(true)
  })
  it('负变异：去掉「回算非真实预测」声明 ⇒ D1 报红', () => {
    const mutated = PANEL.replace('不是开业当时的真实预测留痕', '基于历史数据估算')
    expect(mutated).not.toBe(PANEL)
    expect(auditPanel(mutated).some(p => p.startsWith('D1:'))).toBe(true)
  })
  it('负变异：去掉 watch 竞态保护 ⇒ D7 报红', () => {
    const mutated = PANEL.replace('if (items.value !== list) return', '')
    expect(mutated).not.toBe(PANEL)
    expect(auditPanel(mutated).some(p => p.startsWith('D7:'))).toBe(true)
  })
  it('销售预测页 tab 接线现状通过 + 缺 tab 报红', () => {
    expect(auditView(VIEW)).toEqual([])
    const mutated = VIEW.replace('>投后回测</button>', '>回测</button>')
    expect(mutated).not.toBe(VIEW)
    expect(auditView(mutated).some(p => p.startsWith('E1:'))).toBe(true)
  })
})

describe('ECharts 按需注册（I7 新增散点 + aria）', () => {
  const util = fs.readFileSync(path.join(ROOT, 'frontend/src/utils/echarts.js'), 'utf8')
  it('utils/echarts.js 登记 ScatterChart 与 AriaComponent', () => {
    const code = stripComments(util)
    const useMatch = code.match(/\buse\(\s*\[[\s\S]*?\]\s*\)/)
    expect(useMatch, '未找到 use([...]) 注册表').toBeTruthy()
    expect(useMatch[0]).toMatch(/\bScatterChart\b/)
    expect(useMatch[0]).toMatch(/\bAriaComponent\b/)
    expect(code).toMatch(/import \{[^}]*ScatterChart[^}]*\} from 'echarts\/charts'/)
    expect(code).toMatch(/import \{[\s\S]*?AriaComponent[\s\S]*?\} from 'echarts\/components'/)
  })
})
