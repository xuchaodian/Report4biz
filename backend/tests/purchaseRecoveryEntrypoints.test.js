/**
 * 购买断线恢复 —— 另外两个入口（v1.13.459）
 *
 * ── 背景 ──────────────────────────────────────────────────────────────
 * 458 只修了「我的门店 → 门店详情 → 联通人口」这一个入口
 * （`StoreSmartstepsDialog.vue`）。同一缺陷在另外两处仍然存在：
 *   · `SmartstepsPanel.vue`（地图页侧栏单点购买）→ 断线弹「查询失败」；
 *   · `BatchSmartstepsDialog.vue`（批量购买）→ 断线弹「批量查询失败：N 次接口异常，
 *     **未消耗配额**」—— 这是**断言**，而实际上后端可能已经提交并扣费。
 * 用户看到"未消耗"就会再点一次，等网络恢复就是**双倍扣费 + 重复履历**。
 *
 * ── 与 458 的差异（为什么不能照抄）──────────────────────────────────
 * 458 用 `GET /purchase/by-store/:name` 回查，前提是**知道门店名且该店在库里**
 * （门店详情弹窗天然满足）。另外两个入口不满足：
 *   · 地图侧栏的圆心是手点的，`storeName` 可能为空或与门店表不一致；
 *   · 批量一次涉及多家门店；
 *   · 批量内存里不能留 `res`（每份 105KB × N），所以只能留轻量标记。
 * ⇒ 两处都改用 `GET /purchase/history`（自己可见域的履历），按
 *   「门店名（可空）+ 半径 + 账期 + 时间窗」匹配。
 *
 * ── 本批钉死的四件事 ────────────────────────────────────────────────
 *   ① `matchRecentPurchase` 支持可选 `storeName`（批量必须按店区分，⛔ 张冠李戴）；
 *   ② 断线后**先回查，查不到再等一会重查一次**（后端事务要 15 秒级，立即查多半空）；
 *   ③ 回查**永远只读**（⛔ 不许再 POST /query —— 那就是二次下单）；
 *   ④ 查不到时说「结果未知 + 去履历确认」，⛔ 不许再宣称「未消耗配额」。
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  NETWORK_RECOVERY_WINDOW_MS,
  RECOVERY_RETRY_DELAY_MS,
  RECOVERY_RETRY_DELAYS_MS,
  RECOVERY_TOTAL_WAIT_MS,
  isNetworkLayerError,
  isUncertainPurchaseError,
  matchRecentPurchase,
  attemptRecovery,
  reconcileUncertain,
  recoveryProgressText
} from '../../frontend/src/utils/purchaseRecovery.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const PANEL_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/components/SmartstepsPanel.vue'), 'utf8')
const BATCH_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/components/BatchSmartstepsDialog.vue'), 'utf8')
const STORE_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/components/StoreSmartstepsDialog.vue'), 'utf8')

/** UTC 时间戳（服务器 created_at 是 UTC，测试统一按 UTC 构造） */
function UTC(y, mo, d, h, mi, s) {
  return Date.UTC(y, mo - 1, d, h, mi, s)
}

/** 北京 2026-12-06 17:11:30 的一次断线（对应真实事故时间） */
const NOW = UTC(2026, 12, 6, 9, 11, 30)

function row(over = {}) {
  return {
    id: 10,
    store_name: '星空广场店',
    radius: '[500]',
    city_month: '202610',
    status: 'active',
    quota_used: 1,
    created_at: '2026-12-06 09:10:43', // UTC ⇒ 北京 17:10:43，距 NOW 47 秒
    ...over
  }
}

