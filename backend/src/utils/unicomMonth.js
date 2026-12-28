/**
 * 联通账期（cityMonth）的唯一来源 —— v1.13.457
 *
 * ── 为什么必须有这个模块 ─────────────────────────────────────────────────
 * 联通「哪几个月有数据」**只能问上游** `getCityMonth`（免费、不扣配额），
 * 且数据滞后当前约 2 个月（2026-12 实测：只有 2026-09 / 2026-10）。
 *
 * 历史上系统里有两套口径：
 *   ① 前端买数据时探一次 `/api/smartsteps/months`（正确）；
 *   ② 后端需要月的两处却**各自写「当前月 − 1」**（`districts.js::getLatestCityMonth`
 *      与 `smartsteps.js::latestMonthLocal`）。
 * 2026-12 起 ② 必然算出 `202611` —— 上游没有这个月 ⇒
 *   · 商圈洞察「刷新最新数据」永远返回「该商圈所选月份暂无人口数据」；
 *   · 智能选址账期选「默认最新可用」（＝不选）时，精算按 202611 取数 ⇒ 整轮跑空。
 *
 * 现在三处统一走本模块：先问上游，问不到才用日历兜底（当前月 − 2，与前端
 * `utils/smartstepsMonths.js::recentLocalMonths` 同一口径）。
 *
 * 🔴 边界（别越界）：
 *   · 本模块**不发计费请求** —— 只调 `getAuthorization`（发 token）与 `getCityMonth`（查月份），
 *     两者都不查数据、不产生人口配额消耗；
 *   · 不碰数据库、不碰配额、不读 req。
 */
import { SMARTSTEPS_API_KEY } from '../config.js'
import { fetchWithTimeout } from './httpTimeout.js'

const BASE_URL = 'https://jm-odp.smartsteps.com/febs'

/** 月份清单缓存时长：上游一个月才变一次，6 小时足够新，也免得每次点刷新都探一次 */
const MONTH_TTL_MS = 6 * 60 * 60 * 1000
/** token 缓存 9 分钟（联通 token 约 10 分钟有效期；smartsteps.js 那份是 540s，同口径） */
const TOKEN_TTL_MS = 9 * 60 * 1000

/**
 * 🔴 v1.13.509：免费探测（getToken / getCityMonth）单独用短超时。
 *   原先复用的是 httpTimeout.js 的默认 15s 超时，而 Node 内置 undici 对 TCP 建连自带 10s 硬超时
 *   ⇒ 上游一抖动，每个请求先干等 10s（508 实测探针 10.6s = 10s 建连超时 + 0.6s 业务）。
 *   正常实测该接口 ~0.4s，3s 足够；单跳 3s（两跳最坏 6s，常见第一跳就断）。
 */
const MONTH_PROBE_TIMEOUT_MS = 3000
/**
 * 🔴 v1.13.509：探测失败负缓存 30s —— 抖动期间只让第一个请求等，后面 30s 内直接 fail-open
 *   （⛔ 不再每个请求各等一次）。force=true 可绕过（排查用）。
 */
const MONTH_FAIL_BACKOFF_MS = 30 * 1000

/** `YYYY-MM` / `YYYYMM` → `YYYYMM`；非法返回 null */
export function normalizeCityMonth(value) {
  const s = String(value ?? '').trim()
  const m = s.match(/^(\d{4})-?(\d{1,2})$/)
  if (!m) return null
  const month = parseInt(m[2], 10)
  if (month < 1 || month > 12) return null
  return `${m[1]}${String(month).padStart(2, '0')}`
}

/** 形如 `YYYYMM` 的月份 → `2026年10月` */
export function cityMonthLabel(value) {
  const v = normalizeCityMonth(value)
  if (!v) return ''
  return `${v.slice(0, 4)}年${parseInt(v.slice(4, 6), 10)}月`
}

