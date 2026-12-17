/**
 * 历史人口快照回放守卫（P2 · v1.13.494）
 *
 * 钉住「回放口径一旦断线就静默退化为前视泄漏」的几类错法：
 *   A. 纯函数：as-of 月界、选最近月度快照（而非最大 id）、无合格快照返回 null（不借未来）、
 *      网格按入库年取版本、早于所有版本时回落最早并标近似；
 *   B. 源码接线：/backtest 传 popAsOfYear；predictCore 把 asOfYear/asOfMonth 透传到
 *      训练集 / 参照店 / 目标店 / L1 风格匹配 / L2 人口相似 / L3 X_near；L3 缓存 key 含 _p；
 *      在线 /predict 不传 popAsOfYear（口径不变）；缓存指纹含 purchases/shapefiles。
 *   C. 输出：item.popSnap + 顶层 popReplay 汇总；admin 收窄后保留 popReplay（仅聚合计数）；
 *      口径 notes 写明人口快照回放。
 *   D. 前端：展示「人口快照回放」行 + 明细「人口快照」列，空值显示 —。
 *
 * ⚠️ 断言前必须剥注释（注释里解释旧口径/禁用写法会假红）。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  asOfMonthForYear, normalizeCityMonth, isCityMonthAsOf, pickUnicomSnapshot,
  uploadYearOf, pickGridRow, summarizePopSnaps, popSnapLabel
} from '../src/utils/popSnapshot.js'
import { toAdminBacktest } from '../src/utils/forecastBacktest.js'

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

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf-8')
}

describe('A. 人口快照纯函数', () => {
  it('asOfMonthForYear：合法年 → YYYY12；非法 → null', () => {
    expect(asOfMonthForYear(2026)).toBe('202612')
    expect(asOfMonthForYear('2024')).toBe('202412')
    expect(asOfMonthForYear(1999)).toBe(null)
    expect(asOfMonthForYear('abc')).toBe(null)
    expect(asOfMonthForYear(null)).toBe(null)
    expect(asOfMonthForYear('')).toBe(null)
  })

  it('normalizeCityMonth / isCityMonthAsOf：格式归一 + 截止月比较（空月不算合格）', () => {
    expect(normalizeCityMonth('202604')).toBe('202604')
    expect(normalizeCityMonth('2026-04')).toBe('202604')
    expect(normalizeCityMonth('2026/4')).toBe('')
    expect(normalizeCityMonth(null)).toBe('')
    expect(isCityMonthAsOf('202602', '202412')).toBe(false)
    expect(isCityMonthAsOf('202412', '202412')).toBe(true)
    expect(isCityMonthAsOf('2026-09', '202612')).toBe(true)
    expect(isCityMonthAsOf('', '202612')).toBe(false)
    expect(isCityMonthAsOf(null, '202612')).toBe(false)
    // 无截止月 = 不筛选（在线口径）
    expect(isCityMonthAsOf('', '')).toBe(true)
  })

  it('pickUnicomSnapshot：只取 ≤ 截止月，按数据月最近（⛔ 最大 id），不借未来快照', () => {
    const rows = [
      { id: 30, city_month: '202610', result_data: '{"ok":1}' },
      { id: 20, city_month: '202604', result_data: '{"ok":1}' },
      { id: 10, city_month: '202412', result_data: '{"ok":1}' },
      { id: 40, city_month: null, result_data: '{"ok":1}' }
    ]
    const a = pickUnicomSnapshot(rows, '202412')
    expect(a.month).toBe('202412')
    expect(a.row.id).toBe(10)
    const b = pickUnicomSnapshot(rows, '202606')
    expect(b.month).toBe('202604') // 不是 id 最大的 202610（未来），也不是 id 20 之前的
    expect(b.row.id).toBe(20)
    // 目标年度早于所有快照 ⇒ 无快照（不借用未来）
    expect(pickUnicomSnapshot(rows, '202312')).toBe(null)
    // 缺 city_month 的行在 as-of 回放中不合格
    expect(pickUnicomSnapshot([rows[3]], '202612')).toBe(null)
    // 同月多行取 id 大者
    const c = pickUnicomSnapshot([{ id: 1, city_month: '202604', result_data: 'a' }, { id: 2, city_month: '202604', result_data: 'b' }], '202612')
    expect(c.row.id).toBe(2)
  })

  it('pickUnicomSnapshot：无 asOf 时保持在线口径（按 id 最近一条）', () => {
    const rows = [
      { id: 5, city_month: '202412', result_data: 'old' },
      { id: 9, city_month: null, result_data: 'latest-null-month' },
      { id: 7, city_month: '202601', result_data: 'mid' }
    ]
    const r = pickUnicomSnapshot(rows, null)
    expect(r.row.id).toBe(9)
    expect(r.month).toBe(null)
    expect(pickUnicomSnapshot([], '202612')).toBe(null)
    expect(pickUnicomSnapshot([{ id: 1, city_month: '202601', result_data: '' }], '202612')).toBe(null)
  })

  it('uploadYearOf / pickGridRow：按入库年回放；无更早版本回落最早并标近似', () => {
    expect(uploadYearOf('2026-04-03 17:41:12')).toBe(2026)
    expect(uploadYearOf('')).toBe(null)
    const rows = [
      { id: 12, created_at: '2026-04-03 17:41:12' },
      { id: 50, created_at: '2027-01-02 00:00:00' },
      { id: 9, created_at: '2025-06-01 00:00:00' }
    ]
    // 目标 2026 ⇒ 取 ≤2026 的最近版本（id 12），不取 2027
    const g26 = pickGridRow(rows, 2026)
    expect(g26.row.id).toBe(12)
    expect(g26.year).toBe(2026)
    expect(g26.exact).toBe(true)
    // 目标 2024 ⇒ 早于所有版本 ⇒ 回落最早（2025 的 id 9）并标近似
    const g24 = pickGridRow(rows, 2024)
    expect(g24.row.id).toBe(9)
    expect(g24.exact).toBe(false)
    // 无 asOf ⇒ 最近上传（id 最大）
    const gPlain = pickGridRow(rows, null)
    expect(gPlain.row.id).toBe(50)
    expect(pickGridRow([], 2026)).toBe(null)
  })

  it('summarizePopSnaps / popSnapLabel：空值如实计数与展示 —', () => {
    const s = summarizePopSnaps([
      { gridYear: 2026, gridExact: true, uniMonth: '202610' },
      { gridYear: 2026, gridExact: false, uniMonth: null },
      { gridYear: null, gridExact: false, uniMonth: '202604' }
    ])
    expect(s).toEqual({ total: 3, gridExact: 1, gridFallback: 1, gridMissing: 1, uniMatched: 2, uniNone: 1 })
    expect(popSnapLabel({ gridYear: 2026, gridExact: true, uniMonth: '202610' })).toBe('网格 2026版 / 联通 2026-10')
    expect(popSnapLabel({ gridYear: 2026, gridExact: false, uniMonth: null })).toBe('网格 2026版(近似) / 联通 无联通快照')
    expect(popSnapLabel(null)).toBe('—')
  })
})

describe('B. 源码接线守卫（sales-forecast.js）', () => {
  const raw = read('backend/src/routes/sales-forecast.js')
  const v = stripComments(raw)
  const bad = []
  const core = v.slice(v.indexOf('async function predictCore'), v.indexOf("router.get('/backtest'"))
  const bt = v.slice(v.indexOf("router.get('/backtest'"))
  const fp = v.slice(v.indexOf('function backtestFingerprint'), v.indexOf('function readBacktestCache'))
  const online = v.slice(v.indexOf("router.post('/predict'"), v.indexOf("router.get('/backtest'"))

  it('imports 人口快照工具', () => {
    expect(/from '\.\.\/utils\/popSnapshot\.js'/.test(v)).toBe(true)
    expect(/asOfMonthForYear/.test(v) && /pickGridRow/.test(v) && /pickUnicomSnapshot/.test(v)).toBe(true)
  })

  it('predictCore 读取 popAsOfYear 并构造 replayOpts / uniOpts / popOpts', () => {
    if (!/const replayYear = opts\.popAsOfYear != null \? Number\(opts\.popAsOfYear\) : null/.test(core)) bad.push('B1')
    if (!/const replayAsOfMonth = asOfMonthForYear\(replayYear\)/.test(core)) bad.push('B2')
    if (!/const popOpts = replayYear != null \? \{ asOfYear: replayYear \} : undefined/.test(core)) bad.push('B3')
    if (!/const uniOpts = replayAsOfMonth \? \{ asOfMonth: replayAsOfMonth \} : undefined/.test(core)) bad.push('B4')
    if (!/const replayOpts = replayYear != null \? \{ asOfYear: replayYear, asOfMonth: replayAsOfMonth \} : undefined/.test(core)) bad.push('B5')
    expect(bad).toEqual([])
  })

  it('回放参数覆盖全链路（目标店/训练集/参照店/L1/人口相似/L3 X_near）', () => {
    if (!/storeProfileVector\(db, cand\.name, profileIds, uniOpts\)/.test(core)) bad.push('C1 候选画像')
    if (!/calcRadiusPopulation\(db, cand\.latitude, cand\.longitude, cand\.city, popOpts\)/.test(core)) bad.push('C2 候选人口')
    if (!/buildTrainingSet\(db, userId, isAdmin, excludeStoreId, replayOpts\)/.test(core)) bad.push('C3 训练集')
    if (!/unicomVector\(db, cand\.name, profileIds, uniOpts\)/.test(core)) bad.push('C4 候选联通向量')
    if (!/buildXForRef\(db, r, userId, isAdmin, profileIds, replayOpts\)/.test(core)) bad.push('C5 L3 X_near')
    if (!/storeProfileVector\(db, r\.name, profileIds, uniOpts\)/.test(core)) bad.push('C6 L1 参照画像')
    if (!/calcRadiusPopulation\(db, r\.lat, r\.lng, r\.city, popOpts\)/.test(core)) bad.push('C7 L2 人口相似')
    if (!/buildXForRef\(db, ref, userId, isAdmin, profileIds = null, opts = \{\}\)/.test(v)) bad.push('C8 buildXForRef 签名')
    if (!/calcRadiusPopulation\(db, ref\.lat, ref\.lng, ref\.city, opts\)/.test(v) || !/unicomVector\(db, ref\.name, profileIds, opts\)/.test(v)) bad.push('C9 buildXForRef 透传')
    expect(bad).toEqual([])
  })

  it('L3 缓存 key 含回放年 _p（不把 as-of 模型与在线模型混用）', () => {
    if (!/'_p' \+ replayYear/.test(core)) bad.push('D1')
    expect(bad).toEqual([])
  })

  it('训练集与 SQL 层真的做 as-of 过滤（city_month ≤ 截止月 / ORDER BY 月度）', () => {
    if (!/AND city_month IS NOT NULL AND city_month != '' AND city_month <= \?/.test(v)) bad.push('E1 缺 as-of SQL')
    if (!/ORDER BY city_month DESC, id DESC/.test(v)) bad.push('E2 缺月度排序')
    if (!/function buildTrainingSet\(db, userId, isAdmin, excludeStoreId = null, opts = \{\}\)/.test(v)) bad.push('E3 签名')
    expect(bad).toEqual([])
  })

  it('网格版本选择走 pickGridRow（按入库年 + 近似回落），不再取任意一行', () => {
    if (!/function getPopShapefile\(db, city, opts = \{\}\)/.test(v)) bad.push('F1')
    if (!/pickGridRow\(rows, opts\.asOfYear\)/.test(v)) bad.push('F2')
    if (!/getPopShapefile\(db, city, opts\)/.test(v)) bad.push('F3 calcRadiusPopulation 未透传 opts')
    if (!/calcRadiusPopulation\(db, lat, lng, city, opts = \{\}\)/.test(v)) bad.push('F4')
    expect(bad).toEqual([])
  })

  it('/backtest 传 popAsOfYear 并按年度贴 item.popSnap + 汇总 popReplay', () => {
    if (!/popAsOfYear:\s*t\.actual\.year/.test(bt)) bad.push('G1')
    if (!/item\.popSnap = popSnapshotForStore\(db, t\.store\.city, t\.store\.name, t\.actual\.year, profileIds\)/.test(bt)) bad.push('G2')
    if (!/popReplay = \{/.test(bt) || !/summarizePopSnaps\(items\.map\(i => i\.popSnap\)\)/.test(bt)) bad.push('G3')
    if (!/人口快照回放/.test(bt)) bad.push('G4 口径 notes 未写')
    expect(bad).toEqual([])
  })

  it('/predict（在线）不传 popAsOfYear（口径不变）', () => {
    if (/popAsOfYear/.test(online)) bad.push('H1 在线 /predict 误开回放')
    expect(bad).toEqual([])
  })

  it('缓存指纹包含 purchases / shapefiles（人口数据变动不命中旧缓存）', () => {
    if (!/FROM purchases/.test(fp) || !/FROM shapefiles WHERE category = 'population'/.test(fp)) bad.push('I1')
    if (!/'r1'/.test(fp)) bad.push('I2')
    expect(bad).toEqual([])
  })
})

describe('C. 输出与 admin 收窄', () => {
  it('toAdminBacktest 保留 popReplay（仅聚合计数），仍剥 items/groups/top', () => {
    const out = toAdminBacktest({
      status: 'ok', threshold: 20, eligibleStores: 4,
      summary: { n: 4 }, engines: { L1: 4, L2: 0, L3: 0 },
      popReplay: { asOfRule: '目标年度末（YYYY-12）', years: [2026], summary: { total: 4, gridExact: 4, gridFallback: 0, gridMissing: 0, uniMatched: 3, uniNone: 1 } },
      notes: ['n'], excluded: { noSales: 0, skipped: [{ storeId: 1 }] },
      items: [{ storeId: 1 }], groups: { city: [] }, topOver: [], topUnder: []
    })
    expect(out.adminLimited).toBe(true)
    expect(out.popReplay.summary.uniMatched).toBe(3)
    expect(out.items).toEqual([])
    expect(out.groups).toBe(null)
    expect(out.excluded.skipped).toBeUndefined()
    expect(out.excluded.skippedCount).toBe(1)
  })
})

describe('D. 前端展示守卫（SalesBacktestPanel.vue）', () => {
  const vue = read('frontend/src/components/SalesBacktestPanel.vue')
  const tpl = vue.slice(vue.indexOf('<template>'), vue.indexOf('<script'))
  it('有「人口快照回放」行与「人口快照」明细列，空值显示 —', () => {
    expect(/class="sb-pop-replay"/.test(tpl)).toBe(true)
    expect(/人口快照回放/.test(tpl)).toBe(true)
    expect(/data\.popReplay\.summary\.gridExact/.test(tpl)).toBe(true)
    expect(/label="人口快照"/.test(tpl)).toBe(true)
    expect(/row\.popSnap && row\.popSnap\.label \? row\.popSnap\.label : '—'/.test(tpl)).toBe(true)
    expect(/role="note"/.test(tpl)).toBe(true)
  })
})
