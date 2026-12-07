// ============================================================================
// 同账号付费取数「串行队列」（v1.13.464 · 业主 12-07 批准的 A 口径）
// ----------------------------------------------------------------------------
// 问题（业主提出「1 个用户允许多人同时登录」后核实）：
//   付费取数链路都是「读余额 → await 上游（实测约 15 秒）→ 扣余额」，而
//   `quotaGate.checkQuota` **只读不占**，扣减又是一条无守护的 `remaining_quota - 1`
//   ⇒ 同账号两人在 15 秒窗口内各买一个圆，两个都读到「剩 1 次」并被放行，最后扣 2 次：
//     · 账号透支 —— 授权 1 次实扣 2 次（v1.13.446 明令「不许透支」在并发下失效）
//     · 物理池被扣成负数 —— 那是与联通结算的硬边界，等于平台欠上游一次
//     · 同店同半径时更糟：两人都 miss 缓存 ⇒ 各调一次上游（联通计费 2 次）、各扣 1 次，
//       而 `saveToCache` 是 `INSERT OR REPLACE`、唯一键含 user_id ⇒ 只留 1 行
//       ⇒ **付两次只得一份数据**（最容易被投诉的形态）
//     · 断线恢复（`matchRecentPurchase`）按「同店+同半径+时间窗」认领，
//       会把别人刚买成功的单当成本次结果 ⇒ 用户看到「已完成」，实际自己那单可能没落库
//
// 做法：同一个 `user_id` 的付费取数**完全串行**。后来者排队，**进队后再查缓存与余额**
//   （缓存检查必须放在队列内 —— 否则先到的那个还没写缓存，后到的照样 miss）。
//   ⇒ 同店同半径的第二人命中「我的历史数据」0 扣费；
//      不同圆的第二人在闸门处按**真实**余额判定，不够就当场拒绝，绝不会调完上游才发现超额。
//
// 为什么用队列而不是「预扣 + 失败归还」：
//   预扣要改 4 个扣减点的时序，且上游失败/空数据的归还路径容易漏一条；
//   队列只包一层，语义就是「一个人同一时刻只买一个圆」，与业务直觉一致，
//   出问题时删掉调用即可回到旧行为 ⇒ 可回退性最好。
//
// ⚠️ 边界（写清楚，避免以为它治了所有病）：
//   · **只覆盖同一账号**。不同账号同时买同一个圆仍各调一次上游 —— 账是对的（各付各的），
//     只是平台多花一次上游成本；跨账号去重属于 in-flight 合并，另案。
//   · **仅单进程有效**。当前 pm2 是 `fork_mode` 单实例（已核 `pm2 describe`）；
//     若将来改 cluster/多实例，必须换成库级锁（`BEGIN IMMEDIATE` + 占位行），否则本模块失效。
//   · 排队期间第 2 人要等前一个人跑完（最长一个上游超时）。这是**有意的**：
//     等 15 秒远好过多扣一次钱。前端 loading 文案 v1.13.459 已覆盖。
// ============================================================================

/** 同账号的付费操作共用一把锁（人口购买 / 立项报告取数 / 商圈刷新 互斥） */
export function userQueueKey(user) {
  const id = Number(user?.id)
  return `paid:${Number.isFinite(id) && id > 0 ? id : 'anon'}`
}

const tails = new Map()

/**
 * 同一个 key 上的任务严格串行执行。
 *
 * @param {string} key   `userQueueKey(user)`
 * @param {() => Promise<any>} task
 * @returns {Promise<any>} task 的真实结果（异常原样抛给调用方）
 *
 * 实现要点：
 *   ① `tails` 里存的是**永不 reject 的闸门 promise** —— 若存 task 本身，
 *      前一个失败会让后一个直接走 reject 分支（串行队列变成"一次失败全链失败"）。
 *   ② `release()` 放在成功与失败两个分支里都调 —— 否则一次异常会把整个账号永久锁死。
 *   ③ 清理只在"自己仍是链尾"时做 —— 避免删掉后来者的闸门导致并发穿透。
 */
export function runExclusive(key, task) {
  const k = String(key || 'anon')
  const prev = tails.get(k) || Promise.resolve()

  let release
  const gate = new Promise((resolve) => { release = resolve })
  tails.set(k, gate)

  const run = prev.then(() => task())
  // ⚠️ 这里必须两个分支都挂：`run` 若 reject 且无人 catch 会触发 unhandledRejection。
  //    回调都返回 undefined ⇒ 派生 promise 恒 resolve，不会污染进程。
  run.then(
    () => { release(); if (tails.get(k) === gate) tails.delete(k) },
    () => { release(); if (tails.get(k) === gate) tails.delete(k) }
  )
  return run
}

/** 仅供测试：当前有多少个账号处于排队/执行中 */
export function _pendingQueueCount() {
  return tails.size
}

/** 仅供测试：清空队列状态（避免用例之间互相污染） */
export function _resetQueues() {
  tails.clear()
}
