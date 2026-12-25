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
  // 🔴 v1.13.463：0 扣费只有一种 —— 命中**自己**的历史缓存（后端 `fromCache:true`）。
  //   跨 owner 复用虽然也没打上游，但**照样扣了 1 次**（`cacheOwner:'other'`）⇒ 必须算付费，
  //   否则提示写"不扣费"而实际扣了钱，比不提示更糟。
  const selfCacheItems = okItems.filter((x) => x.res && x.res.fromCache)
  const otherCacheItems = okItems.filter((x) => x.res && !x.res.fromCache && x.res.cacheOwner === 'other')
  return {
    okCount: okItems.length,
    // cachedCount 是旧名，保留给既有调用；语义等价于 selfCacheCount
    cachedCount: selfCacheItems.length,
    selfCacheCount: selfCacheItems.length,
    otherCacheCount: otherCacheItems.length,
    // 断线恢复命中的圆：数据是服务端已生成的真实结果，只是响应没回来过
    recoveredCount: okItems.filter((x) => x && x.recovered === true).length,
    // 失败优先：catch 分支（无 res）与上游 apiFailed（有 res 但写了 error）都算
    failCount: list.filter((x) => x && !x.ok && x.error).length,
    // 🔴 v1.13.458 结果未知：断线且回查不到 ⇒ **不能算失败**（失败文案会宣称"未消耗配额"）
    uncertainCount: list.filter((x) => x && x.uncertain === true).length,
    // v1.13.521：用户在「附近有存档」确认框选了取消 ⇒ 该圆未购买，不算失败也不算无数据
    cancelledCount: list.filter((x) => x && x.cancelled === true).length,
    // 真·无数据（已返还）：必须把「有 error 的」排除掉
    refundCount: list.filter((x) => x && x.res && x.res.refunded && !x.error).length,
    // 付费（真扣配额）的圆 = 成功的圆 − 命中自己缓存的圆（跨 owner 复用已含在付费里）
    paidCount: okItems.length - selfCacheItems.length
  }
}

/**
 * 全部失败时的提示文案。
 * 🔴 顺序：结果未知（断线） > 接口失败 > 无数据。
 *    「结果未知」必须排第一：断线时后端**可能已经扣费并落库**，
 *    沿用「本次未消耗配额」等于鼓励用户重复下单。
 */
export function emptyResultMessage({ failCount = 0, refundCount = 0, uncertainCount = 0, cancelledCount = 0 } = {}) {
  // v1.13.521：取消的圆（用户在附近存档确认框点取消）单独说明，⛔ 不混进「接口失败」
  const cancelTail = cancelledCount > 0 ? `；另有 ${cancelledCount} 个圆已取消（未消耗配额）` : ''
  // 🔴 v1.13.458：断线且回查不到 ⇒ 只能如实说"不知道"，并把人引导到履历自证
  if (uncertainCount > 0) {
    const extra = failCount > 0 ? `；另有 ${failCount} 个圆接口失败（未扣配额）` : ''
    return `网络中断，本次结果未知：服务端可能已生成并扣费，请先到「我的账号·购买履历」确认，勿重复下单${extra}${cancelTail}`
  }
  if (failCount > 0 && refundCount > 0) {
    return `联通接口失败 ${failCount} 个圆（未扣配额），另有 ${refundCount} 个圆所选月份无数据（已返还）${cancelTail}`
  }
  if (failCount > 0) return `联通接口调用失败，本次未消耗配额，请稍后重试${cancelTail}`
  if (refundCount > 0) return `所选月份暂无数据，配额已全部返还${cancelTail}`
  if (cancelledCount > 0) return '已取消购买，本次未消耗配额'
  return '本次查询全部失败'
}
