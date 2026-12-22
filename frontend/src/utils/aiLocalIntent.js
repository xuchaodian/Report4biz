/**
 * AI 助手本机动作意图解析（v1.13.499）
 * ----------------------------------------------------------------------------
 * 高频动作「我想购买XX店的联通人口」在前端直接解析成 open_store_smartsteps 工具调用：
 *   · 不发 POST /api/ai/chat ⇒ **零豆包调用、零 AI 额度、零成本**
 *   · 不依赖模型选工具 ⇒ 避免模型误调 filter_markers 把地图筛成只剩一家店
 *
 * 🔴 判据原则（与 faqMatch.js 一致）：宁可漏拦，不可误伤
 *   - 只认**完整指令**：可选礼貌前缀 + 想/要/需要 + 购买/买/开通 + 门店词 + (的) + 联通人口[数据|次数]
 *   - 含「怎么/如何/在哪/多少/吗/？」等疑问词 ⇒ 一律返回 null，交给 FAQ / AI 正常回答
 *   - 匹配不到、门店词过长（明显不是店名）⇒ null
 */

/** 疑问/方法类问法：出现任意一个就绝不当成购买指令 */
const QUESTION_RE = /[?？]|怎么|如何|怎样|在哪|哪里|哪儿|吗|多少|多少钱|能不能|可以吗|是否/

const PURCHASE_RE = /^(?:请|麻烦)?\s*(?:帮我)?\s*(?:我)?\s*(?:想|要|需要)?\s*(?:购买|买|开通)\s*(.+?)\s*的?\s*(?:联通人口数据|联通人口次数|联通人口)\s*[。.!！]?\s*$/

/**
 * 从用户输入解析「购买某店联通人口」的门店关键词。
 * @param {string} text 用户原始输入
 * @returns {string|null} 门店关键词；不是该指令时返回 null
 */
export function parsePurchaseSmartsteps(text) {
  const s = String(text || '').trim()
  if (!s) return null
  if (QUESTION_RE.test(s)) return null
  const m = s.match(PURCHASE_RE)
  if (!m) return null
  const keyword = m[1].trim()
  if (!keyword || keyword.length > 40) return null
  return keyword
}
