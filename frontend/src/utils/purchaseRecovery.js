/**
 * 购买断线恢复 —— v1.13.458
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────
 * 2026-12-06 17:10，youshi 在「星空广场店」买 500m / 202610 的联通人口：
 *   · nginx 对 `POST /api/smartsteps/query` 记 **499**（客户端先断开）；
 *   · 后端 15 秒后照常提交事务：`purchases id=10`、`status='active'`、`quota_used=1`、
 *     缓存已写、平台池 2380→2379；
 *   · 前端 axios 抛 network error ⇒ 逐圆 catch 记成失败 ⇒ 弹「本次未消耗配额」。
 * 结果：**钱扣了、数据买了，却告诉用户失败**。用户若重买，虽然同参数会先命中缓存
 * （`findCache` 在配额闸之前，0 费用），但这条错误提示本身就是在误导决策。
 *
 * ── 本模块只做三件纯逻辑的事（⛔ 不 import vue/axios，Node 里可直接测）──────
 *   ① `isNetworkLayerError`：区分「响应丢了」（无 response）与「业务拒绝」（有 4xx/5xx）；
 *   ② `parseServerUtc`：`purchases.created_at` 是 SQLite `CURRENT_TIMESTAMP`，**UTC 无后缀**，
 *      按本地时区解析会差 8 小时 ⇒ 刚买的单会被当成"两小时前"→ 永远匹配不上；
 *   ③ `matchRecentPurchase`：按「半径 + 账期 + 时间窗」在履历里找本次的那一单。
 *
 * ⚠️ 时间窗刻意只有 2 分钟：太短盖不住上游慢（本次 15 秒，且带重试会更久），
 *    太长会把用户几分钟前的正常购买误当成本次结果（那等于给他看错数据）。
 */

/** 恢复窗口：2 分钟（覆盖上游 15s 级延迟 + 回查往返，且不至于认错单） */
export const NETWORK_RECOVERY_WINDOW_MS = 2 * 60 * 1000

/**
 * 回查重试延迟（v1.13.459）。
 *
 * 断线那一刻，后端往往**还没提交事务**（本次事故里 nginx 499 在 17:10:28，
 * 落库在 17:10:43 —— 差 15 秒）。所以立即查履历多半是空的，
 * 必须等一会儿再查一次。8 秒是折中：覆盖大部分 15 秒级延迟，
 * 又不至于让用户以为页面卡死（等待期间界面显示「正在核对」）。
 */
export const RECOVERY_RETRY_DELAY_MS = 8000

/**
 * 单点恢复的重试序列（v1.13.460）：两次，累计 16 秒。
 *
 * 459 只有一次 8 秒。实测（youshi 12-06 17:10）：nginx 499 在 17:10:28，
 * 后端落库在 17:10:43 —— **差 15 秒**。只等 8 秒的话，第二次回查必然还是空，
 * 只能落到「结果未知」，用户仍要自己去履历翻。
 * ⇒ 再加一次（0s / 8s / 16s）。查询上限 3 次，⛔ 无限重试。
 */
export const RECOVERY_RETRY_DELAYS_MS = [8000, 8000]

/** 单点恢复的累计等待（文案秒数、批量对账等待都用它） */
export const RECOVERY_TOTAL_WAIT_MS = RECOVERY_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)

/**
 * 断线核对期间给用户看的文案（**唯一真源**，三个购买入口共用）—— v1.13.459。
 *
 * 为什么非要有它：回查要等 8 秒才拿到第二次履历。这 8 秒里如果界面还写着
 * 「查询中...」，用户的下一个动作就是**关掉弹窗再买一次** —— 而这一单很可能
 * 已经在服务端提交并扣费，等于**双倍扣费 + 两条履历**。
 * ⇒ 必须明说：断线了、在核对、**别重复下单**。
 *
 * @param {number} [waitMs] 本次核对实际要等的毫秒数；`0` ⇒ 立即返回、不带秒数
 *   （门店详情入口只查一次不重试，写「约 8 秒」会让用户白等）
 * @returns {string}
 */
export function recoveryProgressText(waitMs = RECOVERY_TOTAL_WAIT_MS) {
  const ms = Number(waitMs)
  if (!(ms > 0)) return '网络中断，正在核对服务端结果…'
  return `网络中断，正在核对服务端结果…（约 ${Math.round(ms / 1000)} 秒，请勿重复下单）`
}

/** 允许的时钟偏差（服务器比本机快一点点不算"未来单"） */
const CLOCK_SKEW_MS = 60 * 1000

/**
 * 是不是「网络层」失败（断线 / 499 / 超时 / 主动取消）？
 * 判据：**没有 `response`**。有 response 的一律是业务结果（配额闸 400、上游 500…），
 * 那些是确定的「未扣费/已返还」，⛔ 不能当断线处理。
 *
 * @param {any} err axios 的 error 对象
 * @returns {boolean}
 */
