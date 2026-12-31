/**
 * 第三方 AI「数据外发知情 + 开关」—— 唯一实现（v1.13.452）
 *
 * ── 为什么抽出来 ───────────────────────────────────────────────────────────
 * 4C-D4 当初只做在「地图 → 门店弹窗」（`StoreSmartstepsDialog.vue`），
 * 而「我的账户 → 购买履历 → 查看结果」（`MyAccountView.vue`）调的是**同一个**
 * `/api/ai/site-advice`，却既没有开关也没有知情提示。后果不是文案缺失，而是：
 *   ① 用户从购买履历点「AI 选址建议」，人口摘要与周边要素直接发往火山方舟，
 *      全程无提示、也没弹过知情框；
 *   ② 🔴 用户在门店弹窗里把开关关掉（`aiEgressAllowed_v1='0'`）后，**购买履历照样外发**
 *      —— 开关形同虚设，且用户以为自己已经关了。这是用户控制权失效。
 * 两份实现必然漂移（这块历史上已因"两份副本"踩过一次），故收敛到本模块。
 *
 * ── 铁律 ───────────────────────────────────────────────────────────────────
 * · ⛔ 任何组件都不许再自己 `localStorage.getItem('aiEgressAllowed_v1')` —— 一律走这里。
 * · 知情只提示一次（`aiEgressNoticeSeen_v1`），之后由开关控制；
 *   开关关闭时调用方必须**在调模型之前**拦截并给出可执行提示。
 * · 🔴 **缓存命中不要调用本模块**：本地已有建议 = 没有任何数据外发，
 *   此时弹「数据外发提示」是在骗用户（详见 utils/aiAdviceCache.js 的调用顺序）。
 * · 读取/写入一律容错：隐私模式下 localStorage 不可用时，
 *   **默认放行**（`!== '0'`）—— 不能因为存不了偏好就把功能锁死。
 * · 本模块只是**用户端控制**；服务端另有 `logAiEgress()` 审计留痕（routes/ai.js），
 *   两者不可互相替代。
 */

import { ref, watch } from 'vue'

/** 开关偏好（'0' = 用户主动关闭；其余/缺失 = 允许） */
export const AI_EGRESS_ALLOWED_KEY = 'aiEgressAllowed_v1'
/** 知情确认是否已展示过（'1' = 已确认） */
export const AI_EGRESS_NOTICE_KEY = 'aiEgressNoticeSeen_v1'

/** 知情文案：与门店弹窗原文一字不差（改文案请只改这里） */
export const AI_EGRESS_NOTICE_TEXT =
  'AI 选址建议会将本单的联通人口数据摘要（人口结构/客流/消费/教育/行业等，不含个人明细）' +
  '与周边环境要素发送至第三方大模型服务（火山方舟）用于生成分析，该行为会被系统留痕。是否继续？'
export const AI_EGRESS_NOTICE_TITLE = '数据外发提示'

// v1.13.541：叠加图「自动识别定位」的外发知情 —— 外发的是**用户上传的图片**，
//   与「AI 选址建议」（外发人口摘要）不是同一件事，所以单独一个「已读过」标记与文案；
//   ⚠️ 开关仍共用 AI_EGRESS_ALLOWED_KEY（关了就是关了，⛔ 不能两个功能各管一个开关）。
export const AI_EGRESS_OVERLAY_NOTICE_KEY = 'aiEgressNoticeSeen_overlay_v1'
export const AI_EGRESS_OVERLAY_NOTICE_TEXT =
  '自动识别定位会将您上传的这张图片发送至第三方大模型服务（火山方舟）用于识别图中地标文字，' +
  '并由高德地图解析地标坐标以计算配准范围，该行为会被系统留痕。是否继续？'

/** 当前是否允许外发（默认允许；只有显式 '0' 才算关闭） */
export function isAiEgressAllowed() {
  try {
    return localStorage.getItem(AI_EGRESS_ALLOWED_KEY) !== '0'
  } catch (e) {
    return true
  }
}

/** 写入开关偏好（失败静默，见铁律「默认放行」） */
export function setAiEgressAllowed(v) {
  try {
    localStorage.setItem(AI_EGRESS_ALLOWED_KEY, v ? '1' : '0')
  } catch (e) { /* 隐私模式：忽略 */ }
}