/**
 * 抠函数体（按大括号配对）。
 * ⚠️ 先跳到参数表的收尾 `)`：参数解构里的 `{}` 会被误当成函数体（458 踩过）。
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

// ─────────────────────────────────────────────────────────────────────
// A. matchRecentPurchase 支持 storeName（批量必须按店区分）
// ─────────────────────────────────────────────────────────────────────
describe('A. matchRecentPurchase / storeName', () => {
  it('A1 传 storeName ⇒ 只认同名店的那一单', () => {
    const list = [
      row({ id: 20, store_name: '别的店' }),
      row({ id: 10, store_name: '星空广场店' })
    ]
    const hit = matchRecentPurchase(list, { radius: 500, cityMonth: '202610', storeName: '星空广场店', now: NOW })
    expect(hit).not.toBeNull()
    expect(hit.id).toBe(10)
  })

  it('A2 传 storeName 且只有别家店的同参数单 ⇒ null（⛔ 张冠李戴）', () => {
    const list = [row({ id: 20, store_name: '别的店' })]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', storeName: '星空广场店', now: NOW })).toBeNull()
  })

  it('A3 不传 storeName ⇒ 行为与 458 一致（向后兼容）', () => {
    const list = [row({ id: 20, store_name: '别的店' })]
    const hit = matchRecentPurchase(list, { radius: 500, cityMonth: '202610', now: NOW })
    expect(hit?.id).toBe(20)
  })

  it('A4 storeName 为空串 / null ⇒ 不过滤（地图侧栏可能没填门店名）', () => {
    const list = [row({ id: 20, store_name: '别的店' })]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', storeName: '', now: NOW })?.id).toBe(20)
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', storeName: null, now: NOW })?.id).toBe(20)
  })

  it('A5 store_name 字段缺失时，传了 storeName 就该放弃匹配（⛔ 拿空名当同名）', () => {
    const list = [row({ id: 30, store_name: undefined })]
    expect(matchRecentPurchase(list, { radius: 500, cityMonth: '202610', storeName: '星空广场店', now: NOW })).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────
// B. attemptRecovery —— 单点恢复编排（立即查 → 等一会重查）
// ─────────────────────────────────────────────────────────────────────
describe('B. attemptRecovery 编排', () => {
  const detail = { success: true, data: { code: '1001', res: { pall_sum: 385681 } } }

  it('B1 首次命中 ⇒ 只查一次 list，返回 { data, purchaseId }', async () => {
    const fetchList = vi.fn().mockResolvedValue([row()])
    const fetchDetail = vi.fn().mockResolvedValue(detail)
    const wait = vi.fn().mockResolvedValue(undefined)

    const r = await attemptRecovery({ radius: 500, cityMonth: '202610', storeName: '星空广场店', fetchList, fetchDetail, now: () => NOW, wait })
    expect(r).toEqual({ data: detail, purchaseId: 10 })
    expect(fetchList).toHaveBeenCalledTimes(1)
    expect(fetchDetail).toHaveBeenCalledWith(10)
    expect(wait).not.toHaveBeenCalled()
  })

  it('B2 首次为空、延迟后命中 ⇒ list 查两次（后端事务还没落库是常态）', async () => {
    const fetchList = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row()])
    const fetchDetail = vi.fn().mockResolvedValue(detail)
    const waits = []
    const wait = vi.fn(async (ms) => { waits.push(ms) })

    const r = await attemptRecovery({ radius: 500, cityMonth: '202610', fetchList, fetchDetail, now: () => NOW, wait })
    expect(r?.purchaseId).toBe(10)
    expect(fetchList).toHaveBeenCalledTimes(2)
    expect(waits).toEqual([RECOVERY_RETRY_DELAY_MS])
  })

  it('B3 两次都查不到 ⇒ null（调用方据此标「结果未知」）', async () => {
    const fetchList = vi.fn().mockResolvedValue([])
    const fetchDetail = vi.fn()
    const r = await attemptRecovery({ radius: 500, cityMonth: '202610', fetchList, fetchDetail, now: () => NOW, wait: async () => {} })
    expect(r).toBeNull()
    expect(fetchDetail).not.toHaveBeenCalled()
  })

  it('B4 fetchList 抛错 ⇒ null 且不往外抛（恢复失败不能盖掉原始错误）', async () => {
    const fetchList = vi.fn().mockRejectedValue(new Error('network down'))
    const r = await attemptRecovery({ radius: 500, cityMonth: '202610', fetchList, fetchDetail: vi.fn(), now: () => NOW, wait: async () => {} })
    expect(r).toBeNull()
  })

  it('B5 fetchDetail 抛错 ⇒ null（宁可说未知，也不拿空结果冒充成功）', async () => {
    const fetchList = vi.fn().mockResolvedValue([row()])
    const fetchDetail = vi.fn().mockRejectedValue(new Error('timeout'))
    const r = await attemptRecovery({ radius: 500, cityMonth: '202610', fetchList, fetchDetail, now: () => NOW, wait: async () => {} })
    expect(r).toBeNull()
  })

  it('B6 重试延迟必须覆盖后端 15 秒级事务 ⇒ 常量 ≥ 5000ms 且 < 30s', () => {
    expect(RECOVERY_RETRY_DELAY_MS).toBeGreaterThanOrEqual(5000)
    expect(RECOVERY_RETRY_DELAY_MS).toBeLessThan(30000)
  })

  it('B8 两次都查不到 ⇒ 最多查三次（0s / 8s / 16s），⛔ 无限重试', async () => {
    const fetchList = vi.fn().mockResolvedValue([])
    const waits = []
    const r = await attemptRecovery({
      radius: 500,
      cityMonth: '202610',
      fetchList,
      fetchDetail: vi.fn(),
      now: () => NOW,
      wait: async (ms) => { waits.push(ms) }
    })
    expect(r).toBeNull()
    expect(fetchList).toHaveBeenCalledTimes(3)
    expect(waits).toEqual(RECOVERY_RETRY_DELAYS_MS)
  })

  it('B7 默认 wait 是真等（不传 wait 时不报错）', async () => {
    const fetchList = vi.fn().mockResolvedValue([])
    const r = await attemptRecovery({
      radius: 500,
      cityMonth: '202610',
      fetchList,
      fetchDetail: vi.fn(),
      now: () => NOW,
      retryDelayMs: 1
    })
    expect(r).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────
// C. reconcileUncertain —— 批量场景：一次回查对账多笔
// ─────────────────────────────────────────────────────────────────────
describe('C. reconcileUncertain 批量对账', () => {
  const pending = [
    { index: 0, storeName: '星空广场店', radius: 500 },
    { index: 1, storeName: '星空广场店', radius: 1000 },
    { index: 2, storeName: '别的店', radius: 500 }
  ]

  it('C1 按「店名+半径」逐项命中 / 未命中', () => {
    const list = [
      row({ id: 10, store_name: '星空广场店', radius: '[500]' }),
      row({ id: 11, store_name: '别的店', radius: '[500]' })
    ]
    const r = reconcileUncertain(pending, list, { cityMonth: '202610', now: NOW })
    expect(r.hits.map((h) => [h.index, h.row.id])).toEqual([[0, 10], [2, 11]])
    expect(r.misses).toEqual([1])
  })

  it('C2 同一笔只能被认领一次（两个同参数 pending 不会都指向同一行）', () => {
    const list = [row({ id: 10, store_name: '星空广场店', radius: '[500]' })]
    const r = reconcileUncertain(
      [
        { index: 0, storeName: '星空广场店', radius: 500 },
        { index: 1, storeName: '星空广场店', radius: 500 }
      ],
      list,
      { cityMonth: '202610', now: NOW }
    )
    expect(r.hits).toHaveLength(1)
    expect(r.misses).toEqual([1])
  })

  it('C3 空列表 / 非数组 ⇒ 全部 miss', () => {
    expect(reconcileUncertain(pending, [], { cityMonth: '202610', now: NOW }).misses).toEqual([0, 1, 2])
    expect(reconcileUncertain(pending, null, { cityMonth: '202610', now: NOW }).misses).toEqual([0, 1, 2])
  })

  it('C4 账期不一致的单不算命中', () => {
    const list = [row({ id: 10, store_name: '星空广场店', radius: '[500]', city_month: '202609' })]
    const r = reconcileUncertain([{ index: 0, storeName: '星空广场店', radius: 500 }], list, { cityMonth: '202610', now: NOW })
    expect(r.hits).toHaveLength(0)
    expect(r.misses).toEqual([0])
  })
})

// ─────────────────────────────────────────────────────────────────────
// D. 源码守卫：SmartstepsPanel（地图侧栏单点购买）
// ─────────────────────────────────────────────────────────────────────
describe('D. SmartstepsPanel 源码守卫', () => {
  const exec = bodyOf(PANEL_SRC, 'async function executePurchase')

  it('D1 executePurchase 存在且够大（防止守卫在空串上假绿）', () => {
    expect(exec.length).toBeGreaterThan(800)
  })

  it('D2 逐圆 catch 必须区分网络层失败（断线 ≠ 业务失败）', () => {
    expect(PANEL_SRC).toMatch(/isUncertainPurchaseError/)
  })

  it('D3 必须真的调恢复编排 attemptRecovery', () => {
    expect(PANEL_SRC).toMatch(/attemptRecovery\(/)
  })

  it('D4 恢复命中必须按成功渲染（ok:true + recovered:true），否则 okCount=0 仍报失败', () => {
    expect(exec).toMatch(/ok:\s*true[\s\S]{0,240}recovered:\s*true/)
  })

  it('D5 查不到必须标 uncertain（⛔ 记成普通失败）', () => {
    expect(exec).toMatch(/uncertain:\s*true/)
  })

  it('D6 恢复流程 ⛔ 再发下单请求（只读履历）', () => {
    // 整个 script 里 POST /query 只允许出现在「正式下单」那一处
    // v1.13.521：正式下单改走 postSmartstepsQuery（其内部仅 1 次 axios.post），面板源码内 0 次
    const posts = PANEL_SRC.match(/axios\.post\(\s*['"]\/api\/smartsteps\/query['"]/g) || []
    const viaHelper = /await postSmartstepsQuery\(/.test(PANEL_SRC)
    expect(posts.length + (viaHelper ? 1 : 0)).toBe(1)
  })

  it('D7 汇总必须把 uncertainCount 传给文案（否则「结果未知」分支永不触发）', () => {
    expect(exec).toMatch(/emptyResultMessage\(\{[^}]*uncertainCount/)
  })

  /**
   * 🔴 源码守卫的已知盲区：它只查「有没有写」，查不出「写了但走不到」。
   *    实测把条件改成 `if (false && isNetworkLayerError(e))`，D2~D7 全绿 —— 假绿。
   *    所以这里额外钉死：断线判定的条件表达式必须是**裸调用**，⛔ 不许被任何
   *    前置条件短路（`false &&` / `&& false` / `&& !1` 都算）。
   */
  it('D8 断线判定不得被短路（条件必须就是 isUncertainPurchaseError(e) 本身）', () => {
    const m = exec.match(/if\s*\(([^)]*isUncertainPurchaseError\(e\)[^)]*)\)/)
    expect(m, '必须存在 if (... isUncertainPurchaseError(e) ...) 分支').not.toBeNull()
    expect(m[1].trim()).toBe('isUncertainPurchaseError(e)')
  })
})

