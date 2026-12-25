/**
 * 联通取数「1km 内附近存档」确认流程 —— v1.13.521（后端 P1 探针的配套前端）
 * ---------------------------------------------------------------
 * 规则（后端 utils/nearbyReuse.js 的 P1）：
 *   · 严格命中（几何容差 / 同名门店 / 同 AOI·POI）⇒ 后端直接成交，返回普通成功响应，不弹框；
 *   · 未严格命中、但 1km 内有同月同半径同服务覆盖的存档 ⇒ 后端**不静默成交**，
 *     回 `code:'near_reuse_confirm'` + `nearReuseCandidate`（只含距离/半径/账期）；
 *   · 前端弹框说明「附近有该月历史数据：附近 X 米有 YYYY年M月 数据，使用需消耗 1 次」，用户确认后带
 *     `acceptNearReuse:true` 重发 ⇒ 后端按 confirm 成交（扣 1 次、不扣池、不调上游）。
 *
 * 🔴 为什么必须用户确认：候补的圆心偏移可能远大于几何容差（≤1km），是「附近」而非「同点」
 *    的聚合数据；口径差异必须让用户知情，不能像严格命中那样静默复用。
 * 🔴 只有显式带 `allowNearReuseConfirm:true` 才会收到确认码；旧调用方/批量入口行为不变。
 * 🔴 取消 = 本次该圆不购买（不扣费、不调上游）；不自动改成「照常花 1 次实时取数」。
 *
 * 依赖（axios / element-plus）按需加载并支持注入（第二个参数），便于行为单测无需挂载 UI 库。
 */
export const NEAR_REUSE_CONFIRM_CODE = 'near_reuse_confirm'

export function isNearReuseConfirm(data) {
  return !!data && data.code === NEAR_REUSE_CONFIRM_CODE && !!data.nearReuseCandidate
}

/** YYYYMM → 「YYYY年M月」；非法格式原样返回 */
export function formatNearReuseMonth(month) {
  const m = String(month || '')
  if (!/^\d{6}$/.test(m)) return m
  return `${m.slice(0, 4)}年${Number(m.slice(4, 6))}月`
}

export function buildNearReuseConfirmMessage(data) {
  const c = (data && data.nearReuseCandidate) || {}
  const dist = Math.max(0, Math.round(Number(c.distanceMeters) || 0))
  const radius = Number(c.radius) || 0
  const monthText = formatNearReuseMonth(c.cityMonth)
  // v1.13.525：业主拍板文案改为「附近有该月历史数据」
  return `附近有该月历史数据：该位置附近 ${dist} 米有一份 ${monthText}的数据（半径 ${radius} 米）。`
    + `\n\n使用它需消耗 1 次配额（不重新取数）；取消则不购买该圆，不消耗配额。`
}

let _defaultDepsPromise = null
async function loadDefaultDeps() {
  if (!_defaultDepsPromise) {
    _defaultDepsPromise = Promise.all([import('axios'), import('element-plus')]).then(([ax, ep]) => ({
      http: ax.default,
      confirmBox: ep.ElMessageBox
    }))
  }
  return _defaultDepsPromise
}

/**
 * 发起一次 /smartsteps/query；若后端回「附近有存档」确认码则弹框，确认后重发。
 *
 * @param {object} payload 原 /query 请求体（centerLng/centerLat/radius/services/cityMonth/storeName…）
 * @param {object} [deps]  测试可注入 `{ http, confirmBox }`（默认 axios / Element Plus ElMessageBox）
 * @returns {Promise<{data:object}>} 与 axios 响应同形；用户取消时 data = { success:false, cancelled:true, quotaUsed:0 }
 */
export async function postSmartstepsQuery(payload, deps = {}) {
  let { http, confirmBox } = deps || {}
  if (!http || !confirmBox) {
    const d = await loadDefaultDeps()
    http = http || d.http
    confirmBox = confirmBox || d.confirmBox
  }

  const res = await http.post('/api/smartsteps/query', { ...payload, allowNearReuseConfirm: true })
  const d = res.data || {}
  if (!isNearReuseConfirm(d)) return res

  try {
    await confirmBox.confirm(buildNearReuseConfirmMessage(d), '附近有该月历史数据', {
      confirmButtonText: '使用（消耗 1 次）',
      cancelButtonText: '取消',
      type: 'warning',
      distinguishCancelAndClose: true
    })
  } catch {
    return { data: { success: false, cancelled: true, quotaUsed: 0 } }
  }

  return http.post('/api/smartsteps/query', { ...payload, acceptNearReuse: true })
}
