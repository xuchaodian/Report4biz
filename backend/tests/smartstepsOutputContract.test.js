/**
 * v1.13.437 联通人口**输出链路**的两个缺口（接正式 Key 前的加固）
 *
 * ── 缺口 1：上游失败被说成「该月暂无数据」 ──────────────────────────────
 * `/api/smartsteps/query` 在「上游调不通」和「上游调通了但数据全 0」两种情况下都回
 * `refunded:true`。三个购买弹窗都写 `ok = !res.data.refunded` ⇒ 两者混为一谈，
 * 提示变成「所选月份暂无数据，配额已全部返还」—— 接口挂了却告诉业主"这个点位没人"。
 * 判据现已收口到 `utils/smartstepsResult.js`，本文件钉住三态与文案。
 *
 * ── 缺口 2：双层 apiResult 只有报告读得出 ──────────────────────────────
 * 后端 `unicomPopulation.js` 381 起就三层剥壳，但前端三处 + 后端汇总 + Python 导出
 * 全是单层。真调上游落库形态 `{apiResult:{apiResult:{…}}}` 时 ⇒ 报告有数、
 * 详情/分享/图表/履历/Excel 导出全空。**同一笔已付费数据，两个页面两种结论。**
 * 本文件用同一份样本跑五个消费方，要求数值完全一致。
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

import { parsePopulation1001 } from '../src/utils/unicomPopulation.js'
import { buildSummaryValues } from '../src/utils/unicomSummaryValues.js'
import { parseP0S1001, unwrapApiResult } from '../../frontend/src/utils/smartsteps1001.js'
import { classifyQueryResponse, summarizeQueryItems, emptyResultMessage } from '../../frontend/src/utils/smartstepsResult.js'

const { formatResultData } = await import('../../frontend/src/utils/purchaseResultHtml.js')
const { buildChartListFrom } = await import('../../frontend/src/utils/purchaseCharts.js')

const ROOT = path.resolve(__dirname, '../..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

/** 一份最小的 1001（含三套人口类型位的关键字段） */
const D1001 = {
  p0_sum: 1000, p1_sum: 200, p2_sum: 100,
  pall_sum: 1100, p3_sum: 300, p4_sum: 50, p5_sum: 20,
  male0_sum: 600, female0_sum: 400,
  male1_sum: 120, female1_sum: 80, male2_sum: 60, female2_sum: 40,
  age0_1924: 100, age1_1924: 20, age2_1924: 10,
  arpu0_150: 33, arpu1_150: 7, arpu2_150: 3
}
const INNER = { '1001': { ...D1001 } }
const SHAPES = {
  单层: { querySuccess: true, apiResult: { ...INNER } },
  双层: { querySuccess: true, apiResult: { apiResult: { ...INNER } } },
  三层: { querySuccess: true, apiResult: { apiResult: { apiResult: { ...INNER } } } }
}

describe('A. 剥壳：五种落库形态都必须读出同一组数', () => {
  it('A1 后端 parsePopulation1001（立项报告口径）', () => {
    for (const [name, payload] of Object.entries(SHAPES)) {
      const p = parsePopulation1001(payload)
      expect(p, name).not.toBeNull()
      expect(p.visit, name).toBe(1000)
      expect(p.live, name).toBe(200)
      expect(p.work, name).toBe(100)
      expect(p.total, name).toBe(1100)
    }
  })

  it('A2 前端 parseP0S1001（购买详情/结果页口径）—— 双层曾返回 null', () => {
    for (const [name, payload] of Object.entries(SHAPES)) {
      const p = parseP0S1001(payload)
      expect(p, `${name} 剥壳失败 ⇒ 详情页会显示「未获取人口」`).not.toBeNull()
      expect(p.visit, name).toBe(1000)
      expect(p.grand, name).toBe(1100)
    }
  })

  it('A3 后端 buildSummaryValues（履历汇总/导出 343 列口径）—— 双层曾是空对象', () => {
    for (const [name, payload] of Object.entries(SHAPES)) {
      const s = buildSummaryValues(payload)
      expect(s['1001'], `${name} 取空 ⇒ 导出整页空白`).toBeTruthy()
      expect(s['1001'].p0_sum, name).toBe(1000)
      expect(s['1001'].pall_sum, name).toBe(1100)
    }
  })

  it('A4 三处口径互相一致（同一笔数据不能有两个数）', () => {
    const payload = SHAPES.双层
    const back = parsePopulation1001(payload)
    const front = parseP0S1001(payload)
    const sum = buildSummaryValues(payload)
    expect(front.visit).toBe(back.visit)
    expect(front.grand).toBe(back.total)
    expect(sum['1001'].p0_sum).toBe(back.visit)
    expect(sum['1001'].pall_sum).toBe(back.total)
  })

  it('A5 页面渲染与图表也要认双层', () => {
    for (const [name, payload] of Object.entries(SHAPES)) {
      const html = formatResultData(payload)
      expect(html, `${name} 渲染成「暂无数据」`).not.toContain('暂无数据')
      expect(html, name).toContain('人口')
      expect(buildChartListFrom(payload).length, `${name} 一张图都画不出`).toBeGreaterThan(0)
    }
  })

  it('A6 剥壳实现只有一处（⛔ 消费方不许再写一份）', () => {
    const charts = read('frontend/src/utils/purchaseCharts.js')
    const html = read('frontend/src/utils/purchaseResultHtml.js')
    expect(charts).toContain("unwrapApiResult } from './smartsteps1001.js'")
    expect(html).toContain("import { unwrapApiResult } from './smartsteps1001.js'")
    // 两份文件里都不该再出现手写剥壳
    expect(charts).not.toMatch(/apiResult\s*=\s*\w+\.apiResult/)
    expect(html).not.toMatch(/apiResult\s*=\s*\w+\.apiResult/)
    // 后端汇总列也必须 import，⛔ 自己写
    expect(read('backend/src/utils/unicomSummaryValues.js')).toContain('unwrapApiResult')
    // Python 导出必须循环剥壳
    const py = read('backend/export_excel.py')
    expect(py).toContain('for _ in range(3)')
    expect(py).not.toContain("result_data.get('apiResult', {})")
  })
})

