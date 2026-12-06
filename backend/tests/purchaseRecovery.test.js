/**
 * 购买断线恢复守卫 —— v1.13.458
 *
 * 现场（2026-12-06 17:10）：youshi 在「星空广场店」买 500m / 202610 的联通人口，
 * 前端弹「购买失败」，但库里 `purchases id=10` 是 `status='active'`、`quota_used=1`，
 * 15 个服务码全在、缓存已写、平台池 2380→2379 —— **钱扣了，数据也买了**。
 *
 * 真因：nginx 对那次 `POST /api/smartsteps/query` 记的是 **499**（客户端先断开）。
 * 前端 `axios` 抛 network error ⇒ 逐圆 catch 里 `error = e.message` ⇒ `okCount=0`
 * ⇒ 走 `emptyResultMessage({failCount:1})` 弹出**「本次未消耗配额」**。
 * 两处都是假话：既消耗了配额，也买到了数据。
 *
 * 本批钉死三件事：
 *   ① 网络层失败（无 response）**必须先回查履历**，命中即按成功渲染，⛔ 直接判失败；
 *   ② 回查**不许再 POST /query**（否则就是二次下单）；
 *   ③ 「结果未知」的文案 ⛔ 再出现「未消耗配额」（那是给真正的 4xx/5xx 用的）。
 *
 * ⚠️ `utils/purchaseRecovery.js` 必须保持**无浏览器依赖**（⛔ import vue/axios），本测试在 Node 里直接 import。
 * ⚠️ `purchases.created_at` 是 SQLite `CURRENT_TIMESTAMP`（**UTC**），
 *    按本地时区解析会整整差 8 小时 ⇒ 刚买的那单会被判成"很久以前"，恢复永远不命中。
 *    下面 T12 专门守这个坑。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  NETWORK_RECOVERY_WINDOW_MS,
  isNetworkLayerError,
  parseServerUtc,
  matchRecentPurchase
} from '../../frontend/src/utils/purchaseRecovery.js'
import { summarizeQueryItems, emptyResultMessage } from '../../frontend/src/utils/smartstepsResult.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const DIALOG_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/components/StoreSmartstepsDialog.vue'), 'utf8')
const RESULT_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/utils/smartstepsResult.js'), 'utf8')

/**
 * 抠函数体（按大括号配对）。
 * ⚠️ 不能直接找第一个 `{` —— 参数解构（`{ radius, cityMonth }` / `{ failCount = 0 }`）
 *    里也有 `{`，会把它当成函数体，让守卫静默变假绿。这里先跳到参数表的收尾 `)`。
 */
function bodyOf(src, fnName) {
  const start = src.indexOf(fnName)
  if (start < 0) return ''
  const parenStart = src.indexOf('(', start)
  if (parenStart < 0) return ''
  let pd = 0
  let parenEnd = -1
  for (let i = parenStart; i < src.length; i++) {
    if (src[i] === '(') pd++
    else if (src[i] === ')') {
      pd--
      if (pd === 0) { parenEnd = i; break }
    }
  }
  if (parenEnd < 0) return ''
  const braceStart = src.indexOf('{', parenEnd)
  if (braceStart < 0) return ''
  let depth = 0
  for (let i = braceStart; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(braceStart, i + 1)
    }
  }
  return ''
}