/**
 * 剥注释（守卫断言前必做）。
 * 🔴 否则「注释里解释『不能说未消耗配额』」会被自己的守卫判成违规 —— 假红。
 * ⚠️ 行注释只剥行首 `//`（缩进后），避免误伤 `https://` 这类字符串。
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
}

// ─────────────────────────────────────────────────────────────────────
// E. 源码守卫：BatchSmartstepsDialog（批量购买）
// ─────────────────────────────────────────────────────────────────────
describe('E. BatchSmartstepsDialog 源码守卫', () => {
  const exec = bodyOf(BATCH_SRC, 'async function executeBatchQuery')
  const execCode = stripComments(exec)

  it('E1 executeBatchQuery 存在且够大', () => {
    expect(exec.length).toBeGreaterThan(800)
  })

  it('E2 必须区分网络层失败', () => {
    expect(BATCH_SRC).toMatch(/isUncertainPurchaseError/)
  })

  it('E3 必须有 uncertainCount 计数（断线且查不到 = 未知，不是"接口异常"）', () => {
    expect(execCode).toMatch(/uncertainCount/)
  })

  it('E4 「未消耗配额」⛔ 出现在有未知项时的路径上（那是断言，不是事实）', () => {
    const m = execCode.match(/if\s*\(\s*uncertainCount\s*>\s*0\s*\)\s*\{[\s\S]*?\n\s{4}\}/)
    expect(m, '必须存在 uncertainCount > 0 的独立分支').not.toBeNull()
    expect(m[0]).not.toMatch(/未消耗配额/)
    expect(m[0]).toMatch(/结果未知|履历/)
  })

  it('E5 未知项必须在「接口异常」之前单独汇报（顺序决定用户看到哪句）', () => {
    const iUnknownBranch = execCode.search(/if\s*\(\s*uncertainCount\s*>\s*0\s*\)/)
    const iApiFailTip = execCode.search(/批量查询失败：\$\{apiFailCount\}/)
    expect(iUnknownBranch).toBeGreaterThan(-1)
    expect(iApiFailTip).toBeGreaterThan(iUnknownBranch)
  })

  it('E6 回查只读：批量里 POST /query 只允许出现在下单循环一处', () => {
    const posts = BATCH_SRC.match(/axios\.post\(\s*['"]\/api\/smartsteps\/query['"]/g) || []
    expect(posts.length).toBe(1)
  })

  it('E7 批量必须做对账（reconcileUncertain），不能逐项狂查', () => {
    expect(BATCH_SRC).toMatch(/reconcileUncertain\(/)
  })

  // 与 D8 同因：源码守卫查不出「写了但走不到」，必须钉死条件不被短路
  it('E8 批量断线判定也不得被短路', () => {
    const m = exec.match(/if\s*\(([^)]*isUncertainPurchaseError\(e\)[^)]*)\)/)
    expect(m, '必须在 catch 里判 isUncertainPurchaseError(e)').not.toBeNull()
    expect(m[1].trim()).toBe('isUncertainPurchaseError(e)')
  })
})

// ─────────────────────────────────────────────────────────────────────
// F. 文案守卫：两个入口都必须有「去履历确认」的出口
// ─────────────────────────────────────────────────────────────────────
describe('F. 未知态文案', () => {
  it('F1 地图侧栏沿用统一 emptyResultMessage ⇒ 自然带「结果未知」', () => {
    expect(PANEL_SRC).toMatch(/emptyResultMessage\(/)
  })

  it('F2 批量必须有独立文案，且提到履历', () => {
    const m = BATCH_SRC.match(/结果未知[\s\S]{0,120}/)
    expect(m).not.toBeNull()
    expect(m[0]).toMatch(/履历/)
  })

  it('F3 网络层判据在 util 里唯一（三处共用，⛔ 各写一套）', () => {
    const defs = (PANEL_SRC + BATCH_SRC).match(/function\s+isNetworkLayerError/g) || []
    expect(defs.length).toBe(0)
  })
})

// ─────────────────────────────────────────────────────────────────────
// G. 「正在核对」loading 文案（v1.13.459）
// ─────────────────────────────────────────────────────────────────────
/**
 * 为什么必须有可见文案：回查要**等 8 秒**才拿到第二次履历。
 * 8 秒里界面如果还写着「查询中...」，用户的下一个动作就是**关弹窗再点一次购买**
 * —— 而这一单可能已经在服务端提交，等于双倍扣费。
 * 所以等待期间必须明确说出「网络中断 / 在核对服务端 / 别重复下单」。
 */