export function isNetworkLayerError(err) {
  if (!err || typeof err !== 'object') return false
  return !err.response
}

/**
 * 购买请求「结果不确定」判据（v1.13.460）—— **三个购买入口共用**。
 *
 * 458/459 只认「没有 response」＝断线。但网关错误是 nginx 产生的、**带 response**：
 *
 *   502 Bad Gateway            后端重启 / 崩溃，请求**可能已处理完并提交**
 *   503 Service Unavailable    后端暂不可用（pm2 正在重启）
 *   504 Gateway Timeout        nginx 300s 超时，后端可能仍在跑、也可能已提交
 *
 * 这三种都不允许断言「未扣费」——旧判据把它们归成「确定失败」，
 * 于是一边扣了费、一边告诉用户「本次未消耗配额」，用户再买就是双倍扣费。
 *
 * ⛔ 400 / 403 / 429 / 500 仍是**确定失败**：那是后端自己给出的业务答复
 *    （500 走 `routes/smartsteps.js` 的 catch：只回错误、不写库、不扣费）。
 *
 * @param {any} err axios 的 error 对象
 * @returns {boolean} true ⇒ 必须回查履历，⛔ 不许断言失败
 */
export function isUncertainPurchaseError(err) {
  // 连 error 对象都没有（调用方没传）⇒ 按未知处理，往「去履历确认」引导
  if (!err || typeof err !== 'object') return true
  if (!err.response) return true
  const status = Number(err.response.status)
  return status === 502 || status === 503 || status === 504
}

/**
 * 服务器时间串（`YYYY-MM-DD HH:mm:ss`，UTC，无时区后缀）→ epoch 毫秒。
 * 解析失败返回 `NaN`（调用方按「不可用」处理，⛔ 不要兜底成 now —— 那会误判成刚买）。
 *
 * @param {string} value
 * @returns {number}
 */
export function parseServerUtc(value) {
  if (!value || typeof value !== 'string') return NaN
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (!m) return NaN
  return Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6])
  )
}

/** `radius` 列的三种历史存法：`"[500]"` / `500` / `"500"` */
function radiusValues(raw) {
  if (raw === null || raw === undefined) return []
  if (Array.isArray(raw)) return raw.map(Number).filter(Number.isFinite)
  if (typeof raw === 'number') return Number.isFinite(raw) ? [raw] : []
  const s = String(raw).trim()
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s)
      return Array.isArray(arr) ? arr.map(Number).filter(Number.isFinite) : []
    } catch {
      return []
    }
  }
  const n = Number(s)
  return Number.isFinite(n) ? [n] : []
}

/**
 * 在「履历」里找本次断线前刚生成的那一单。
 *
 * @param {Array} purchases `/api/purchase/by-store/:name` 或 `/api/purchase/history` 的 `purchases`（DESC）
 * @param {object} opts
 * @param {number} opts.radius         本次买的半径（米）
 * @param {string} opts.cityMonth      本次的账期（YYYYMM）
 * @param {string} [opts.storeName]    本次的门店名；**非空时只认同名店**（批量必须按店区分）。
 *                                     空串 / null / undefined ⇒ 不按门店过滤（地图侧栏可能没填门店名）。
 * @param {number} [opts.now]          当前时间（毫秒，测试注入）
 * @param {number} [opts.windowMs]     恢复窗口，默认 2 分钟
 * @returns {object|null} 命中的履历行（最新一条）或 null
 */
export function matchRecentPurchase(purchases, { radius, cityMonth, storeName, now = Date.now(), windowMs = NETWORK_RECOVERY_WINDOW_MS } = {}) {
  const list = Array.isArray(purchases) ? purchases : []
  const want = Number(radius)
  if (!Number.isFinite(want) || !Number.isFinite(now)) return null

  // 🔴 v1.13.459：批量场景必须按门店区分，否则「A 店断线」会被「B 店刚买好的同半径同月份」冒领
  const wantStore = storeName === null || storeName === undefined ? '' : String(storeName).trim()

  const hits = []
  for (const p of list) {
    if (!p) continue
    // 🔴 v1.13.460 纵深防御：接口目前三处 SQL 都写死 `status='active'`（`/history`、
    //   `/by-store/:name`、`/:id`），但把这层依赖全押在服务端是脆弱的 —— 哪天有人为了
    //   展示失败单而开 `includeFailed` 复用本函数，「失败单」就会被认领成「本次成功」，
    //   用户看到「购买完成」、结果却是一片空（比误报失败更危险：他会拿空数据做决策）。
    //   缺 `status` 字段的老数据照旧参与匹配（兼容历史行）。
    if (p.status && String(p.status) !== 'active') continue
    if (cityMonth && String(p.city_month || '') !== String(cityMonth)) continue
    if (wantStore && String(p.store_name || '').trim() !== wantStore) continue
    if (!radiusValues(p.radius).includes(want)) continue
    const ts = parseServerUtc(p.created_at)
    if (!Number.isFinite(ts)) continue
    const age = now - ts
    if (age > windowMs || age < -CLOCK_SKEW_MS) continue
    hits.push({ row: p, ts })
  }
  if (hits.length === 0) return null
  hits.sort((a, b) => b.ts - a.ts)
  return hits[0].row
}

