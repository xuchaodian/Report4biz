/**
 * 销售预测朴素基线口径守卫（v1.13.491）
 *
 * 基线是「预测准不准」的参照系：
 *   ① 同店：今年 = 去年实收；② 新店：同城同类型参照店坪效中位数 × 本店面积（留一，排除本店）；
 *   ③ 候选店：同城（优先同型）参照店中位数 × 候选店面积。
 * ⛔ 任何返回「0 / 空 / 跳过」的退化都会让指标看起来更准，必须钉住 null 语义。
 */
import { describe, it, expect } from 'vitest'
import {
  sameStoreBaseline,
  cityTypeBaseline,
  candidateBaseline,
  summarizeBaseline,
  beatsBaseline
} from '../src/utils/forecastBaseline.js'

describe('sameStoreBaseline：同店「去年值」', () => {
  it('两家店各两年 ⇒ MAPE 按 |去年-今年|/今年 求平均，n/stores 正确', () => {
    const rows = [
      { store: { id: 1 }, year: 2024, salesAmount: 100 },
      { store: { id: 1 }, year: 2025, salesAmount: 110 },
      { store: { id: 2 }, year: 2024, salesAmount: 200 },
      { store: { id: 2 }, year: 2025, salesAmount: 180 }
    ]
    const r = sameStoreBaseline(rows)
    const e1 = Math.abs(100 - 110) / 110
    const e2 = Math.abs(200 - 180) / 180
    expect(r.n).toBe(2)
    expect(r.stores).toBe(2)
    expect(r.mape).toBeCloseTo((e1 + e2) / 2, 10)
  })

  it('同店同年重复行（年汇总 + 月汇总）只计一次，不能把误差权重翻倍', () => {
    const base = [
      { store: { id: 1 }, year: 2024, salesAmount: 100 },
      { store: { id: 1 }, year: 2025, salesAmount: 110 },
      { store: { id: 2 }, year: 2024, salesAmount: 200 },
      { store: { id: 2 }, year: 2025, salesAmount: 250 }
    ]
    const r1 = sameStoreBaseline(base)
    const r2 = sameStoreBaseline([...base, { store: { id: 1 }, year: 2025, salesAmount: 110 }])
    expect(r2.n).toBe(2)
    expect(r2.mape).toBeCloseTo(r1.mape, 12)
  })

  it('跨年缺口用「上一可得年份」对照（2023 → 2025 也算一对）', () => {
    const r = sameStoreBaseline([
      { store: { id: 3 }, year: 2023, salesAmount: 50 },
      { store: { id: 3 }, year: 2025, salesAmount: 100 }
    ])
    expect(r.n).toBe(1)
    expect(r.mape).toBeCloseTo(0.5, 10)
  })

  it('每家店只有 1 年 ⇒ 无法对照，返回 null（⛔ 不返回 0 冒充「零误差」）', () => {
    expect(sameStoreBaseline([
      { store: { id: 1 }, year: 2025, salesAmount: 100 },
      { store: { id: 2 }, year: 2025, salesAmount: 200 }
    ])).toBeNull()
    expect(sameStoreBaseline([])).toBeNull()
  })
})

describe('cityTypeBaseline：新店「同城同类型中位数」', () => {
  const rows = [
    { store: { id: 1, city: '上海', store_category: '商场' }, year: 2025, area: 10, salesAmount: 100 }, // px 10
    { store: { id: 2, city: '上海', store_category: '商场' }, year: 2025, area: 10, salesAmount: 200 }, // px 20
    { store: { id: 3, city: '上海', store_category: '街铺' }, year: 2025, area: 10, salesAmount: 300 }, // px 30
    { store: { id: 4, city: '北京', store_category: '商场' }, year: 2025, area: 10, salesAmount: 400 }  // px 40
  ]

  it('留一（排除本店）+ 同城同类型优先；同类型无同行时退回同城；无同城参考的行跳过', () => {
    const r = cityTypeBaseline(rows)
    // 店1：同城同型仅店2 ⇒ px20 × 10=200，误差 |200-100|/100 = 1
    // 店2：同城同型仅店1 ⇒ px10 × 10=100，误差 |100-200|/200 = 0.5
    // 店3：同城同型 0 家 ⇒ 退回同城(店1、店2 的 px 10、20 中位 15) → 150，误差 |150-300|/300 = 0.5
    // 店4：北京无同城参照 ⇒ 跳过
    expect(r.n).toBe(3)
    expect(r.cityTypeRows).toBe(2)
    expect(r.mape).toBeCloseTo((1 + 0.5 + 0.5) / 3, 10)
  })

  it('⛔ 不能把自己算进参照池：同城只有本店一家 ⇒ null', () => {
    expect(cityTypeBaseline([
      { store: { id: 1, city: '上海', store_category: '商场' }, year: 2025, area: 10, salesAmount: 100 }
    ])).toBeNull()
  })

  it('参照池按每家店最新年份取一条（旧年份不能重复加权）', () => {
    const r = cityTypeBaseline([
      { store: { id: 1, city: '上海', store_category: '商场' }, year: 2024, area: 10, salesAmount: 10 },   // 旧年 px1，应被忽略
      { store: { id: 1, city: '上海', store_category: '商场' }, year: 2025, area: 10, salesAmount: 100 },  // 最新 px10
      { store: { id: 2, city: '上海', store_category: '商场' }, year: 2025, area: 10, salesAmount: 200 }   // px20
    ])
    // 店2 的同行参照 = 店1 最新 px10 ⇒ 预测 100 vs 实际 200 ⇒ 误差 0.5
    // 店1 的同行参照 = 店2 px20 ⇒ 预测 200 vs 实际 100 ⇒ 误差 1.0
    expect(r.n).toBe(2)
    expect(r.mape).toBeCloseTo(0.75, 10)
  })
})

