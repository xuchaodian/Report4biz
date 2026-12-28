import api from './api'

// 联通 getData 规格：只受理「以数据最新月为锚的最近 2 个月」数据（2026-09 实测：最新可用 202607/202606）。
// 因此可选数据年月 = 后端 /smartsteps/months 实测月（联通 getCityMonth，免费探测）截取前 AVAILABLE_TOP 项。
// 注意：不得以「日历当前月」推算（数据通常滞后约 2 个月，日历推算会让用户选到无数据月），
// 也不得向更早历史月展开（无数据月查询 = 60元/次 无效调用风险）。
const AVAILABLE_TOP = 2

// 月份值 → { value: 'YYYYMM', label: 'YYYY年M月' }；非法返回 null
function toMonthItem(v) {
  const s = String(v ?? '').trim()
  if (!/^\d{6}$/.test(s)) return null
  const y = s.slice(0, 4)
  const m = parseInt(s.slice(4, 6), 10)
  if (m < 1 || m > 12) return null
  return { value: s, label: `${y}年${m}月` }
}

// 本地估算兜底（联通探测接口不可达时，仍保证 UI 可用）：
// 按「数据通常滞后当前约 2 个月」估算，以「当前自然月 −2」为最新锚向前取 count 个，最新在前。
function recentLocalMonths(count = AVAILABLE_TOP) {
  const now = new Date()
  const out = []
  const anchor = now.getMonth() + 1 - 2 // 锚 = 当前月 −2（0/负数跨年处理）
  for (let i = 0; i < count; i++) {
    let month = anchor - i
    let year = now.getFullYear()
    if (month <= 0) {
      month += 12
      year -= 1
    }
    out.push(toMonthItem(`${year}${String(month).padStart(2, '0')}`))
  }
  return out.filter(Boolean)
}

/**
 * 拉取可选数据月份（免费探测，不占调用次数）
 * 主路径：后端 /api/smartsteps/months（联通 getCityMonth 实测可拉月，最新在前）→ 归一化后截取前 2 项。
 * 失败/为空时降级 recentLocalMonths(2)（本地估算，不阻断功能）。
 * @returns {Promise<Array<{value: string, label: string}>>} 最新在前，最多 AVAILABLE_TOP 项
 */
export async function fetchAvailableMonths() {
  try {
    const res = await api.get('/smartsteps/months')
    if (res?.months?.length) {
      const months = res.months
        .map((m) => toMonthItem(m?.value ?? m?.month ?? m))
        .filter(Boolean)
        // 后端已按 value 降序 + 去重，此处再保险一次
        .sort((a, b) => String(b.value).localeCompare(String(a.value)))
        .filter((m, i, arr) => i === 0 || m.value !== arr[i - 1].value)
        .slice(0, AVAILABLE_TOP)
      if (months.length) return months
    }
    console.warn('可用数据月份为空，使用本地估算:', res)
  } catch (e) {
    console.warn('获取可用数据月份失败，使用本地估算:', e?.message || e)
  }
  return recentLocalMonths()
}

/**
 * 拉取「当前圆有库存的历史月」（v1.13.526，只认 legacy_reports）
 * - 只有传了点位 + 半径才查；后端只返回该点该半径 1km 内确有货、且不在上游可选月里的月份
 * - 无货返回 []（前端据此**不显示**历史月选项 → 用户选不到无货月）
 * - 失败时静默降级为 []（不影响联通最近两个月的正常选择）
 * @param {{lng:number, lat:number, radii:number[]}} opts
 * @returns {Promise<Array<{value:string, label:string}>>} 最新在前
 */
