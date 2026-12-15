/**
 * 销售预测「可信度透明化」守卫（v1.13.491 / 4-A）
 *
 * 钉住四件事（少一件就会回到「看起来准、其实没人填数据」的状态）：
 *   ① /stats 样本量必须给有样本的门店数 sampleStores（⛔ 不能把全部已开业门店数当样本门店数）；
 *   ② L3 启用必须同时要求「行数 ≥ L3_MIN」与「独立门店数 ≥ L3_MIN_STORES」；
 *   ③ 预测结果必须带朴素基线（同店去年值 / 新店同城同类型中位数 / 候选店参照中位数），
 *      模型 MAPE 与基线对照后才允许说「可信」；
 *   ④ L1 结果必须明示「经验类比，不是统计模型」。
 *
 * ⚠️ 剥注释后再断言：源码注释里为了解释「⛔ 不要这么写」会合法出现被禁字面量。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { ENGINE_THRESHOLDS, UNLOCK_HINTS } from '../../frontend/src/utils/importSpecs.js'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map(l => l.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n')

const ROUTE = read('backend/src/routes/sales-forecast.js')
const VIEW = read('frontend/src/views/SalesForecastView.vue')
const PROV = read('frontend/src/utils/dataProvenance.js')
const tplOf = (src) => {
  const s = src.indexOf('<template>')
  const e = src.indexOf('<script setup>')
  return s >= 0 && e > s ? src.slice(s, e) : ''
}
const VIEW_TPL = tplOf(VIEW)
const ROUTE_CODE = stripComments(ROUTE)

describe('① /stats 样本构成：样本门店数 ≠ 已开业门店总数', () => {
  it('路由调用 sampleComposition，并下发 sampleStores / openStores / sampleCities / latestYear', () => {
    expect(ROUTE_CODE).toContain('sampleComposition(db, { userId: req.user.id, isAdmin })')
    for (const k of ['sampleStores', 'openStores', 'sampleCities', 'latestYear', 'l3MinStores', 'l3StoreGap']) {
      expect(ROUTE_CODE, `/stats 缺字段 ${k}`).toContain(k)
    }
  })

  it('前端提示条用 sampleStores / openStores，⛔ 不再写「已开业店 {{ stats.stores }} 家」当样本门店', () => {
    expect(VIEW_TPL).toContain('stats.sampleStores')
    expect(VIEW_TPL).toContain('stats.openStores')
    expect(VIEW_TPL).not.toContain('已开业店 {{ stats.stores }} 家')
    expect(VIEW).toContain('l3GapText')
    expect(VIEW).toContain('!l3Ready')
  })

  it('口径卡同步改口径（sampleStores 代替 stats.stores）', () => {
    expect(PROV).toContain('stats.sampleStores')
    expect(PROV).toContain('stats.openStores')
    expect(PROV).toContain('家有销售样本的门店')
  })
})

describe('② L3 独立门店门槛（与行数门槛并列）', () => {
  it('常量 L3_MIN_STORES = 75，且鉴权条件同时检查行数与门店数', () => {
    const m = ROUTE_CODE.match(/const\s+L3_MIN_STORES\s*=\s*(\d+)/)
    expect(m, '缺少 L3_MIN_STORES').toBeTruthy()
    expect(Number(m[1])).toBe(75)
    expect(ROUTE_CODE).toMatch(/trainSet\.length\s*>=\s*L3_MIN\s*&&\s*nStores\s*>=\s*L3_MIN_STORES/)
  })

  it('前端引擎门槛与后端常量同值（importSpecsGuard 之外再钉一次 75）', () => {
    expect(ENGINE_THRESHOLDS.l3MinStores).toBe(75)
    expect(UNLOCK_HINTS.sales).toContain(String(ENGINE_THRESHOLDS.l3MinStores))
    expect(UNLOCK_HINTS.sales).toContain('独立门店')
  })
})

describe('③ 朴素基线随结果下发 + 前端展示', () => {
  it('predict 计算 summarizeBaseline，且 L1/L2/L3 三条响应路径都回带 baseline', () => {
    expect(ROUTE_CODE).toContain('summarizeBaseline(trainSet, refs, { city: cand.city, storeCategory: cand.store_category, area: candArea })')
    const hits = ROUTE_CODE.match(/^\s*baseline,$/gm) || []
    expect(hits.length, 'baseline 只挂了一条引擎路径（L1/L2/L3 必须都带）').toBe(3)
    expect(ROUTE_CODE).toContain('beatsBaseline(l3m.mape, baseline)')
    expect(ROUTE_CODE).toContain('beatsBaseline(cv.mape, baseline)')
  })

  it('前端结果卡展示同店去年值 / 同城同类型中位数 / 候选店参照中位数，以及模型是否优于基线', () => {
    expect(VIEW_TPL).toContain('result.baseline.sameStore')
    expect(VIEW_TPL).toContain('result.baseline.newStore')
    expect(VIEW_TPL).toContain('result.baseline.candidate')
    expect(VIEW_TPL).toContain('result.beatsBaseline')
    expect(VIEW_TPL).toContain('朴素基线')
  })

  it('口径卡也带朴素基线项', () => {
    expect(PROV).toContain("label: '朴素基线'")
    expect(PROV).toContain('bl.sameStore')
    expect(PROV).toContain('bl.newStore')
  })
})

describe('④ L1 明示「经验类比，非统计模型」', () => {
  it('后端 L1 响应带 engineDesc 且明说非回归/机器学习模型、无验证误差', () => {
    expect(ROUTE_CODE).toMatch(/L1:\s*'[^']*非回归\/机器学习模型[^']*无验证误差/)
    expect(ROUTE_CODE).toMatch(/engine:\s*'L1',[\s\S]{0,400}engineDesc:\s*ENGINE_DESC\.L1/)
    expect(ROUTE_CODE).toMatch(/engine:\s*'L1',[\s\S]{0,400}modelMape:\s*null/)
  })

  it('前端标签写「L1 经验类比」并显示方法说明 + L1 提示框', () => {
    expect(VIEW_TPL).toContain('L1 经验类比')
    expect(VIEW_TPL).not.toContain("{{ result.engine === 'L3' ? 'L3 机器学习' : result.engine === 'L2' ? 'L2 回归' : 'L1 类比' }}")
    expect(VIEW_TPL).toContain('result.engineDesc')
    expect(VIEW_TPL).toContain('L1 是经验类比，不是统计模型')
  })

  it('口径卡把 L1 标为「非统计模型」', () => {
    expect(PROV).toContain('L1 经验类比（非统计模型）')
  })
})