describe('B. 三态判定：接口失败 ⛔ 不许冒充「该月无数据」', () => {
  it('B1 有数据 ⇒ ok', () => {
    const c = classifyQueryResponse({ success: true, refunded: false, data: { '1001': { p0_sum: 1 } } })
    expect(c).toMatchObject({ ok: true, apiFailed: false, refunded: false })
  })

  it('B2 真·无数据 ⇒ refunded（业务结论，可以这么说）', () => {
    const c = classifyQueryResponse({ success: true, refunded: true, data: null })
    expect(c).toMatchObject({ ok: false, apiFailed: false, refunded: true })
    expect(c.detail).toBe('')
  })

  it('B3 上游失败 ⇒ apiFailed（HTTP 200 但 success:false）', () => {
    const c = classifyQueryResponse({ success: false, refunded: true, data: { error: 'API调用失败: 500' } })
    expect(c).toMatchObject({ ok: false, apiFailed: true, refunded: false })
    expect(c.detail).toContain('API调用失败: 500')
    expect(c.detail).toContain('未扣配额')
  })

  it('B4 上游失败 ⇒ apiFailed（success 为真但 data 里带 error 的形态）', () => {
    const c = classifyQueryResponse({ success: true, refunded: false, data: { error: 'API返回错误码: 400' } })
    expect(c.apiFailed).toBe(true)
    expect(c.ok).toBe(false)
  })

  it('B5 缓存命中算有数据（fromCache 不等于失败）', () => {
    const c = classifyQueryResponse({ success: true, refunded: false, fromCache: true, data: { '1001': { p0_sum: 5 } } })
    expect(c.ok).toBe(true)
  })
})

describe('C. 统计与文案', () => {
  const items = [
    { radius: 500, ok: true, res: { fromCache: false }, error: '' },
    { radius: 1000, ok: true, res: { fromCache: true }, error: '' },
    { radius: 1500, ok: false, res: { refunded: true }, error: '' },
    { radius: 2000, ok: false, res: { success: false, refunded: true }, error: 'API调用失败: 500（未扣配额）' }
  ]

  it('C1 四类计数互不吞并', () => {
    const s = summarizeQueryItems(items)
    expect(s.okCount).toBe(2)
    expect(s.cachedCount).toBe(1)
    expect(s.paidCount).toBe(1)
    expect(s.refundCount).toBe(1)   // ⛔ 不能把带 error 的那个也算进来
    expect(s.failCount).toBe(1)
  })

  it('C2 全失败文案：接口失败优先，⛔ 不写「暂无数据」', () => {
    const msg = emptyResultMessage({ failCount: 3, refundCount: 0 })
    expect(msg).toContain('接口调用失败')
    expect(msg).toContain('未消耗配额')
    expect(msg).not.toContain('暂无数据')
  })

  it('C3 真·无数据才说「暂无数据」', () => {
    const msg = emptyResultMessage({ failCount: 0, refundCount: 2 })
    expect(msg).toContain('暂无数据')
    expect(msg).toContain('返还')
  })

  it('C4 混合场景两件事都说清', () => {
    const msg = emptyResultMessage({ failCount: 1, refundCount: 2 })
    expect(msg).toContain('接口失败 1')
    expect(msg).toContain('无数据')
  })
})

describe('D. 三个购买入口都必须走同一份判定（⛔ 各写一套）', () => {
  const FILES = [
    'frontend/src/components/SmartstepsPanel.vue',
    'frontend/src/components/StoreSmartstepsDialog.vue',
    'frontend/src/components/BatchSmartstepsDialog.vue'
  ]

  it('D1 都 import 了 utils/smartstepsResult', () => {
    for (const f of FILES) {
      expect(read(f), f).toContain("@/utils/smartstepsResult")
    }
  })

  it('D2 都不再出现 `!res.data.refunded` 这种假判据', () => {
    for (const f of FILES) {
      expect(read(f), f).not.toContain('ok: !res.data.refunded')
    }
  })

  it('D3 统计无数据时必须排除「写了 error 的」（旧判据 `x.res?.refunded` 会把失败算成无数据）', () => {
    for (const f of FILES) {
      expect(read(f), f).not.toContain('items.filter(x => x.res?.refunded).length')
    }
  })

  it('D4 批量弹窗把「接口失败」与「无数据」分开计数与提示', () => {
    const s = read('frontend/src/components/BatchSmartstepsDialog.vue')
    expect(s).toContain('apiFailCount')
    expect(s).toContain('emptyCount')
    expect(s).not.toMatch(/所选月份数据全部为空[\s\S]{0,80}apiFailCount/)
  })
})