/**
 * 单点恢复编排：**立即查一次 → 等一会儿再查一次**。
 *
 * 为什么要有第二次：断线时后端事务常常还没 commit（本次事故差 15 秒）。
 * 只查一次 ⇒ 必然是"结果未知"，用户仍要自己去履历翻。
 *
 * ⚠️ 全程**只读**：`fetchList` / `fetchDetail` 由调用方注入，本模块 ⛔ 碰 axios，
 *    也绝不发 `POST /smartsteps/query`（那就是二次下单、二次扣费）。
 *
 * @param {object} opts
 * @param {number} opts.radius
 * @param {string} opts.cityMonth
 * @param {string} [opts.storeName]
 * @param {() => Promise<Array>} opts.fetchList   取履历行
 * @param {(id:number) => Promise<object>} opts.fetchDetail  取完整结果
 * @param {() => number} [opts.now]
 * @param {number} [opts.windowMs]
 * @param {number[]} [opts.retryDelaysMs]  重试间隔序列（默认 `RECOVERY_RETRY_DELAYS_MS` = 8s+8s）
 * @param {number} [opts.retryDelayMs]     单值兼容入口（459 的调用方）；传 0 ⇒ 只查一次
 * @param {(ms:number) => Promise<void>} [opts.wait]
 * @returns {Promise<{data:object,purchaseId:number}|null>}
 */
export async function attemptRecovery({
  radius,
  cityMonth,
  storeName,
  fetchList,
  fetchDetail,
  now = Date.now,
  windowMs = NETWORK_RECOVERY_WINDOW_MS,
  retryDelaysMs,
  retryDelayMs,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
} = {}) {
  const once = async () => {
    let list
    try {
      list = await fetchList()
    } catch {
      return null
    }
    const hit = matchRecentPurchase(list, { radius, cityMonth, storeName, now: now(), windowMs })
    if (!hit) return null
    try {
      const data = await fetchDetail(hit.id)
      if (!data) return null
      return { data, purchaseId: hit.id }
    } catch {
      // 已经确认"这一单存在"但拿不到详情 ⇒ 宁可说未知，也不拿空结果冒充成功
      return null
    }
  }

  const first = await once()
  if (first) return first

  // 兼容两种入参：数组（460 起的正常路径）/ 单值（459 调用方，传 0 ⇒ 只查一次）
  const delays = Array.isArray(retryDelaysMs)
    ? retryDelaysMs
    : (retryDelayMs === undefined ? RECOVERY_RETRY_DELAYS_MS : [retryDelayMs])

  for (const d of delays) {
    const ms = Number(d)
    if (!(ms > 0)) continue
    try {
      await wait(ms)
    } catch {
      return null
    }
    const hit = await once()
    if (hit) return hit
  }
  return null
}

/**
 * 批量场景对账：**一次履历快照，认领多笔未知项**。
 *
 * 批量里逐项回查会打 N 次接口（且每项都要等 15 秒），不可接受。
 * 这里改成：循环结束后等一次、取一次 `/history`，按「店名 + 半径 + 账期 + 时间窗」
 * 把未知项一次性认领回来。
 *
 * ⚠️ 一笔履历**只能被认领一次**（`used` 集合）—— 否则两笔同参数 pending 会同时
 *    指向同一行，用户以为两条都买到了。
 *
 * @param {Array<{index:number,storeName:string,radius:number}>} pending
 * @param {Array} historyList  `/api/purchase/history` 的 `purchases`
 * @param {object} opts
 * @param {string} opts.cityMonth
 * @param {number} [opts.now]
 * @param {number} [opts.windowMs]
 * @returns {{hits: Array<{index:number,row:object}>, misses: number[]}}
 */
export function reconcileUncertain(pending, historyList, { cityMonth, now = Date.now(), windowMs = NETWORK_RECOVERY_WINDOW_MS } = {}) {
  const list = Array.isArray(pending) ? pending : []
  const hits = []
  const misses = []
  const used = new Set()

  for (const p of list) {
    const hit = matchRecentPurchase(historyList, {
      radius: p?.radius,
      cityMonth,
      storeName: p?.storeName,
      now,
      windowMs
    })
    if (hit && !used.has(hit.id)) {
      used.add(hit.id)
      hits.push({ index: p.index, row: hit })
    } else {
      misses.push(p?.index)
    }
  }
  return { hits, misses }
}
