// ============================================================================
// 授权闸门（规则 20 · P0 必做，方案 §3.6 Ⅴ）
// ----------------------------------------------------------------------------
// 问题：`users.quota` 原先只是"显示值"不是"限制"—— 多个扣减入口
//       （smartsteps / districts / resale）都只校验全局物理池。
//       后果：集团分给子公司 100 次，用完后子公司**照样继续烧全局池**，
//       分配出去的数字没有任何约束力 → 需求实质上没落地。
//
// 本文件把散落的"只查 admin_quota"逻辑收敛为一次调用，并把
// "账号授权额度"纳入校验。
//
// ★ v1.13.446 规则变更（业主 2026-12-01 拍板）：**所有账号都不许透支**，
//   分配多少次就只能用多少次 —— 原先「仅对 org_members 启用」的兼容开关（P8）已废止：
//   · 非组织账号、集团总部、平台 admin 一律按 `users.quota − Σ已消耗` 卡；
//   · 唯一例外是第三方 API Key（扣 `api_keys.balance`，另有独立余额闸门，见 resale.js）；
//   · `org_members.quota_gate_disabled = 1` 仍是应急放行阀，但只对组织成员有意义。
//
//   ⚠️ 上线顺序（反过来会造成"客户当场不能购买"）：
//     ① 先设池 `admin_quota.remaining_quota`（否则连分配都过不去，见 users.js 池校验）
//     ② 再逐个分配 `users.quota`（admin 自己也要，因为已无例外）
//     ③ 最后发版
//   ⚠️ 判据仍是 `users.quota − Σ(active 的 quota_used)`，不是 `users.quota` 本身。
//
// ★ 顺序铁律：本闸门必须先于 P1.5 配额分配上线（§11）。
//   否则会出现"集团分了额度、子公司照样烧全局池"的错误窗口期。
// ============================================================================

import { getPoolRemaining, getOwnQuota, isOrgMember, isQuotaGateDisabled } from './quotaPool.js'

/**
 * 调用上游前的统一配额校验。
 *
 * @param {Object}  db
 * @param {number|null} userId  调用者账号 id（第三方 API Key 场景传 null）
 * @param {number}  [need=1]    本次需要消耗的次数
 * @param {Object}  [opts]
 * @param {string}  [opts.role]      账号角色（兼容保留；admin 不再例外，见 446）
 * @param {boolean} [opts.isApiKey]  第三方 API Key 调用（无用户身份，仅校验物理池）
 * @param {boolean} [opts.skipPool=false] v1.13.506：本次命中跨账号「邻近复用」，
 *                                    不调上游 ⇒ 不占物理池（池=0 仍可按自己额度成交）。
 *                                    只跳过①池校验，④账号授权余额照查、照扣。
 * @returns {{
 *   ok: boolean,
 *   reason?: 'pool_exhausted'|'own_exhausted',
 *   pool: number,            // 物理池当前剩余
 *   own?: number,            // 成员未消耗授权余额（仅启用闸门时有意义）
 *   need?: number,
 *   isOrgMember?: boolean
 * }}
 */
export function checkQuota(db, userId, need = 1, { role, isApiKey = false, skipPool = false } = {}) {
  const pool = getPoolRemaining(db)

  // ① 物理池永远先校验（所有账号，含 admin）
  //    上游真的调不动时，谁都不能放行 —— 这是与联通结算的硬边界
  //    v1.13.506：命中邻近复用（skipPool）时本次不调上游，不占池，池=0 也能卖
  if (!skipPool && pool < need) {
    return { ok: false, reason: 'pool_exhausted', pool, need }
  }

  // ② 第三方 API Key 无用户身份（另走 api_keys.balance 双轨扣减）→ 仅池校验
  //    ⚠️ v1.13.446：`role === 'admin'` 的**放行分支已删除**，admin 也要有额度。
  //       `role` 参数保留仅为兼容既有调用点签名，本函数不再据它放行任何账号。
  if (isApiKey || !userId) {
    return { ok: true, pool }
  }

  // ③ 应急放行阀：组织成员被显式设了 quota_gate_disabled=1 ⇒ 跳过授权额度校验
  //    （物理池已在①查过）。v1.13.446 起这是**唯一**的放行后门，不再有"非组织账号自动放行"。
  if (isQuotaGateDisabled(db, userId)) {
    return { ok: true, pool, gateDisabled: true }
  }

  // ④ 其余所有账号一律按「授权余额」卡：org 成员、普通客户、集团总部、平台 admin 无差别
  //    `isOrgMember` 退化为**纯展示标记**，只用于文案分流（集团成员找集团管理员，
  //    普通账号找平台管理员），不再参与放行判断。
  const isOrg = isOrgMember(db, userId)
  const own = getOwnQuota(db, userId)
  if (own < need) {
    return { ok: false, reason: 'own_exhausted', own, need, pool, isOrgMember: isOrg }
  }

  return { ok: true, own, pool, isOrgMember: isOrg }
}