/**
 * 账期闸门的「历史月候选」判定（v1.13.533；v1.13.534 从 smartsteps.js 移到本模块，
 * 供 /query、/population 与 site-select /rank 共用 —— 测试会整模块 mock smartsteps，
 * 从那里命名导入会变成 undefined ⇒ 闸门静默失效）。
 *   · 探测成功且 wanted 在联通实测月列表里 ⇒ 实时月（candidate=false）；
 *   · wanted 不在实测月列表（含 ok:false 的明确拒绝）⇒ candidate=true；
 *   · 探测失败 fail-open（ok:true 但 months 为空/不含 wanted）⇒ candidate=true：
 *     ⛔ 不允许把历史月混进实时月路径（否则可能误调上游、且漏掉已购库存排除）。
 *     （调用方据此再判是否库存月：/query、/population 走历史月；site-select 直接拒绝）
 *   · wanted 为空 ⇒ 不进入（沿用补最新月原逻辑）。
 */
export function historyMonthCandidate(monthCheck, rawMonth) {
  const wanted = normalizeCityMonth(rawMonth)
  if (!wanted) return { wanted: '', candidate: false }
  const months = Array.isArray(monthCheck?.months) ? monthCheck.months : []
  const inLiveList = months.some((m) => String(m?.value ?? m) === wanted)
  if (monthCheck?.ok !== false) {
    if (inLiveList) return { wanted, candidate: false }
    // 探测失败 fail-open：仅“确实配置了联通 Key”的环境才把库存月强制走历史月
    // （未配 Key 的本地/单测环境保持原有 fail-open，不改变既有调用方行为）
    return { wanted, candidate: !!SMARTSTEPS_API_KEY }
  }
  return { wanted, candidate: true }
}

/**
 * 日历兜底月：**当前月 − 2**。
 * ⚠️ 这是「猜」不是「测」，只在上游探测失败时用（宁可给出一个大概能用的月，
 *    也不要让商圈刷新/精算直接 500）。改这个数字前先看联通实际滞后几个月。
 */
export function calendarFallbackMonth(now = new Date()) {
  let month = now.getMonth() + 1 - 2
  let year = now.getFullYear()
  while (month <= 0) { month += 12; year -= 1 }
  return `${year}${String(month).padStart(2, '0')}`
}

let tokenCache = { value: '', at: 0 }
let monthCache = { months: [], raw: [], at: 0 }
/** v1.13.509：最近一次探测失败的时刻与原因（负缓存用；成功即清零） */
let monthFailAt = 0
let monthFailError = ''

async function getToken() {
  const now = Date.now()
  if (tokenCache.value && now - tokenCache.at < TOKEN_TTL_MS) return tokenCache.value
  const res = await fetchWithTimeout(
    `${BASE_URL}/server/openApi/getAuthorization?key=${encodeURIComponent(SMARTSTEPS_API_KEY)}`,
    { method: 'GET', headers: { 'Content-Type': 'application/json' } },
    MONTH_PROBE_TIMEOUT_MS
  )
  if (!res.ok) throw new Error(`获取Token失败: ${res.status}`)
  const json = await res.json()
  if (json?.code !== 200 || !json.data) throw new Error('Token响应异常')
  tokenCache = { value: json.data, at: now }
  return json.data
}

/**
 * 探测联通可用数据月份（最新在前）。
 * @param {{force?:boolean}} opts force=true 时忽略 6h 缓存（排查用）
 * @returns {Promise<{ok:true, months:Array<{value:string,label:string}>, raw:Array, cached:boolean}
 *                  | {ok:false, error:string}>}
 */