describe('G. 断线核对期间必须有可见文案', () => {
  it('G1 文案唯一真源在 util（组件里 ⛔ 各写一套硬编码）', () => {
    expect(typeof recoveryProgressText).toBe('function')
    const hard = (stripComments(PANEL_SRC) + stripComments(STORE_SRC) + stripComments(BATCH_SRC))
      .match(/网络中断，正在核对服务端结果/g) || []
    expect(hard.length, '组件里不得再硬编码该文案，统一调 recoveryProgressText()').toBe(0)
  })

  it('G2 文案必须说清三件事：断线、在核对、别重复下单', () => {
    const t = recoveryProgressText()
    expect(t).toMatch(/网络中断/)
    expect(t).toMatch(/核对服务端结果/)
    expect(t).toMatch(/勿重复下单/)
  })

  it('G3 有等待时才写秒数，且秒数随传参走（⛔ 写死常量）', () => {
    // 默认＝单点两次重试的累计等待（460 起 16 秒，覆盖 15 秒级落库）
    expect(recoveryProgressText()).toMatch(new RegExp(`约\\s*${Math.round(RECOVERY_TOTAL_WAIT_MS / 1000)}\\s*秒`))
    expect(recoveryProgressText(RECOVERY_RETRY_DELAY_MS)).toMatch(/约\s*8\s*秒/)
    // 单店入口只查一次、不等 ⇒ ⛔ 不许出现「秒」（否则用户白等）
    expect(recoveryProgressText(0)).not.toMatch(/秒/)
    expect(recoveryProgressText(5000)).toMatch(/约\s*5\s*秒/)
  })

  it('G4 批量：对账前置 recovering=true，且在 finally 复位（否则按钮永远停在核对中）', () => {
    const exec = stripComments(bodyOf(BATCH_SRC, 'async function executeBatchQuery'))
    expect(exec).toMatch(/recovering\.value\s*=\s*true/)
    expect(exec).toMatch(/finally\s*\{[\s\S]{0,240}recovering\.value\s*=\s*false/)
  })

  it('G5 批量：模板必须真的渲染提示条（写了变量不渲染＝假绿）', () => {
    expect(BATCH_SRC).toMatch(/v-if="recovering"/)
    expect(BATCH_SRC).toMatch(/\{\{\s*recoveryProgressText\(\)\s*\}\}/)
  })

  it('G6 批量：提示条必须是 live region（读屏也能听到在核对）', () => {
    const tip = BATCH_SRC.match(/<div[^>]*v-if="recovering"[\s\S]{0,200}?>/)
    expect(tip, '找不到 v-if="recovering" 的提示容器').not.toBeNull()
    expect(tip[0]).toMatch(/role="status"/)
  })

  it('G7 批量：核对中按钮文案必须换（⛔ 还写「查询中...」）', () => {
    expect(BATCH_SRC).toMatch(/recovering\s*\?\s*'核对中/)
  })

  it('G8 地图侧栏：purchaseProgress 必须用统一文案', () => {
    expect(stripComments(PANEL_SRC)).toMatch(/purchaseProgress\.value\s*=\s*recoveryProgressText\(\)/)
  })

  it('G9 门店详情：断线分支也要给出核对文案（该入口不等 8 秒 ⇒ 传 0）', () => {
    expect(stripComments(STORE_SRC)).toMatch(/purchaseProgress\.value\s*=\s*recoveryProgressText\(0\)/)
  })
})

// ─────────────────────────────────────────────────────────────────────
// H. 网关错误与「假成功」（v1.13.460）
// ─────────────────────────────────────────────────────────────────────
/**
 * 460 补的两个漏网（458/459 都没覆盖）：
 *
 * ① **502/504 是「带 response 的不确定」**。458 的判据是「没有 response ⇒ 断线」，
 *    但网关错误是 nginx 产生的、**有 response**：后端可能已经把事务提交并扣费，
 *    只是响应没送回来（pm2 重启 / OOM / 300s 超时）。旧判据把它当「确定失败」，
 *    于是弹「本次未消耗配额」—— 钱扣了却说没扣。
 * ② **恢复成功后 res 结构必须是查询结构**。`GET /purchase/:id` 返回的是履历行
 *    （数据在 `result_data`），而模板读 `res.data`。面板原先把履历行直接当 res ⇒
 *    提示「购买完成」，结果区却是「暂无数据」= 假成功。
 */
describe('H. 网关错误与恢复结构', () => {
  it('H1 无 response ⇒ 不确定（断线 / 499）', () => {
    expect(isUncertainPurchaseError({ message: 'Network Error' })).toBe(true)
    expect(isUncertainPurchaseError({})).toBe(true)
    expect(isUncertainPurchaseError(null)).toBe(true)
  })

  it('H2 502 / 503 / 504 ⇒ 不确定（后端可能已提交，只是响应没回来）', () => {
    for (const s of [502, 503, 504]) {
      expect(isUncertainPurchaseError({ response: { status: s } }), `status ${s}`).toBe(true)
    }
  })

  it('H3 4xx / 500 ⇒ 确定失败（后端明确拒绝，未扣费）', () => {
    for (const s of [400, 403, 429, 500]) {
      expect(isUncertainPurchaseError({ response: { status: s } }), `status ${s}`).toBe(false)
    }
  })

  it('H4 三个入口都用统一判据（⛔ 各自再写一份断线判定）', () => {
    for (const [name, src] of [['面板', PANEL_SRC], ['批量', BATCH_SRC], ['门店', STORE_SRC]]) {
      expect(stripComments(src), name).toMatch(/isUncertainPurchaseError\(/)
    }
  })

  it('H5 单点重试累计必须覆盖 15 秒落库 ⇒ ≥ 15000ms 且等于各段之和', () => {
    expect(RECOVERY_TOTAL_WAIT_MS).toBeGreaterThanOrEqual(15000)
    expect(RECOVERY_TOTAL_WAIT_MS).toBeLessThan(40000)
    expect(RECOVERY_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)).toBe(RECOVERY_TOTAL_WAIT_MS)
  })

  it('H6 批量等待必须用累计常量（⛔ 仍等单次 8 秒 ⇒ 15 秒落库必 miss）', () => {
    const exec = stripComments(bodyOf(BATCH_SRC, 'async function executeBatchQuery'))
    expect(exec).toMatch(/RECOVERY_TOTAL_WAIT_MS/)
  })

  it('H7 面板恢复必须构造查询结构（⛔ 把履历行当 res ⇒ 结果区「暂无数据」）', () => {
    const exec = stripComments(bodyOf(PANEL_SRC, 'async function executePurchase'))
    expect(exec, '⛔ res: rec.data —— 那是 /purchase/:id 的履历行，数据在 result_data 里').not.toMatch(/res:\s*rec\.data\b/)
    expect(exec).toMatch(/data:\s*rec\.data\?\.result_data/)
  })

  it('H8 面板恢复的 res 必须带 purchaseId、且不冒充缓存命中', () => {
    const exec = stripComments(bodyOf(PANEL_SRC, 'async function executePurchase'))
    const resBlock = exec.match(/res:\s*\{[\s\S]{0,300}?\}/)
    expect(resBlock, '找不到恢复分支里构造的 res 对象').not.toBeNull()
    expect(resBlock[0]).toMatch(/purchaseId:/)
    expect(resBlock[0]).toMatch(/fromCache:\s*false/)
    expect(resBlock[0]).toMatch(/recovered:\s*true/)
  })

  it('H9 履历里的失败单不得被认领（纵深防御，⛔ 只靠接口过滤 status）', () => {
    const failed = row({ id: 11, status: 'failed', quota_used: 0 })
    expect(matchRecentPurchase([failed], { radius: 500, cityMonth: '202610', now: NOW })).toBeNull()

    // 缺 status 字段的历史行仍应参与匹配（兼容老数据）
    const legacy = row({ id: 12 })
    delete legacy.status
    const hit = matchRecentPurchase([legacy], { radius: 500, cityMonth: '202610', now: NOW })
    expect(hit?.id).toBe(12)
  })
})