export async function fetchHistoryMonths({ lng, lat, radii } = {}) {
  try {
    const x = Number(lng)
    const y = Number(lat)
    const list = (Array.isArray(radii) ? radii : [radii]).map(Number).filter((n) => Number.isFinite(n) && n > 0)
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0) || !list.length) return []
    const res = await api.get('/smartsteps/months', { params: { lng: x, lat: y, radii: list.join(',') } })
    const seen = new Set()
    const out = []
    for (const raw of res?.historyMonths || []) {
      const it = toMonthItem(raw?.value ?? raw)
      if (!it || seen.has(it.value)) continue
      seen.add(it.value)
      const radii = (Array.isArray(raw?.radii) ? raw.radii : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0)
      out.push({ ...it, radii })
    }
    out.sort((a, b) => String(b.value).localeCompare(String(a.value)))
    return out
  } catch (e) {
    console.warn('获取历史库存月份失败:', e?.message || e)
    return []
  }
}

// 半径输入框可填范围（与前端 el-input-number min/max 一致）：0.32~5 公里
const HISTORY_MIN_RADIUS_M = 320
const HISTORY_MAX_RADIUS_M = 5000

/**
 * v1.13.532：把「月份 + 半径档」摊平成「过往年月」下拉的库存记录选项。
 *   · 每条选项 = 一条可直接购买的库存记录（month + radius），label 直接显示「年月（半径）」；
 *   · 只保留半径框可填的档位（320~5000 米）；同月多档各占一项；
 *   · 按月倒序、同月半径升序，便于先看到最近月份。
 * @param {Array<{value?:string,label?:string,radii?:number[]}>} offers
 * @returns {Array<{value:string, month:string, monthLabel:string, radius:number, label:string}>}
 */
export function buildHistoryRecords(offers = []) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(offers) ? offers : []) {
    const it = toMonthItem(raw?.value ?? raw)
    if (!it) continue
    const monthLabel = raw?.label || it.label
    const radii = (Array.isArray(raw?.radii) ? raw.radii : [])
      .map(Number)
      .filter((r) => Number.isFinite(r) && r >= HISTORY_MIN_RADIUS_M && r <= HISTORY_MAX_RADIUS_M)
    for (const radius of radii) {
      const value = `${it.value}|${radius}`
      if (seen.has(value)) continue
      seen.add(value)
      out.push({
        value,
        month: it.value,
        monthLabel,
        radius,
        label: `${monthLabel}（${(radius / 1000).toFixed(2)} 公里）`
      })
    }
  }
  out.sort((a, b) => String(b.month).localeCompare(String(a.month)) || a.radius - b.radius)
  return out
}

/**
 * 拉取「该点位附近任意半径档的历史库存」（v1.13.530，仅用于提示）
 * - 解决：历史月严格按同半径匹配，而门店/圈选默认半径是 0.5/1/1.5/2 公里；
 *   若某月库存只在 4 公里档（如浦江生活广场 2026-06），用户看不到选项、也不知道原因。
 * - 与 fetchHistoryMonths 不同：不传 radii，后端返回该点 1km 内所有半径档的可售历史月及 radii 列表；
 *   前端仅对「当前半径下选不到」的月份展示提示，绝不改变同半径成交规则。
 * - 失败静默降级为 []。
 * @param {{lng:number, lat:number}} opts
 * @returns {Promise<Array<{value:string, label:string, radii:number[]}>>}
 */
export async function fetchHistoryOffers({ lng, lat } = {}) {
  try {
    const x = Number(lng)
    const y = Number(lat)
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return []
    const res = await api.get('/smartsteps/months', { params: { lng: x, lat: y, withOffers: 1 } })
    const seen = new Set()
    const out = []
    for (const raw of res?.historyOffers || []) {
      const it = toMonthItem(raw?.value ?? raw)
      if (!it || seen.has(it.value)) continue
      seen.add(it.value)
      const radii = (Array.isArray(raw?.radii) ? raw.radii : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0)
      out.push({ ...it, radii })
    }
    out.sort((a, b) => String(b.value).localeCompare(String(a.value)))
    return out
  } catch (e) {
    console.warn('获取附近历史库存档位失败:', e?.message || e)
    return []
  }
}

export default fetchAvailableMonths