/** 是否已经看过某条知情提示（key 缺省＝AI 选址建议那条） */
function hasSeenNotice(key) {
  try {
    return localStorage.getItem(key) === '1'
  } catch (e) {
    return false
  }
}

/** 标记某条知情提示已确认（同意后才写） */
function markNoticeSeen(key) {
  try {
    localStorage.setItem(key, '1')
  } catch (e) { /* 忽略 */ }
}

/** 是否已经看过知情提示（AI 选址建议） */
export function hasSeenAiEgressNotice() {
  return hasSeenNotice(AI_EGRESS_NOTICE_KEY)
}

/** 标记已知情（同意后才写） */
export function markAiEgressNoticeSeen() {
  markNoticeSeen(AI_EGRESS_NOTICE_KEY)
}

/** 叠加图自动识别：是否已看过知情提示 */
export function hasSeenOverlayEgressNotice() {
  return hasSeenNotice(AI_EGRESS_OVERLAY_NOTICE_KEY)
}

/** 叠加图自动识别：标记已知情 */
export function markOverlayEgressNoticeSeen() {
  markNoticeSeen(AI_EGRESS_OVERLAY_NOTICE_KEY)
}

/**
 * 默认确认框：动态 import Element Plus。
 * 🔴 必须**动态**引入 —— 本模块要被 Node 单测直接 import，
 *    顶层静态 import element-plus 会拉进整包 ESM/CSS，测试环境跑不起来。
 */
async function defaultConfirm(text, title) {
  const { ElMessageBox } = await import('element-plus')
  await ElMessageBox.confirm(text, title, {
    confirmButtonText: '同意并继续',
    cancelButtonText: '取消',
    type: 'warning',
    distinguishCancelAndClose: true
  })
}

/**
 * 确保用户已对外发作过知情确认。返回 false 表示用户取消/关闭 ⇒ 调用方必须中止。
 * @param {(text:string, title:string)=>Promise<any>} [confirmFn] 供单测注入；生产不传
 * @param {{noticeKey?:string, text?:string, title?:string}} [opts] 场景化文案（缺省＝AI 选址建议）
 * @returns {Promise<boolean>}
 */
export async function ensureAiEgressConsent(confirmFn, opts = {}) {
  const key = opts.noticeKey || AI_EGRESS_NOTICE_KEY
  const text = opts.text || AI_EGRESS_NOTICE_TEXT
  const title = opts.title || AI_EGRESS_NOTICE_TITLE
  if (hasSeenNotice(key)) return true
  try {
    await (confirmFn || defaultConfirm)(text, title)
    markNoticeSeen(key)
    return true
  } catch (e) {
    // 取消 / 关闭 ⇒ 不写标记（下次还要问），调用方中止、不消耗 AI 额度
    return false
  }
}

/**
 * 叠加图「自动识别定位」的知情确认（外发的是上传的图片，文案与标记独立于 AI 选址建议）。
 * 开关仍由 `isAiEgressAllowed()` / `useAiEgressAllowed()` 统一控制。
 */
export async function ensureOverlayEgressConsent(confirmFn) {
  return ensureAiEgressConsent(confirmFn, {
    noticeKey: AI_EGRESS_OVERLAY_NOTICE_KEY,
    text: AI_EGRESS_OVERLAY_NOTICE_TEXT,
    title: AI_EGRESS_NOTICE_TITLE
  })
}

/**
 * 组件侧用的响应式开关：读写同一个 localStorage 键，两处入口共享偏好。
 * 用法：`const { aiEgressAllowed } = useAiEgressAllowed()`（模板里 v-model 直接用）
 */
export function useAiEgressAllowed() {
  const aiEgressAllowed = ref(isAiEgressAllowed())
  watch(aiEgressAllowed, (v) => setAiEgressAllowed(v))
  return { aiEgressAllowed }
}

export default {
  AI_EGRESS_ALLOWED_KEY,
  AI_EGRESS_NOTICE_KEY,
  AI_EGRESS_OVERLAY_NOTICE_KEY,
  isAiEgressAllowed,
  setAiEgressAllowed,
  hasSeenAiEgressNotice,
  markAiEgressNoticeSeen,
  hasSeenOverlayEgressNotice,
  markOverlayEgressNoticeSeen,
  ensureAiEgressConsent,
  ensureOverlayEgressConsent,
  useAiEgressAllowed
}