/** 服务器时间串（UTC，无时区后缀）→ epoch ms */
const UTC = (y, mo, d, h, mi, s) => Date.UTC(y, mo - 1, d, h, mi, s)
const fmt = (ms) => {
  const t = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}`
}

describe('purchaseRecovery 工具（纯函数）', () => {
  it('T1 恢复窗口 = 2 分钟（够覆盖上游 15s + 回查，又不至于把昨天的单当成今天）', () => {
    expect(NETWORK_RECOVERY_WINDOW_MS).toBe(2 * 60 * 1000)
  })

  it('T2 网络层错误判定：无 response（断线/499/超时/取消）⇒ true', () => {
    expect(isNetworkLayerError({ message: 'Network Error' })).toBe(true)
    expect(isNetworkLayerError({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' })).toBe(true)
    expect(isNetworkLayerError({ code: 'ERR_CANCELED' })).toBe(true)
  })

  it('T3 有 response 的是业务错误（配额闸 400 / 上游 500）⇒ false，不能当断线处理', () => {
    expect(isNetworkLayerError({ response: { status: 400, data: { code: 'own_quota_exhausted' } } })).toBe(false)
    expect(isNetworkLayerError({ response: { status: 500 } })).toBe(false)
  })

  it('T4 空错误 ⇒ false（不误判）', () => {
    expect(isNetworkLayerError(null)).toBe(false)
    expect(isNetworkLayerError(undefined)).toBe(false)
  })

  it('T5 服务器时间按 UTC 解析（不是本地时区）', () => {
    expect(parseServerUtc('2026-12-06 09:10:43')).toBe(UTC(2026, 12, 6, 9, 10, 43))
  })

  it('T6 非法时间串 ⇒ NaN（不抛错）', () => {
    expect(Number.isNaN(parseServerUtc(''))).toBe(true)
    expect(Number.isNaN(parseServerUtc('not-a-date'))).toBe(true)
    expect(Number.isNaN(parseServerUtc(null))).toBe(true)
  })

  it('T7 命中：半径 [500] + 同月份 + 刚创建', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    const list = [{ id: 10, radius: '[500]', city_month: '202610', created_at: fmt(now - 47000) }]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', now })?.id).toBe(10)
  })

  it('T8 半径兼容三种存法（JSON 串 / 裸数字 / 字符串数字）', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    const at = fmt(now - 10000)
    expect(matchRecentPurchase([{ id: 1, radius: '[500]', city_month: '202610', created_at: at }], { radius: 500, cityMonth: '202610', now })).toBeTruthy()
    expect(matchRecentPurchase([{ id: 2, radius: 500, city_month: '202610', created_at: at }], { radius: 500, cityMonth: '202610', now })).toBeTruthy()
    expect(matchRecentPurchase([{ id: 3, radius: '500', city_month: '202610', created_at: at }], { radius: 500, cityMonth: '202610', now })).toBeTruthy()
  })

  it('T9 半径不符 ⇒ null（⛔ 把 1 公里的单当成 500 米的）', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    const list = [{ id: 11, radius: '[1000]', city_month: '202610', created_at: fmt(now - 10000) }]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', now })).toBeNull()
  })

  it('T10 月份不符 ⇒ null（⛔ 把 9 月的单当成 10 月的）', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    const list = [{ id: 9, radius: '[500]', city_month: '202609', created_at: fmt(now - 10000) }]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', now })).toBeNull()
  })

  it('T11 超过窗口（3 分钟前）⇒ null（⛔ 把老单当成本次结果）', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    const list = [{ id: 12, radius: '[500]', city_month: '202610', created_at: fmt(now - 3 * 60 * 1000) }]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', now })).toBeNull()
  })

  it('T12 🔴 时区陷阱：1 分钟前创建的单必须命中（若按本地时区解析会差 8h ⇒ 漏命中）', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    const list = [{ id: 10, radius: '[500]', city_month: '202610', created_at: fmt(now - 60 * 1000) }]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', now })).not.toBeNull()
  })

  it('T13 多条命中取最新一条', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    const list = [
      { id: 20, radius: '[500]', city_month: '202610', created_at: fmt(now - 90000) },
      { id: 21, radius: '[500]', city_month: '202610', created_at: fmt(now - 20000) }
    ]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', now })?.id).toBe(21)
  })

  it('T14 空列表 / 非数组 ⇒ null', () => {
    const now = UTC(2026, 12, 6, 9, 11, 30)
    expect(matchRecentPurchase([], { radius: 500, cityMonth: '202610', now })).toBeNull()
    expect(matchRecentPurchase(null, { radius: 500, cityMonth: '202610', now })).toBeNull()
  })

  it('T15 统计口径：恢复的圆算 ok，但 ⛔ 不算 fail / 不算 uncertain', () => {
    const items = [
      { radius: 500, ok: true, recovered: true, res: { data: {}, purchaseId: 10, recovered: true } },
      { radius: 1000, ok: true, res: { data: {} } },
      { radius: 1500, ok: false, uncertain: true, error: '' },
      { radius: 2000, ok: false, res: null, error: 'boom' }
    ]
    const s = summarizeQueryItems(items)
    expect(s.okCount).toBe(2)
    expect(s.recoveredCount).toBe(1)
    expect(s.uncertainCount).toBe(1)
    expect(s.failCount).toBe(1)
    expect(s.refundCount).toBe(0)
  })

  it('T16 断线文案：必须说「结果未知」+ 引导履历，⛔ 不许再说「未消耗配额」', () => {
    const msg = emptyResultMessage({ uncertainCount: 1 })
    expect(msg).toContain('结果未知')
    expect(msg).toContain('购买履历')
    expect(msg).not.toContain('未消耗配额')
  })

  it('T17 旧文案不回归：纯接口失败 / 纯无数据仍是原文案', () => {
    expect(emptyResultMessage({ failCount: 1 })).toBe('联通接口调用失败，本次未消耗配额，请稍后重试')
    expect(emptyResultMessage({ refundCount: 2 })).toBe('所选月份暂无数据，配额已全部返还')
  })
})

describe('StoreSmartstepsDialog 断线恢复接线（源码守卫）', () => {
  const exec = bodyOf(DIALOG_SRC, 'async function executeQuery')

  it('G1 executeQuery 内必须同时做「网络层判定」与「回查履历」', () => {
    expect(exec.length).toBeGreaterThan(500)
    expect(exec).toMatch(/isUncertainPurchaseError\(/)
    expect(exec).toMatch(/recoverLostPurchase\(/)
  })

  it('G1b 断线分支必须**先于**通用失败分支（否则先被记成 error，恢复成死代码）', () => {
    const iNet = exec.indexOf('isUncertainPurchaseError(')
    const iGeneric = exec.indexOf("error: e.response?.data?.message")
    expect(iNet).toBeGreaterThan(-1)
    expect(iGeneric).toBeGreaterThan(-1)
    expect(iNet).toBeLessThan(iGeneric)
  })

  it('G2 恢复命中必须按成功渲染（ok:true + recovered:true），否则 okCount=0 还是报失败', () => {
    expect(exec).toMatch(/recoverLostPurchase\([\s\S]{0,400}ok:\s*true[\s\S]{0,200}recovered:\s*true/)
  })

  it('G3 恢复项必须带 purchaseId（结果框的导出/PDF 只认这一档的记录 ID）', () => {
    expect(exec).toMatch(/purchaseId:\s*rec\.id/)
  })

  it('G4 回查函数里 ⛔ 不许再 POST /query（否则等于二次下单）', () => {
    const fn = bodyOf(DIALOG_SRC, 'async function recoverLostPurchase')
    expect(fn.length).toBeGreaterThan(100)
    expect(fn).not.toMatch(/axios\.post\(\s*['"`]\/api\/smartsteps\/query/)
  })

  it('G5 断线且回查不到 ⇒ 必须说「结果未知」，且 ⛔ 说「未消耗配额」', () => {
    expect(exec).toMatch(/结果未知/)
    expect(exec).not.toMatch(/未消耗配额/)
  })

  it('G6 emptyResultMessage 必须收到 uncertainCount（否则仍会走「未消耗配额」文案）', () => {
    expect(exec).toMatch(/emptyResultMessage\(\{[^}]*uncertainCount/)
  })
})

describe('smartstepsResult 三态扩展（源码守卫）', () => {
  it('G7 summarizeQueryItems 必须统计 uncertainCount', () => {
    const fn = bodyOf(RESULT_SRC, 'export function summarizeQueryItems')
    expect(fn).toMatch(/uncertainCount/)
    expect(fn).toMatch(/uncertain\s*===\s*true/)
  })

  it('G8 emptyResultMessage 必须有「结果未知」分支，且旧文案保留（不回归）', () => {
    const fn = bodyOf(RESULT_SRC, 'export function emptyResultMessage')
    expect(fn).toMatch(/uncertainCount/)
    expect(fn).toMatch(/结果未知/)
    expect(fn).toMatch(/所选月份暂无数据，配额已全部返还/)
  })
})
