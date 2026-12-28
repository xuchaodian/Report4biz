/**
 * v1.13.532：「过往年月」下拉直接列「年月+半径」库存记录
 *
 * 业主原话（2026-12-28）：
 *   1. 「过往年月」下拉里只有 2025年12月，但下方提示却写 2026年6月（4档）—— 前后不一致；
 *   2. 「过往年月」下的提示不要显示了；下拉里直接显示「年月+半径」，用户直接选，
 *      无需再另外选择半径 —— 等于在「过往年月」下拉里直接选择库存记录。
 *
 * 本文件：
 *   · buildHistoryRecords 运行时用例：offers 摊平成月+半径选项、过滤不可填半径、去重排序；
 *   · 两个入口源码守卫：选项来自 offers、旧提示已删、目标自带半径、扣费固定 1 圆。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildHistoryRecords } from '../../frontend/src/utils/smartstepsMonths.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const STORE = 'frontend/src/components/StoreSmartstepsDialog.vue'
const PANEL = 'frontend/src/components/SmartstepsPanel.vue'
const UTIL = 'frontend/src/utils/smartstepsMonths.js'
const store = read(STORE)
const panel = read(PANEL)

describe('buildHistoryRecords：offers → 「年月+半径」下拉选项', () => {
  it('同月多半径拆成多条记录，label 直接显示年月与半径；过滤 <320m / >5000m；按月倒序、半径升序', () => {
    const records = buildHistoryRecords([
      { value: '202606', label: '2026年6月', radii: [4000, 1000, 300] },
      { value: '202512', label: '2025年12月', radii: [1000, 500, 1000] },
      { value: '202601', label: '2026年1月', radii: [300] },
      { value: 'bad', label: '非法', radii: [500] }
    ])
    expect(records.map((r) => r.value)).toEqual([
      '202606|1000',
      '202606|4000',
      '202512|500',
      '202512|1000'
    ])
    expect(records[0]).toEqual({
      value: '202606|1000',
      month: '202606',
      monthLabel: '2026年6月',
      radius: 1000,
      label: '2026年6月（1.00 公里）'
    })
    expect(records[1].label).toBe('2026年6月（4.00 公里）')
  })

  it('空输入/非法输入返回空数组（前端据此不显示「过往年月」）', () => {
    expect(buildHistoryRecords()).toEqual([])
    expect(buildHistoryRecords([])).toEqual([])
    expect(buildHistoryRecords([{ value: 'not-month', radii: [500] }])).toEqual([])
    expect(buildHistoryRecords([{ value: '202606', radii: [] }])).toEqual([])
  })

  it('fetchHistoryMonths 保留后端返回的 radii，供 offers 失败时回退摊平', () => {
    const util = read(UTIL)
    expect(util).toContain('export function buildHistoryRecords')
    expect(util).toContain('out.push({ ...it, radii })')
    expect(util).toContain('HISTORY_MIN_RADIUS_M = 320')
    expect(util).toContain('HISTORY_MAX_RADIUS_M = 5000')
  })
})

describe('v1.13.532 两个入口：过往年月直接选库存记录（年月+半径）', () => {
  it('下拉绑定 queryForm.pastRecord，选项为 historyRecords（年月+半径），旧提示整块删除', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      expect(src, `${label} 缺库存记录下拉`).toContain('v-if="historyRecords.length" label="过往年月"')
      expect(src, `${label} 下拉未绑定 pastRecord`).toMatch(/<el-select\s+v-model="queryForm\.pastRecord"[^>]*clearable/)
      expect(src).toContain('v-for="record in historyRecords"')
      expect(src).toContain(':label="record.label"')
      expect(src).not.toContain('queryForm.pastMonth')
      // 旧「其它半径档另有历史库存」提示不再展示
      expect(src).not.toContain('history-offer-hint')
      expect(src).not.toContain('附近其它半径档另有历史库存')
      expect(src).not.toContain('将对应半径框填为该数值即可选择购买')
      expect(src).not.toContain('otherRadiusOffers')
      expect(src).not.toContain('formatOfferRadii')
    }
  })

  it('记录来源：offers 摊平为主、historyMonths 兜底；半径框全 0 也照常拉库存记录', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      expect(src).toContain('const historyRecords = computed')
      expect(src).toContain('const fromOffers = buildHistoryRecords(historyOffers.value)')
      expect(src).toContain('return fromOffers.length ? fromOffers : buildHistoryRecords(historyMonths.value)')
      expect(src).toContain('const selectedHistoryRecord = computed')
      expect(src).toContain('const isHistoryMonth = computed(() => !!selectedHistoryRecord.value)')
      expect(src, `${label} 半径全 0 不应阻断库存记录拉取`).toContain('radii.length ? fetchHistoryMonths(')
      expect(src).toContain('Promise.resolve([])')
    }
  })

  it('购买目标自带半径：画面年月用半径框，过往年月只用所选库存记录的 radius（1 个圆）', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      const i = src.indexOf('const purchaseTargets = computed')
      const block = src.slice(i, src.indexOf('\n})', i))
      expect(block, `${label} 数据年月未带半径框列表`).toMatch(/radii: (liveRadii|getRadiiInMeters\(\))/)
      expect(block, `${label} 过往年月未使用记录自带半径`).toContain('radii: [record.radius]')
      expect(block).toContain('isHistory: true')
      expect(block).toContain('isHistory: false')
      // 过往年月已不依赖半径框
      expect(block).not.toContain('purchaseRadii.value.map')
    }
  })

  it('扣费与确认：过往年月固定 1 个圆；半径清单分别列数据年月半径与库存记录半径', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      const quota = src.slice(src.indexOf('function getQuotaToUse()'), src.indexOf('// 确认框计费明细'))
      expect(quota, `${label} 过往年月应按 1 圆计`).toContain('isHistoryMonth.value ? (isHistoryAdminFree.value ? 0 : 1) : 0')
      expect(src).toContain('过往年月 1 个圆 × ${isHistoryAdminFree.value ? 0 : 1} 次')
      expect(src).toContain('const historyMonthLabel = computed(() => selectedHistoryRecord.value?.label || \'\')')
      expect(src).toContain('const historyMonthConfirmLabel = computed(() => (historyMonthLabel.value ? `${historyMonthLabel.value}（历史库存）` : \'不购买\'))')
      const radiiText = src.slice(src.indexOf('const radiiConfirmText'), src.indexOf('const radiiConfirmText') + 800)
      expect(radiiText, `${label} 半径清单缺库存记录半径`).toContain('record.radius')
      expect(radiiText).toContain('个圆')
    }
  })

  it('下单循环按各目标的 radii 执行（每次 POST 仍只带一个 radius + target.month）', () => {
    for (const [label, src, fnName] of [
      ['门店弹窗', store, 'executeQuery'],
      ['自由圈选面板', panel, 'executePurchase']
    ]) {
      const i = src.indexOf(`async function ${fnName}(`)
      const body = src.slice(i, src.indexOf('\n}', i))
      expect(body, `${label} 计划未按目标半径展开`).toContain('for (const r of (target.radii || [])) plan.push({ target, radius: r })')
      expect(body, `${label} 循环未取目标自己的半径`).toContain('const radii = target.radii || []')
      expect(body).toMatch(/for \(let i = 0; i < radii\.length; i\+\+\)/)
      expect(body).toContain('radius: r')
      expect(body).toContain('radii: [r]')
      expect(body).toContain('cityMonth: target.month')
    }
  })
})
