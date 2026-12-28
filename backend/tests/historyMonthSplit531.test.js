/**
 * v1.13.531：联通人口数据弹窗 / 面板的「数据年月」与「过往年月」分离
 *
 * 业主原话（2026-12-27）：
 *   1. “数据年月”里不要加入过往历史月份
 *   2. 在“数据年月”下方增加“过往年月”下拉列表，直接让用户选择（同样只存在库存时才显示）
 *   3. 同时购买最新年月与过往年月时注意扣除次数不要搞错
 *   ＋ 确认口径：两个下拉可同时选、一次下单买两个月；门店弹窗与地图侧面板一起改。
 *
 * 本文件只做源码守卫（vitest 无浏览器、SFC 不能直接挂载）：
 *   · 数据年月 select 只列 availableMonths，不再有 el-option-group；
 *   · 过往年月为独立下拉（v1.13.532 起绑定 queryForm.pastRecord，选项为「年月+半径」库存记录）；
 *   · getQuotaToUse = 数据年月圆数 + 过往年月库存记录 1 圆（admin 仅过往年月部分免扣）；
 *   · 下单按 purchaseTargets 逐月 × 逐圆发请求，payload cityMonth 用 target.month（⛔ 不能写死 queryForm.cityMonth）；
 *   · 结果区新增月份切换（activeMonth / resultMonthOptions），半径列表按当前月份过滤。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const STORE = 'frontend/src/components/StoreSmartstepsDialog.vue'
const PANEL = 'frontend/src/components/SmartstepsPanel.vue'
const store = read(STORE)
const panel = read(PANEL)

function fnBody(src, name) {
  const i = src.indexOf(`function ${name}(`)
  expect(i, `找不到 ${name}()`).toBeGreaterThan(-1)
  const end = src.indexOf('\n}', i)
  expect(end).toBeGreaterThan(i)
  return src.slice(i, end)
}

describe('v1.13.531：月份下拉拆分与双月购买', () => {
  it('数据年月只列现行月；过往年月为独立下拉（historyRecords.length 控制显示，可清空）', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      expect(src, `${label} 的「数据年月」不应再带 el-option-group`).not.toContain('<el-option-group')
      // 数据年月 select：只要 availableMonths，且可清空（清空=本次不买现行月）
      const liveSelect = src.match(/<el-select\s+v-model="queryForm\.cityMonth"[^>]*>/)
      expect(liveSelect, `${label} 缺数据年月下拉`).toBeTruthy()
      expect(liveSelect[0], `${label} 数据年月需可清空`).toContain('clearable')
      // 过往年月 form-item 只在有库存记录时显示（v1.13.532：选项=年月+半径库存记录）
      expect(src, `${label} 缺独立的过往年月下拉（无货不显示）`)
        .toContain('v-if="historyRecords.length" label="过往年月"')
      const pastSelect = src.match(/<el-select\s+v-model="queryForm\.pastRecord"[^>]*>/)
      expect(pastSelect, `${label} 缺过往年月下拉`).toBeTruthy()
      expect(pastSelect[0], `${label} 过往年月需可清空`).toContain('clearable')
      // 数据年月下拉内不再列 historyMonths
      const liveBlockStart = src.indexOf('v-model="queryForm.cityMonth"')
      const liveBlockEnd = src.indexOf('</el-select>', liveBlockStart)
      const liveBlock = src.slice(liveBlockStart, liveBlockEnd)
      expect(liveBlock, `${label} 数据年月下拉混入了历史月`).not.toContain('historyMonths')
      expect(liveBlock, `${label} 数据年月下拉缺 availableMonths`).toContain('availableMonths')
      // 历史选中判定改看所选库存记录；现行月判定单列 isLiveMonthSelected
      expect(src).toContain('const isHistoryMonth = computed(() => !!selectedHistoryRecord.value)')
      expect(src).toContain('const isLiveMonthSelected = computed(() => availableMonths.value.some(m => m.value === queryForm.value.cityMonth))')
      // 旧口径（历史月判定看 cityMonth）不许残留
      expect(src).not.toContain('historyMonths.value.some(m => m.value === queryForm.value.cityMonth)')
    }
  })

  it('两个下拉可同时选：purchaseTargets 按「数据年月在前、过往年月在后」生成购买目标', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      const i = src.indexOf('const purchaseTargets = computed')
      expect(i, `${label} 缺 purchaseTargets`).toBeGreaterThan(-1)
      const block = src.slice(i, src.indexOf('\n})', i))
      expect(block).toContain('isLiveMonthSelected.value')
      expect(block).toContain('isHistoryMonth.value')
      expect(block).toContain('isHistory: false')
      expect(block).toContain('isHistory: true')
      expect(block).toContain('queryForm.value.cityMonth')
      expect(block).toContain('selectedHistoryRecord.value')
      expect(block).toContain('radii: [record.radius]')
      expect(block).not.toContain('queryForm.value.pastMonth')
    }
  })

  it('扣费口径：数据年月圆数 + 过往年月库存记录 1 圆（admin 的过往年月部分 0 次）', () => {
    for (const [label, src, radiusExpr] of [
      ['门店弹窗', store, 'purchaseRadii.value.length'],
      ['自由圈选面板', panel, 'getRadiiInMeters().length']
    ]) {
      const body = fnBody(src, 'getQuotaToUse')
      expect(body, `${label} getQuotaToUse 需按圆数`).toContain(radiusExpr)
      expect(body).toContain(`isLiveMonthSelected.value ? ${radiusExpr} : 0`)
      expect(body).toContain('isHistoryMonth.value ? (isHistoryAdminFree.value ? 0 : 1) : 0')
      // 旧写法「admin 直接 return 0（连数据年月也免）」不许回潮
      expect(body, `${label} 旧逻辑：admin 整单 return 0`).not.toContain('if (isHistoryAdminFree.value) return 0')
      // 明细：明确写出每个月各扣几次（过往年月=所选库存记录 1 个圆）
      expect(src).toContain('const quotaBreakdown = computed')
      expect(src).toContain('数据年月 ${')
      expect(src).toContain('过往年月 1 个圆 × ${isHistoryAdminFree.value ? 0 : 1} 次')
      expect(src).toContain('const isHistoryAdminFree = computed(() => isHistoryMonth.value && !!userStore.isAdmin)')
    }
  })

  it('确认框分别列出数据年月/过往年月并展示计费明细', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      expect(src, `${label} 缺 liveMonthConfirmLabel`).toContain('const liveMonthConfirmLabel = computed')
      expect(src, `${label} 缺 historyMonthConfirmLabel`).toContain('const historyMonthConfirmLabel = computed')
      const confirmStart = src.indexOf('v-model="showConfirmDialog"')
      const confirmEnd = src.indexOf('</el-dialog>', confirmStart)
      const block = src.slice(confirmStart, confirmEnd)
      expect(block).toContain('liveMonthConfirmLabel')
      expect(block).toContain('historyMonthConfirmLabel')
      expect(block).toContain('quotaBreakdown')
      expect(block).toContain('getQuotaToUse()')
      expect(block, `${label} 确认框仍引用旧 selectedMonthLabel`).not.toContain('selectedMonthLabel')
    }
  })

  it('下单逐月 × 逐圆：每次请求的 cityMonth 取当前目标月份（不是写死的 queryForm.cityMonth）', () => {
    for (const [label, src, fnName] of [
      ['门店弹窗', store, 'executeQuery'],
      ['自由圈选面板', panel, 'executePurchase']
    ]) {
      const body = fnBody(src, fnName)
      expect(body, `${label} 未取 purchaseTargets`).toContain('const targets = purchaseTargets.value')
      expect(body, `${label} 未按半径循环`).toMatch(/for \(let i = 0; i < radii\.length; i\+\+\)/)
      expect(body, `${label} 请求未按目标月份发送`).toContain('cityMonth: target.month')
      expect(body, `${label} 仍把 cityMonth 写死为 queryForm.value.cityMonth`).not.toContain('cityMonth: queryForm.value.cityMonth')
      // 断线回查同样按目标月份（否则两个月一起买时会拿错月份的履历）
      expect(body, `${label} 断线回查月份错`).toContain('cityMonth: target.month')
      expect(body).toContain('const targets = purchaseTargets.value')
      // 结果 item 带月份信息，供结果区按月份切换
      expect(body).toContain('month: target.month')
      expect(body).toContain('isHistory: target.isHistory')
      // 中途停手把剩余计划（含另一月份）显式标未购买
      expect(body).toContain('plan.slice(items.length)')
      expect(body).toContain('未购买')
    }
  })

  it('结果区支持切换月份与半径：同一月份下按半径切换', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      expect(src).toContain("const activeMonth = ref('')")
      expect(src).toContain('const resultMonthOptions = computed')
      expect(src).toContain('const resultRadiusOptions = computed')
      expect(src).toContain('function onResultMonthChange(month)')
      expect(src).toContain('activeMonth.value = firstItem?.month || \'\'')
      // activeResult 先按 activeMonth 过滤，再找半径
      expect(src).toContain("const inMonth = queryResults.value.filter(r => !activeMonth.value || (r.month || '') === activeMonth.value)")
      // 模板：有月份切换条、半径列表改用 resultRadiusOptions
      expect(src).toContain('resultMonthOptions.length > 1')
      expect(src).toContain('@change="onResultMonthChange"')
      expect(src).toContain('v-for="item in resultRadiusOptions"')
    }
  })

  it('至少选一个月份才可购买；配额不足判断按合计次数（不再用 !isHistoryAdminFree 当免扣）', () => {
    // 门店弹窗 hasQueryParams
    const hqp = store.slice(store.indexOf('const hasQueryParams = computed'), store.indexOf('const canQuery = computed'))
    expect(hqp).toContain('const hasLiveTarget = isLiveMonthSelected.value && purchaseRadii.value.length > 0')
    expect(hqp).toContain('return hasLiveTarget || isHistoryMonth.value')
    // 自由圈选面板 canPurchase
    const cp = panel.slice(panel.indexOf('const canPurchase = computed'), panel.indexOf('const canPurchase = computed') + 500)
    expect(cp).toContain('const hasTarget = (isLiveMonthSelected.value && hasRadius.value) || isHistoryMonth.value')
    expect(cp).toContain('getQuotaToUse()')
    // 配额红字：只要本次需扣 > 0 且可用为 0 就提示（admin 同时买数据年月时也要提示）
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      expect(src, `${label} 配额红字条件旧了`).toContain('quotaInfo && getQuotaToUse() > 0 && quotaInfo.available <= 0')
      expect(src, `${label} 旧条件 !isHistoryAdminFree 残留`).not.toContain('quotaInfo.available <= 0 && !isHistoryAdminFree')
      expect(src).toContain('quotaNeedDetail')
    }
  })

  it('切店/失效边界：换门店清空过往年月；半径变化后不再有货的过往年月自动清空，不动数据年月', () => {
    for (const [label, src] of [['门店弹窗', store], ['自由圈选面板', panel]]) {
      expect(src, `${label} 缺少失效清理`).toContain("if (queryForm.value.pastRecord && !historyRecords.value.some(r => r.value === queryForm.value.pastRecord))")
      expect(src).toContain("queryForm.value.pastRecord = ''")
      // 用户手动清空数据年月时不被自动回填
      expect(src).toContain('queryForm.value.cityMonth && availableMonths.value.length')
    }
    // 门店弹窗切店清空过去选择
    expect(store).toContain('queryForm.value.pastRecord = \'\'\n    applyPresetRadius()')
  })
})