/**
 * 统一构造闸门拒绝时的 HTTP 响应（4 处复用，避免文案与状态码漂移）。
 *
 * @param {Object} gate   checkQuota 的返回值（ok=false）
 * @param {Object} [opts]
 * @param {string} [opts.service='联通人口数据']  提示语里的服务名
 * @param {number} [opts.ownStatus=403]           账号额度耗尽时的状态码
 * @param {number} [opts.poolStatus=400]          物理池耗尽时的状态码（resale 沿用 429）
 * @returns {{ status: number, body: Object }}
 */
export function buildGateError(gate, { service = '联通人口数据', ownStatus = 403, poolStatus = 400 } = {}) {
  // v1.13.217：**两个分支都显式给出 code** —— 前端据此分流（⛔ 不靠 message 字符串匹配）。
  //   文案口径见 workbuddy过程文件/Report4biz_联通配额采购引导设计_20261013.md §4.1
  if (gate.reason === 'own_exhausted') {
    // v1.13.446：所有账号都不许透支 ⇒ 文案不能只写「请联系集团管理员」。
    //   集团成员 → 找集团管理员（免费，主出口）；普通客户/总部/admin → 找平台管理员分配。
    const tail = gate.isOrgMember
      ? '请联系集团管理员分配；若集团额度亦已用尽，可提交采购申请。'
      : '请联系管理员分配配额，或提交采购申请。'
    return {
      status: ownStatus,
      body: {
        message: `本账号「${service}」可用次数不足（需要 ${gate.need} 次，当前可用 ${gate.own} 次）。` + tail,
        code: 'own_quota_exhausted',
        own: gate.own,
        need: gate.need
      }
    }
  }
  // 平台池空：用户**买也没用**（上游调不动）⇒ 只给事实，不给采购入口。
  return {
    status: poolStatus,
    body: {
      message: `平台上游「${service}」额度已用尽（需要 ${gate.need} 次，当前剩余 ${gate.pool} 次），` +
        '本项需我方补充上游额度后方可使用。',
      code: 'pool_quota_exhausted',
      pool: gate.pool,
      need: gate.need
    }
  }
}

/**
 * 把「闸门拒绝」以**异常**形式穿过深层调用链的载体。
 *
 * 立档背景（v1.13.222 · 批次 218 遗留项 ①）：
 *   多数路由是扁平的「先 checkQuota，不 ok 就直接 return」，好处理；
 *   但深层调用链（当时的 `scoringEngine.js::queryPointPopulation`）的配额校验
 *   **嵌在多层 try/catch 内部**，早先只能 `return null`，上层再按「数据缺失」处理
 *   ⇒ **静默降级成默认 60 分**（`calcPopulationScore` 的魔法默认值），
 *   人口还占 0.40 权重 ⇒ 用户拿到一个**看起来合理、实则编造**的评分去做决策。
 *   现在改为抛出本错误，由路由用 `buildGateError` 转成统一响应，
 *   前端 217 批次预留的 `requireQuota` 分流分支随之生效。
 *   ⚠️ v1.13.231：`scoringEngine.js` 已随两族隐藏资产清理删除；本载体机制仍保留，
 *      供其他深层调用链（如 districts / sync）复用。
 *
 * ★ 判型用 `err.isQuotaGate`（⛔ 不靠 `instanceof` —— 跨模块/打包场景更脆）。
 */
export class QuotaGateError extends Error {
  constructor(gate) {
    super(`quota gate blocked: ${gate?.reason || 'unknown'}`)
    this.name = 'QuotaGateError'
    this.isQuotaGate = true
    this.gate = gate
  }
}
