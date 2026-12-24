/**
 * 购买时间等 SQLite UTC 字符串展示守卫（v1.13.517）
 *
 * 背景（zensho_sh_01 反馈）：
 *   今天上午（10:xx）购买的联通人口，购买履历显示「2026/12/24 01:52」（早 8 小时）。
 *   根因：`purchases.created_at` 是 SQLite `CURRENT_TIMESTAMP` 的 **UTC** 字符串
 *   「YYYY-MM-DD HH:MM:SS」，前端把 `new Date(str)` 当本地时间解析输出（Safari 还会 Invalid Date）。
 *   项目口径（v1.13.333/334）已固化在 `utils/datetime.js`：库里 UTC、展示转本地。
 *
 * 被测保证：
 *   A. `formatUtcDateTime` 行为：无时区串按 UTC 解析 → 本地输出；Z 结尾同样；空/非法兜底
 *   B. 购买履历相关组件不再用 `new Date(str)` 或 `slice(0,10)` 直出 DB 时间：
 *      MyAccountView（购买履历/充值履历/查询详情/采购申请提交时间）
 *      StoreSmartstepsDialog（购买详情/购买履历/查询时间）
 *      SharedPurchaseView（分享页查询时间）
 *      ResaleView（创建时间/用量时间）
 *      MainLayout（导出报表弹窗购买时间列）
 *   C. `aiAdviceTs`（毫秒时间戳）用独立 `formatTimestamp`，⛔ 与 UTC 字符串格式化混用
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { formatUtcDateTime, parseUtc } from '../../frontend/src/utils/datetime.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const FE = (p) => path.join(REPO, 'frontend/src', p)

const read = (p) => fs.readFileSync(FE(p), 'utf8')
/** 去注释（行注释 + 块注释），避免注释里的反例字面量造成假红/假绿 */
const stripComments = (src) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1')

const myAccount = stripComments(read('views/MyAccountView.vue'))
const smartDialog = stripComments(read('components/StoreSmartstepsDialog.vue'))
const shared = stripComments(read('views/SharedPurchaseView.vue'))
const resale = stripComments(read('views/ResaleView.vue'))
const mainLayout = stripComments(read('views/MainLayout.vue'))

describe('A. formatUtcDateTime 行为（UTC 串 → 本地时间）', () => {
  it('A1 无时区串按 UTC 解析，输出本地时间（与时区无关的构造式期望）', () => {
    const raw = '2026-12-24 01:52:00'  // UTC 01:52
    const d = new Date(Date.UTC(2026, 11, 24, 1, 52, 0))
    const p2 = (n) => String(n).padStart(2, '0')
    const expected = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
    expect(formatUtcDateTime(raw)).toBe(expected)
    // 非 UTC 时区必须 +8h 后的本地时间（北京 = 09:52），⛔ 原样 01:52
    if (d.getTimezoneOffset() !== 0) {
      expect(formatUtcDateTime(raw)).not.toBe('2026-12-24 01:52')
    }
  })

  it('A2 带 Z 后缀等价；空值 → —；非法串兜底不抛错', () => {
    const d = new Date(Date.UTC(2026, 11, 24, 1, 52, 0))
    const p2 = (n) => String(n).padStart(2, '0')
    const expected = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
    expect(formatUtcDateTime('2026-12-24T01:52:00Z')).toBe(expected)
    expect(formatUtcDateTime(null)).toBe('—')
    expect(formatUtcDateTime('')).toBe('—')
    expect(parseUtc('not-a-date-0123456789')).toBe(null)
  })
})

describe('B. 各组件购买时间展示一律走 formatUtcDateTime', () => {
  it('B1 MyAccountView：购买履历/充值履历/查询详情/采购申请提交时间', () => {
    expect(myAccount).toContain("import { formatUtcDateTime } from '@/utils/datetime.js'")
    // 购买履历「购买时间」列 + 充值履历「时间」列（两处 row.created_at）
    expect((myAccount.match(/formatUtcDateTime\(row\.created_at\)/g) || []).length).toBeGreaterThanOrEqual(2)
    expect(myAccount).toContain('formatUtcDateTime(currentDetail.created_at)')
    expect(myAccount).toContain("r.created_at ? formatUtcDateTime(r.created_at) : '—'")
    // 旧实现（new Date 直解析 UTC 串）不得回潮
    expect(myAccount).not.toMatch(/new Date\(\s*(dateStr|row\.created_at|currentDetail\.created_at)/)
    expect(myAccount).not.toContain('formatDate(')
  })

  it('B2 StoreSmartstepsDialog：购买详情/购买履历表/查询时间', () => {
    expect(smartDialog).toContain("import { formatUtcDateTime } from '@/utils/datetime.js'")
    expect(smartDialog).toContain('formatUtcDateTime(selectedPurchase.created_at)')
    expect(smartDialog).toContain('formatUtcDateTime(row.created_at)')
    expect(smartDialog).toContain('formatUtcDateTime(currentDetail.created_at)')
    expect(smartDialog).not.toMatch(/new Date\(\s*(dateStr|row\.created_at|selectedPurchase\.created_at)/)
    expect(smartDialog).not.toContain('formatDate(')
  })

  it('B3 SharedPurchaseView：分享页查询时间', () => {
    expect(shared).toContain("import { formatUtcDateTime } from '@/utils/datetime.js'")
    expect(shared).toContain('formatUtcDateTime(purchase.created_at)')
    expect(shared).not.toMatch(/new Date\(\s*(d|purchase\.created_at)/)
  })

  it('B4 ResaleView：创建时间/用量时间', () => {
    expect(resale).toContain("import { formatUtcDateTime } from '@/utils/datetime.js'")
    expect(resale).toContain('formatUtcDateTime(s)')
    expect(resale).not.toMatch(/String\(s\)\.replace\('T', ' '\)\.slice\(0, 16\)/)
  })

  it('B5 MainLayout 导出报表弹窗：购买时间列显示本地日期时间（⛔ slice 切 UTC 原串）', () => {
    expect(mainLayout).toContain("import { formatUtcDateTime } from '@/utils/datetime.js'")
    expect(mainLayout).toContain('formatUtcDateTime(row.created_at)')
    expect(mainLayout).not.toContain('String(row.created_at).slice(0, 10)')
  })
})

describe('C. aiAdviceTs（毫秒时间戳）与 UTC 字符串格式化不混用', () => {
  it('C1 MyAccountView / StoreSmartstepsDialog 用 formatTimestamp 处理 aiAdviceTs', () => {
    for (const src of [myAccount, smartDialog]) {
      expect(src).toContain('formatTimestamp(aiAdviceTs)')
      expect(src).toMatch(/const formatTimestamp = \(ts\) =>|function formatTimestamp\(ts\)/)
      expect(src).toMatch(/new Date\(Number\(ts\)\)/)
      expect(src).not.toContain('formatUtcDateTime(aiAdviceTs)')
    }
  })
})
