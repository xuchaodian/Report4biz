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
 * 在「该门店的购买履历」里找本次断线前刚生成的那一单。
 *
 * @param {Array} purchases `/api/purchase/by-store/:name` 返回的 `purchases`（DESC）
 * @param {object} opts
 * @param {number} opts.radius         本次买的半径（米）
 * @param {string} opts.cityMonth      本次的账期（YYYYMM）
 * @param {number} [opts.now]          当前时间（毫秒，测试注入）
 * @param {number} [opts.windowMs]     恢复窗口，默认 2 分钟
 * @returns {object|null} 命中的履历行（最新一条）或 null
 */
export function matchRecentPurchase(purchases, { radius, cityMonth, now = Date.now(), windowMs = NETWORK_RECOVERY_WINDOW_MS } = {}) {
  const list = Array.isArray(purchases) ? purchases : []
  const want = Number(radius)
  if (!Number.isFinite(want) || !Number.isFinite(now)) return null

  const hits = []
  for (const p of list) {
    if (!p) continue
    if (cityMonth && String(p.city_month || '') !== String(cityMonth)) continue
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