export async function fetchCityMonths({ force = false } = {}) {
  // 没配 Key ⇒ 直接报不可用（也保证单测环境不会误打外网）
  if (!SMARTSTEPS_API_KEY) return { ok: false, error: '未配置 SMARTSTEPS_API_KEY' }

  const now = Date.now()
  if (!force && monthCache.months.length && now - monthCache.at < MONTH_TTL_MS) {
    return { ok: true, months: monthCache.months, raw: monthCache.raw, cached: true }
  }
  // v1.13.509：负缓存 —— 刚失败过（30s 内）⛔ 不再重试；手里有旧列表就先用旧值（stale）
  if (!force && monthFailAt && now - monthFailAt < MONTH_FAIL_BACKOFF_MS) {
    if (monthCache.months.length) {
      return { ok: true, months: monthCache.months, raw: monthCache.raw, cached: true, stale: true }
    }
    return { ok: false, error: monthFailError || '数据月份探测刚失败' }
  }

  try {
    const token = await getToken()
    const res = await fetchWithTimeout(
      `${BASE_URL}/server/openApi/getCityMonth`,
      { method: 'GET', headers: { 'Content-Type': 'application/json', authorization: token } },
      MONTH_PROBE_TIMEOUT_MS
    )
    if (!res.ok) throw new Error(`查询数据月份失败: ${res.status}`)
    const json = await res.json()
    if (json?.code !== 200) throw new Error('数据月份响应异常')
    const raw = Array.isArray(json.data) ? json.data : []

    const months = raw
      .map((m) => normalizeCityMonth(m))
      .filter(Boolean)
      .map((v) => ({ value: v, label: cityMonthLabel(v) }))
      .sort((a, b) => b.value.localeCompare(a.value))
      .filter((m, i, arr) => i === 0 || m.value !== arr[i - 1].value)

    monthCache = { months, raw, at: now }
    monthFailAt = 0
    monthFailError = ''
    return { ok: true, months, raw, cached: false }
  } catch (e) {
    monthFailAt = Date.now()
    monthFailError = e?.message || String(e)
    console.warn(`[unicomMonth] 月份探测失败（超时 ${MONTH_PROBE_TIMEOUT_MS}ms），${MONTH_FAIL_BACKOFF_MS / 1000}s 内不重试: ${monthFailError}`)
    // v1.13.509：stale-on-error —— 还有过期的旧月份列表就先用旧值校验（好过没有）
    if (monthCache.months.length) {
      return { ok: true, months: monthCache.months, raw: monthCache.raw, cached: true, stale: true }
    }
    return { ok: false, error: monthFailError }
  }
}

/**
 * 最新可用数据月。探测失败 ⇒ 日历兜底（当前月 − 2）。
 * @returns {Promise<string>} `YYYYMM`
 */
export async function resolveLatestCityMonth() {
  const r = await fetchCityMonths()
  if (r.ok && r.months.length) return r.months[0].value
  return calendarFallbackMonth()
}

/**
 * 校验一个客户端传来的账期，并把它归一成「真正会去查的月」。
 *
 * 语义（🔴 逐条都别改）：
 *   · 传空 ⇒ 补成**最新实测月**（前端「默认最新可用」才名副其实；日历兜底也走这里）；
 *   · 传了实测列表里的月 ⇒ 原样放行；
 *   · 传了列表外的月（如上游还没出数的 202611）⇒ **拒绝**，并回可选月，
 *     避免白跑一趟上游（空数据虽不扣配额，但用户看到的是「无数据」而不是「你选错月了」）；
 *   · 探测本身失败（上游挂了/没配 Key）⇒ **放行**（fail-open）：宁可少拦一次，
 *     也不能因为一个免费探测接口故障就把付费功能整体挡死。
 *
 * @param {string} input 客户端传入的账期
 * @returns {Promise<{ok:true, month:string, probe:'ok'|'failed', months:Array}
 *                  | {ok:false, message:string, months:Array}>}
 */
export async function checkCityMonth(input) {
  const wanted = normalizeCityMonth(input)
  const probe = await fetchCityMonths()

  if (!probe.ok) {
    return {
      ok: true,
      month: wanted || calendarFallbackMonth(),
      probe: 'failed',
      months: []
    }
  }

  const months = probe.months
  if (!months.length) {
    return {
      ok: true,
      month: wanted || calendarFallbackMonth(),
      probe: 'failed',
      months: []
    }
  }

  const allowed = months.map((m) => m.value)
  // v1.13.509：stale（探测失败、用旧列表校验）如实标 failed —— 语义上仍是「没探到」
  const probeState = probe.stale ? 'failed' : 'ok'
  if (!wanted) {
    return { ok: true, month: allowed[0], probe: probeState, months }
  }
  if (allowed.includes(wanted)) {
    return { ok: true, month: wanted, probe: probeState, months }
  }
  return {
    ok: false,
    months,
    message: `联通暂无 ${cityMonthLabel(wanted)} 的数据，可选：${months.map((m) => m.label).join(' / ')}`
  }
}

/** 测试用：清空模块内缓存（⛔ 生产代码不要调） */
export function __resetUnicomMonthCache() {
  tokenCache = { value: '', at: 0 }
  monthCache = { months: [], raw: [], at: 0 }
  monthFailAt = 0
  monthFailError = ''
}
