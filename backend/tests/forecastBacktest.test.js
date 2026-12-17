/**
 * 销售预测 · 投后回测纯函数单测（v1.13.493 / I7）
 *
 * 钉住口轻与边界：
 *  ① 实际年度聚合：年度精确优先（同店同年不再叠加月度）、满 12 月月度才计入、档位估值与不满月不计；
 *  ② 目标店筛选：只取已开业未合并，每店最新完整年度 1 行，超上限如实计数；
 *  ③ 指标：偏差率正 = 高估；空样本全 null（⛔ 不返 0 冒充零误差）；n=1 时不计算标准差；
 *  ④ 归因与 Top、admin 收窄（不出金额/明细/分组）。
 */
import { describe, it, expect } from 'vitest'
import {
  aggregateActuals,
  selectBacktestTargets,
  buildBacktestItem,
  computeMetrics,
  groupDeviations,
  topDeviations,
  toAdminBacktest,
  BACKTEST_HIT_THRESHOLD,
  BACKTEST_LIMIT_MAX
} from '../src/utils/forecastBacktest.js'

describe('aggregateActuals：实际年度销售额口径', () => {
  it('年度精确记录优先；同年即使还有满 12 月月度行也不重复计', () => {
    const rows = [
      { store_id: 1, year: 2024, month: 0, sales_amount: 1000000, store_area: 120, sales_band: null },
      { store_id: 1, year: 2025, month: 0, sales_amount: 1200000, store_area: 120, sales_band: null }
    ]
    for (let m = 1; m <= 12; m++) rows.push({ store_id: 1, year: 2025, month: m, sales_amount: 100000, store_area: 120, sales_band: null })
    const r = aggregateActuals(rows)
    const list = r.byStore.get(1)
    expect(list.map(x => x.year)).toEqual([2025, 2024])
    expect(list[0].amount).toBe(1200000)
    expect(list[0].source).toBe('annual')
    expect(r.partialYears).toBe(0)
    expect(r.bandYears).toBe(0)
  })

  it('没有年度记录时，满 12 个月的月度精确合计计入（面积取均值）', () => {
    const rows = []
    for (let m = 1; m <= 12; m++) rows.push({ store_id: 2, year: 2024, month: m, sales_amount: 100000, store_area: m === 1 ? 100 : 110, sales_band: null })
    const r = aggregateActuals(rows)
    const list = r.byStore.get(2)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ year: 2024, amount: 1200000, area: 109.17, source: 'monthly' })
  })

  it('不满 12 个月的月度行不计入，记 partialYears', () => {
    const rows = [
      { store_id: 3, year: 2026, month: 7, sales_amount: 90000, sales_band: null },
      { store_id: 3, year: 2026, month: 8, sales_amount: 91000, sales_band: null }
    ]
    const r = aggregateActuals(rows)
    expect(r.byStore.get(3)).toEqual([])
    expect(r.partialYears).toBe(1)
  })

  it('仅「档位估值」行（sales_band 非空）不计入，记 bandYears（年度与月度均如此）', () => {
    const rows = [
      { store_id: 4, year: 2024, month: 0, sales_amount: 1500000, sales_band: '400-600' },
      { store_id: 4, year: 2025, month: 1, sales_amount: 120000, sales_band: '10-20' }
    ]
    const r = aggregateActuals(rows)
    expect(r.byStore.get(4)).toEqual([])
    expect(r.bandYears).toBe(2)
  })

  it('金额为 0 / 负数的年度行不算有效实际', () => {
    const rows = [
      { store_id: 5, year: 2024, month: 0, sales_amount: 0, sales_band: null },
      { store_id: 5, year: 2025, month: 0, sales_amount: -10, sales_band: null }
    ]
    const r = aggregateActuals(rows)
    expect(r.byStore.get(5)).toEqual([])
  })
})

