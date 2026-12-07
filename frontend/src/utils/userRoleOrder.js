/**
 * 用户列表的角色排序与角色分布汇总 —— v1.13.465
 *
 * 为什么单独成文件：
 *   ① 排序规则要能被单测直接验证（UsersView.vue 是 .vue 单文件，测起来要装环境）；
 *   ② 「排序优先级」和「标题行计数分组」必须共用同一份角色定义 ——
 *      否则很容易出现「列表把试用排在 VIP 前面、计数却把试用算进 VIP」这类自相矛盾。
 *
 * ⚠️ 只做纯函数，不 import 任何 Vue / router / api（共用 util 静态引 @/router 会踩循环依赖）。
 */

/**
 * 角色展示优先级（数组下标即权重，越小越靠上）。
 *
 *   vip   ── VIP 用户（付费客户，默认置顶，这是 465 的产品诉求）
 *   trial ── VIP 试用（同属「VIP 家族」，UI 上金色标签，紧随付费之后）
 *   admin ── 管理员（通常只有一个自己，排在客户之后、普通之前）
 *   user  ── 普通用户
 *
 * 🔴 管理员不置顶是刻意的：本需求要「VIP 用户显示在最上方」，
 *    若 admin 恒第一，等于把至尊位留给运营自己，客户反而看不到。
 */
export const ROLE_ORDER = ['vip', 'trial', 'admin', 'user']

/** 角色 → 权重；未知/缺失角色统一排最后（不丢行，只是垫底） */
const ROLE_WEIGHT = new Map(ROLE_ORDER.map((role, index) => [role, index]))
const UNKNOWN_WEIGHT = ROLE_ORDER.length

export function roleWeight(role) {
  const weight = ROLE_WEIGHT.get(String(role ?? ''))
  return weight === undefined ? UNKNOWN_WEIGHT : weight
}

/**
 * 按角色优先级稳定排序（VIP → 试用 → 管理员 → 普通）。
 *
 * 稳定性：同角色内部**保持入参顺序**。后端 GET /users 是 `ORDER BY created_at DESC`
 * （新注册在前），所以同组内仍是「新号在上」，不需要前端再比时间 —— 也避免了
 * 时区/格式差异带来的二次排序风险（created_at 是 'YYYY-MM-DD HH:MM:SS' 字符串）。
 *
 * ⚠️ 用显式 index 兜底而不是依赖 Array#sort 的稳定性：规则写清楚，
 *    将来换成别的运行环境也不会悄悄乱序。
 */
export function sortUsersByRole(list) {
  if (!Array.isArray(list)) return []
  return list
    .map((user, index) => ({ user, index }))
    .sort((a, b) => roleWeight(a.user?.role) - roleWeight(b.user?.role) || a.index - b.index)
    .map(({ user }) => user)
}

/** 安全取非负整数（后端可能给字符串 / undefined / null） */
const toCount = (value) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/**
 * 把后端 roleCounts 汇总成标题行要显示的三段。
 *
 * 入参形如 `{ vip, trial, admin, user, total, other? }`（**全库口径**，不受公司筛选影响）。
 * 返回 `{ vip, normal, admin, total }`：
 *   vip    = vip + trial（与角色标签「VIP家族」一致，试用也算 VIP 一侧）
 *   normal = 普通用户
 *   admin  = 管理员
 *   total  = 三段之和（保证「共 N 人」与分项永远对得上）
 *
 * 边界：若库内出现本文件未收录的角色（`other`），其人数并入「普通」一侧，
 *   否则会出现「6 + 40 + 1 = 44 ≠ 共 47」这种自打脸的展示。
 */
export function summarizeRoleCounts(raw) {
  const vip = toCount(raw?.vip) + toCount(raw?.trial)
  const admin = toCount(raw?.admin)
  const declaredUser = toCount(raw?.user)
  const grouped = vip + admin + declaredUser
  const declaredTotal = toCount(raw?.total)
  // 未归类（含 other 与任何未来新增角色）一律并入普通一侧，保证总数守恒
  const rest = declaredTotal > grouped ? declaredTotal - grouped : 0
  const normal = declaredUser + rest
  return { vip, normal, admin, total: vip + normal + admin }
}
