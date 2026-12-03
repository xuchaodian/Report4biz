/**
 * 「AI 选址建议」本地缓存 —— v1.13.451
 *
 * ── 为什么要缓存 ───────────────────────────────────────────────────────────
 * AI 选址建议走豆包（doubao-seed-2-1-pro），**每点一次都是一次真实计费调用**
 * （实测约 ¥0.014/次，且没有任何服务端缓存）。但业主的真实使用节奏是：
 *   打开购买履历 → 看详情 → 生成建议 → 关掉；隔天再打开同一单 → 又点一次。
 * 同一笔订单的底层数据（人口结构/客流/消费/…）**一个字节都没变**，
 * 重复生成纯属白花钱 —— 用户 2026-12-03 明确要求「同一订单已有 AI 建议时直接复用」。
 *
 * ── 为什么放本地（方案 A）而不是后端建表 ────────────────────────────────────
 * ① 这是**省钱缓存**，不是业务数据：丢了只是多花一次钱，不需要备份/迁移/清理任务；
 * ② 后端建表要新增写接口 ⇒ 又多一条写路径要过鉴权/配额/审计，性价比不划算；
 * ③ AI 建议文本属于「用户私有分析结论」，留在用户自己浏览器里，隐私面最小。
 *
 * ── 🔴 三条铁律 ─────────────────────────────────────────────────────────────
 * ① **按 uid 命名空间**：一律走 `utils/currentUser.js`，⛔ 不许自己
 *    `localStorage.getItem('userId') || 1` —— 那把未登录的情况落到 admin 的档
 *    （v1.13.198 跨账号串档事故的同构问题，见 currentUser.js 头部）。
 * ② **key 必须含 purchaseId**：同一门店会有多笔订单（不同半径/不同月份），
 *    按门店名缓存会让 1 公里那单的建议顶替 3 公里那单（数据不同，结论也不同）。
 * ③ **写入必须容错**：localStorage 可能满（QuotaExceededError）或不可用（隐私模式）。
 *    缓存失败只该退化成「下次再扣一次费」，⛔ 绝不能抛错把用户的建议流程打断。
 *
 * ── 失效条件 ───────────────────────────────────────────────────────────────
 * · `CACHE_VERSION` 变化（提示词/输出结构改了，旧建议不再可比）
 * · 品牌变化（同一门店改了品牌命名 ⇒ 业态口径不同，旧建议不可信）
 * · 条目数超过 `MAX_ITEMS`（按写入先后淘汰最旧，避免 localStorage 无限膨胀）
 *
 * ── 存储结构 ───────────────────────────────────────────────────────────────
 * `{ v: 1, items: [{ id, text, brand, category, ts }, ...] }`
 *   🔴 items 用**数组**而不是 `{[id]: item}` 对象：JS 对象的整数键会被强制升序排列
 *   （`Object.keys({'35':1,'1':2})` ⇒ `['1','35']`），淘汰时无论按什么顺序切都会切错。
 *   数组天然保插入顺序 ⇒「最新的在末尾 + slice(-MAX)」就是确定的淘汰规则。
 */

import { currentUidOr } from './currentUser.js'

/** 存储 key 前缀（uid 拼在后面）。⛔ 改名等于让所有老缓存失效，需配合 CACHE_VERSION 一起考虑 */
const KEY_PREFIX = 'aiAdviceCache_v1_'

/**
 * 缓存结构版本。**提示词或返回结构有实质变化时必须 +1**——
 * 否则用户会拿旧口径的结论当新结论看（且没有任何提示）。
 * v1: 2026-12-03 首次上线
 */
export const CACHE_VERSION = 1

/** 每个账号最多保留多少单的建议（按写入先后淘汰最旧） */
const MAX_ITEMS = 30

function storageKey() {
  // anon 档实际到不了这里（AI 接口需登录），但按铁律不留「回退到真实账号」的口子
  return KEY_PREFIX + currentUidOr('anon')
}

/** 读整块（损坏/不可用一律当空，⛔ 不抛错） */
function readAll() {
  try {
    const raw = localStorage.getItem(storageKey())
    if (!raw) return { v: CACHE_VERSION, items: [] }
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.items)) {
      return { v: CACHE_VERSION, items: [] }
    }
    return obj
  } catch (e) {
    return { v: CACHE_VERSION, items: [] }
  }
}

/** 写整块（失败静默） */
function writeAll(obj) {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(obj))
    return true
  } catch (e) {
    return false
  }
}

/** 条目是否仍然有效（版本 + 品牌双闸门） */
function isValid(item, brand) {
  if (!item || typeof item !== 'object') return false
  if (item.v !== CACHE_VERSION) return false
  if (!item.text) return false
  // 品牌是稳定标识：品牌变了说明业态口径可能不同，旧结论不能再用
  if (String(item.brand ?? '') !== String(brand ?? '')) return false
  return true
}

/**
 * 取某笔订单已缓存的 AI 建议。
 * @param {number|string} purchaseId 订单 id（purchases.id）
 * @param {string} brand 当前解析出的门店品牌
 * @returns {{text:string, brand:string, category:string, ts:number}|null}
 */
export function readCachedAdvice(purchaseId, brand) {
  if (purchaseId === null || purchaseId === undefined || purchaseId === '') return null
  const all = readAll()
  if (all.v !== CACHE_VERSION) return null
  const key = String(purchaseId)
  const item = all.items.find(x => x && String(x.id) === key)
  if (!isValid(item, brand)) return null
  return item
}

/**
 * 保存一笔订单的 AI 建议（同订单覆盖旧值）。
 * @param {number|string} purchaseId
 * @param {{text:string, brand:string, category:string}} payload
 * @returns {boolean} 是否真的写进去了（false 只意味着下次会重新调用）
 */
export function writeCachedAdvice(purchaseId, { text, brand, category } = {}) {
  if (purchaseId === null || purchaseId === undefined || purchaseId === '') return false
  const body = String(text ?? '').trim()
  // 空内容（流式中断 / 模型拒答）不写 —— 否则下次打开会展示一段空白并挡住重新生成
  if (!body) return false
  const all = readAll()
  const key = String(purchaseId)
  const items = (all.v === CACHE_VERSION ? all.items : []).filter(x => x && String(x.id) !== key)
  items.push({
    id: key,
    v: CACHE_VERSION,
    text: body,
    brand: String(brand ?? ''),
    category: String(category ?? ''),
    ts: Date.now()
  })
  // 淘汰：数组保插入顺序，最新在末尾 ⇒ 只留最后 MAX_ITEMS 条
  return writeAll({ v: CACHE_VERSION, items: items.length > MAX_ITEMS ? items.slice(-MAX_ITEMS) : items })
}

/** 删除某笔订单的缓存（重新生成失败时不必删；仅用于「清空」入口/测试） */
export function dropCachedAdvice(purchaseId) {
  if (purchaseId === null || purchaseId === undefined || purchaseId === '') return false
  const all = readAll()
  const key = String(purchaseId)
  const items = (all.items || []).filter(x => x && String(x.id) !== key)
  if (items.length === (all.items || []).length) return false
  return writeAll({ v: CACHE_VERSION, items })
}

export default { readCachedAdvice, writeCachedAdvice, dropCachedAdvice, CACHE_VERSION }