describe('selectBacktestTargets：目标店与剔除计数', () => {
  const markers = [
    { id: 11, name: 'A店', store_type: '已开业', latitude: 31.2, longitude: 121.4, store_area: 120, area: null, city: '上海' },
    { id: 12, name: 'B店', store_type: '已开业', latitude: 31.3, longitude: 121.5, store_area: 0, area: null, city: '上海' },
    { id: 13, name: 'C店', store_type: '已开业', latitude: 31.4, longitude: 121.6, store_area: 100, area: null, city: '上海' },
    { id: 14, name: 'D店', store_type: '已开业', latitude: null, longitude: null, store_area: 100, area: null, city: '上海' },
    { id: 15, name: '候选', store_type: '重点候选', latitude: 31.2, longitude: 121.4, store_area: 100, area: null, city: '上海' },
    { id: 16, name: '合并', store_type: '已开业', merged_into: 11, latitude: 31.2, longitude: 121.4, store_area: 100, area: null, city: '上海' }
  ]
  const byStore = new Map([
    [11, [{ year: 2025, amount: 3000000, area: null, source: 'annual' }, { year: 2024, amount: 2000000, area: null, source: 'annual' }]],
    [12, [{ year: 2025, amount: 1000000, area: null, source: 'annual' }]],
    [13, [{ year: 2025, amount: 2000000, area: 100, source: 'annual' }]],
    [14, [{ year: 2025, amount: 500000, area: 100, source: 'annual' }]]
  ])

  it('每店取最新年度 1 行；缺面积/缺坐标/无销售分别计数；候选与已合并店忽略', () => {
    const r = selectBacktestTargets(markers, byStore, { limit: 20 })
    expect(r.targets.map(t => t.store.id)).toEqual([11, 13])
    expect(r.targets[0].actual.year).toBe(2025)
    // 11 最新年度 area=null ⇒ 回退门店 store_area 120
    expect(r.targets[0].area).toBe(120)
    expect(r.excluded).toEqual({ noSales: 0, noArea: 1, noCoord: 1, overLimit: 0 })
    expect(r.eligibleStores).toBe(2)
  })

  it('limit 上限截断（最多 20 家），超出部分计入 overLimit 而非静默丢弃', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: 100 + i, store_type: '已开业', latitude: 31 + i * 0.01, longitude: 121.4, store_area: 100 }))
    const map = new Map(many.map((m, i) => [m.id, [{ year: 2025, amount: 100 + i * 10, area: 100, source: 'annual' }]]))
    const r = selectBacktestTargets(many, map, { limit: 999 })
    expect(r.targets).toHaveLength(BACKTEST_LIMIT_MAX)
    expect(r.excluded.overLimit).toBe(5)
    expect(r.eligibleStores).toBe(25)
    expect(r.targets[0].store.id).toBe(124) // 金额最大者在前
  })
})

describe('buildBacktestItem：单店偏差率', () => {
  const target = { store: { id: 1, name: 'A', brand: 'B', city: '上海', store_category: '快餐' }, actual: { year: 2025, amount: 1000000, source: 'annual' }, area: 100 }
  const pred = { engine: 'L1', level: 7, levelName: '全国范围', conf: 20, predictComp: 1200000, refCount: 1 }

  it('预测 120 万 vs 实际 100 万 ⇒ +20% 高估，命中（≤±20%）且落在 ±20% 区间内', () => {
    const it = buildBacktestItem(target, pred)
    expect(it.biasPct).toBe(20)
    expect(it.direction).toBe('over')
    expect(it.hit).toBe(true)
    expect(it.intervalHit).toBe(true)
    expect(it.actualWan).toBe(100)
    expect(it.predictedWan).toBe(120)
    expect(it.engine).toBe('L1')
  })

  it('预测 70 万 vs 实际 100 万 ⇒ -30% 低估，未命中且超出 ±20% 区间', () => {
    const it = buildBacktestItem(target, { ...pred, predictComp: 700000 })
    expect(it.biasPct).toBe(-30)
    expect(it.direction).toBe('under')
    expect(it.hit).toBe(false)
    expect(it.intervalHit).toBe(false)
  })

  it('预测或实际 ≤0 ⇒ 返回 null（不生成无穷/NaN 偏差）', () => {
    expect(buildBacktestItem(target, { ...pred, predictComp: 0 })).toBeNull()
    expect(buildBacktestItem({ ...target, actual: { year: 2025, amount: 0, source: 'annual' } }, pred)).toBeNull()
  })
})