describe('candidateBaseline：候选店同城参照中位数', () => {
  const refs = [
    { city: '上海', storeCategory: '商场', area: 10, salesAmount: 100 },  // px 10
    { city: '上海', storeCategory: '商场', area: 10, salesAmount: 200 },  // px 20
    { city: '上海', storeCategory: '街铺', area: 10, salesAmount: 1000 }, // px 100
    { city: '北京', storeCategory: '商场', area: 10, salesAmount: 9999 }
  ]

  it('同城同类型 ≥1 家 ⇒ 用同型中位坪效 × 候选面积（scope=city_type）', () => {
    const r = candidateBaseline(refs, { city: '上海', storeCategory: '商场', area: 12 })
    expect(r.scope).toBe('city_type')
    expect(r.n).toBe(2)
    expect(r.amount).toBe(180) // 中位坪效 15 × 12
    expect(r.amountWan).toBe('0.0')
  })

  it('同类型 0 家 ⇒ 退回同城全部参照（scope=city），并如实标 scopeLabel', () => {
    const r = candidateBaseline(refs, { city: '上海', storeCategory: '交通枢纽', area: 10 })
    expect(r.scope).toBe('city')
    expect(r.n).toBe(3)
    expect(r.amount).toBe(200) // px [10,20,100] 中位 20 × 10
    expect(r.scopeLabel).toContain('同城参照店')
  })

  it('同城无参照 / 面积非法 / 缺城市 ⇒ null（⛔ 不能拿外地参照硬算）', () => {
    expect(candidateBaseline(refs, { city: '广州', storeCategory: '商场', area: 10 })).toBeNull()
    expect(candidateBaseline(refs, { city: '上海', storeCategory: '商场', area: 0 })).toBeNull()
    expect(candidateBaseline(refs, { storeCategory: '商场', area: 10 })).toBeNull()
    expect(candidateBaseline([], { city: '上海', area: 10 })).toBeNull()
  })
})

describe('summarizeBaseline / beatsBaseline', () => {
  it('汇总三项；beatsBaseline 仅在基线存在且模型 MAPE 有限时给布尔值', () => {
    const rows = [
      { store: { id: 1, city: '上海', store_category: '商场' }, year: 2024, area: 10, salesAmount: 100 },
      { store: { id: 1, city: '上海', store_category: '商场' }, year: 2025, area: 10, salesAmount: 110 },
      { store: { id: 2, city: '上海', store_category: '商场' }, year: 2024, area: 10, salesAmount: 200 },
      { store: { id: 2, city: '上海', store_category: '商场' }, year: 2025, area: 10, salesAmount: 240 }
    ]
    const refs = [{ city: '上海', storeCategory: '商场', area: 10, salesAmount: 150 }]
    const b = summarizeBaseline(rows, refs, { city: '上海', storeCategory: '商场', area: 10 })
    expect(b.sameStore).toBeTruthy()
    expect(b.newStore).toBeTruthy()
    expect(b.candidate).toBeTruthy()
    expect(b.candidate.amount).toBe(150)
    expect(beatsBaseline(0.05, b)).toBe(b.newStore.mape > 0.05)
    expect(beatsBaseline(0.9, b)).toBe(false)
    expect(beatsBaseline(Infinity, b)).toBeNull()
    expect(beatsBaseline(0.1, { sameStore: null, newStore: null })).toBeNull()
    expect(beatsBaseline(0.1, null)).toBeNull()
  })
})
