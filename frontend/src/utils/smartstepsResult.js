/**
 * 联通取数（POST /api/smartsteps/query）响应 → 结果分类 —— **唯一实现**（v1.13.437）
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────────────
 * 三个购买入口（地图侧栏 `SmartstepsPanel`、门店弹窗 `StoreSmartstepsDialog`、
 * 批量 `BatchSmartstepsDialog`）各写了一份「成功 / 无数据 / 失败」的判定，判据都是
 * `ok = !res.data.refunded`。问题出在后端把**两种完全不同的失败**都标成了 `refunded:true`：
 *
 *   ① 业务无数据：上游 code=200 但每个字段都是 0/空（该月该点位真的没人）
 *      ⇒ `{ success:true,  refunded:true, data:null 或全 0 }`
 *   ② 调用失败：  auth 失败 / 上游 5xx / 超时 / 上游业务码非 200
 *      ⇒ `{ success:false, refunded:true, data:{ error:'API调用失败: 500' } }`
 *
 * 旧判定把 ② 也当 ① ⇒ 前端统计里 `refundCount` 吃掉了它，提示变成
 * **「所选月份暂无数据，配额已全部返还」** —— 接口挂了却告诉业主"这个点位没人"。
 * 这是把技术故障包装成业务结论（业主会据此否掉一个本来可能很好的点位），
 * 比直接报错危险得多。接正式 key 后第一次上游异常就会命中。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────
 * · `apiFailed`：`success === false` 或 `data.error` 存在  ⇒ 调不通，**未扣配额**
 * · `refunded` ：`refunded === true` 且非 apiFailed          ⇒ 真·无数据，已返还
 * · `ok`       ：两者都不是                                  ⇒ 有数据（含缓存命中）
 *
 * ⚠️ `data.error` 是后端 `result = { error: ... }` 的形态（smartsteps.js 内 3 处），
 *    与 `checkIfDataIsEmpty` 的「含 error 判空」同源 —— 两端口径必须一致。
 */

/**
 * @param {object|null} res `axios.post('/api/smartsteps/query')` 的 `response.data`
 * @returns {{ok:boolean, apiFailed:boolean, refunded:boolean, detail:string}}
 */
export function classifyQueryResponse(res) {
  if (!res || typeof res !== 'object') {
    return { ok: false, apiFailed: false, refunded: false, detail: '' }
  }
  const rawErr = res.data && typeof res.data === 'object' ? res.data.error : ''
  const apiFailed = res.success === false || !!rawErr
  const refunded = !!res.refunded && !apiFailed
  return {
    ok: !apiFailed && !refunded,
    apiFailed,
    refunded,
    // 给模板的「该半径取数失败：…」用。⛔ 不加「暂无数据」字样，否则又回到旧毛病。
    detail: apiFailed ? `${String(rawErr || '联通接口调用失败')}（未扣配额）` : ''
  }
}

/** 这批结果里各类的计数（三个弹窗的提示文案共用同一套口径） */
export function summarizeQueryItems(items) {
  const list = Array.isArray(items) ? items : []
  const okItems = list.filter((x) => x && x.ok)
  return {
    okCount: okItems.length,
    cachedCount: okItems.filter((x) => x.res && x.res.fromCache).length,
    // 失败优先：catch 分支（无 res）与上游 apiFailed（有 res 但写了 error）都算
    failCount: list.filter((x) => x && !x.ok && x.error).length,
    // 真·无数据（已返还）：必须把「有 error 的」排除掉
    refundCount: list.filter((x) => x && x.res && x.res.refunded && !x.error).length,
    paidCount: okItems.length - okItems.filter((x) => x.res && x.res.fromCache).length
  }
}

/**
 * 全部失败时的提示文案。
 * 🔴 顺序：接口失败 > 无数据。混在一起说「暂无数据」正是本批要修的病。
 */
export function emptyResultMessage({ failCount = 0, refundCount = 0 } = {}) {
  if (failCount > 0 && refundCount > 0) {
    return `联通接口失败 ${failCount} 个圆（未扣配额），另有 ${refundCount} 个圆所选月份无数据（已返还）`
  }
  if (failCount > 0) return '联通接口调用失败，本次未消耗配额，请稍后重试'
  if (refundCount > 0) return '所选月份暂无数据，配额已全部返还'
  return '本次查询全部失败'
}