describe('computeMetrics：汇总指标', () => {
  const items = [
    { biasPct: 10, intervalHit: true },
    { biasPct: -30, intervalHit: false },
    { biasPct: 20, intervalHit: true },
    { biasPct: -5, intervalHit: false }
  ]

  it('平均偏差/平均绝对偏差/中位绝对偏差/命中率口径正确', () => {
    const m = computeMetrics(items)
    expect(m.n).toBe(4)
    expect(m.meanBiasPct).toBe(-1.25)
    expect(m.mapePct).toBe(16.25)
    expect(m.medApePct).toBe(15)
    expect(m.intervalHitPct).toBe(50)
    expect(m.hitPct).toBe(75) // 10, 20, -5 命中；-30 未命中
    expect(m.overCount).toBe(2)
    expect(m.underCount).toBe(2)
    expect(m.meanDirection).toBe('under')
    const mean = (-5 + 10 + 20 - 30) / 4
    const std = Math.sqrt(([10, -30, 20, -5].reduce((s, v) => s + (v - mean) ** 2, 0)) / 3)
    expect(m.stdBiasPct).toBeCloseTo(std, 2)
  })

  it('阈值可切（±10%）', () => {
    expect(computeMetrics(items, { threshold: 10 }).hitPct).toBe(50)
    expect(computeMetrics(items, { threshold: 10 }).thresholdHits).toBe(2)
  })

  it('空样本 ⇒ 全指标 null（⛔ 不返回 0 冒充零误差）', () => {
    const m = computeMetrics([])
    expect(m.n).toBe(0)
    expect(m.mapePct).toBeNull()
    expect(m.hitPct).toBeNull()
    expect(m.meanBiasPct).toBeNull()
    expect(m.stdBiasPct).toBeNull()
  })

  it('样本仅 1 家 ⇒ 标准差为 null，其余照算', () => {
    const m = computeMetrics([{ biasPct: 25, intervalHit: false }])
    expect(m.n).toBe(1)
    expect(m.mapePct).toBe(25)
    expect(m.stdBiasPct).toBeNull()
    expect(m.hitPct).toBe(0)
  })
})

describe('groupDeviations / topDeviations', () => {
  const items = [
    { storeId: 1, name: 'A', city: '上海', brand: 'B1', storeCategory: '快餐', area: 80, year: 2025, engine: 'L1', biasPct: 35, absBiasPct: 35, intervalHit: false },
    { storeId: 2, name: 'B', city: '上海', brand: 'B1', storeCategory: '快餐', area: 150, year: 2025, engine: 'L1', biasPct: -20, absBiasPct: 20, intervalHit: false },
    { storeId: 3, name: 'C', city: '北京', brand: 'B2', storeCategory: '正餐', area: 400, year: 2024, engine: 'L2', biasPct: 15, absBiasPct: 15, intervalHit: true }
  ]

  it('按城市/品牌/类型/面积档/引擎/年度分组，n<2 标 sampleEnough=false', () => {
    const g = groupDeviations(items)
    expect(g.city.find(x => x.label === '上海')).toMatchObject({ n: 2, meanBiasPct: 7.5, mapePct: 27.5, sampleEnough: true })
    expect(g.city.find(x => x.label === '北京')).toMatchObject({ n: 1, sampleEnough: false })
    expect(g.areaBand.map(x => x.label).sort()).toEqual(['<100㎡', '100–300㎡', '>300㎡'].sort())
    expect(g.engine.find(x => x.label === 'L2').sampleEnough).toBe(false)
    expect(g.year.map(x => x.label).sort()).toEqual(['2024', '2025'])
  })

  it('最偏高估 / 最偏低估 Top 排序正确', () => {
    const t = topDeviations(items, 2)
    expect(t.over.map(i => i.storeId)).toEqual([1, 3])
    expect(t.under.map(i => i.storeId)).toEqual([2])
  })
})

describe('toAdminBacktest：admin 只出聚合', () => {
  it('剥掉 items / groups / top 与门店名，skipped 只留计数，输出 JSON 不含金额', () => {
    const out = toAdminBacktest({
      status: 'ok',
      threshold: 20,
      eligibleStores: 3,
      summary: { n: 3, mapePct: 12.5, warning: null },
      engines: { L1: 3, L2: 0, L3: 0 },
      items: [{ name: '机密店', actual: 1000000, predicted: 1234567 }],
      groups: { city: [] },
      topOver: [{ name: '机密店' }],
      topUnder: [],
      excluded: { noSales: 1, skipped: [{ storeId: 1, name: '机密店', reason: 'x' }] },
      notes: ['口径'],
      generatedAt: '2026-12-17T00:00:00.000Z'
    })
    expect(out.adminLimited).toBe(true)
    expect(out.items).toEqual([])
    expect(out.groups).toBeNull()
    expect(out.topOver).toEqual([])
    expect(out.excluded).toMatchObject({ noSales: 1, skippedCount: 1 })
    expect(out.excluded.skipped).toBeUndefined()
    expect(out.summary.mapePct).toBe(12.5)
    const json = JSON.stringify(out)
    expect(json).not.toContain('机密店')
    expect(json).not.toContain('1000000')
    expect(json).not.toContain('1234567')
  })

  it('默认命中阈值常量为 20', () => {
    expect(BACKTEST_HIT_THRESHOLD).toBe(20)
  })
})
