/**
 * AI 助手本机动作意图解析（v1.13.499 购买；v1.13.500 购买放宽；v1.13.501 地图操作 P0）
 * ----------------------------------------------------------------------------
 * 高频动作在前端直接解析成工具调用（emit('execute', toolCall)）：
 *   · 不发 POST /api/ai/chat ⇒ **零豆包调用、零 AI 额度、零成本**
 *   · 不依赖模型选工具 ⇒ 避免模型选错工具/参数（如把「购买」误调成 filter_markers）
 *
 * 已覆盖的本机动作：
 *   ① parsePurchaseSmartsteps  「(我)(想/要)(购买/买/开通) XX店 (的) 联通人口」→ open_store_smartsteps
 *   ② parseMapControlIntent    v1.13.501 地图操作 P0：
 *        - 清除筛选 / 显示全部门店        → clear_filters
 *        - 图层显示/隐藏（我的/竞品/品牌/购物中心）→ toggle_layer
 *        - 热力图 / 聚合 开/关、测距/测面积/画圆/清除绘制 → activate_tool
 *
 * 🔴 判据原则（与 faqMatch.js 一致）：宁可漏拦，不可误伤
 *   - 地图控制类**带疑问词**（怎么/如何/怎样/在哪/为什么/吗/是否/能不能/可不可以）⇒ 一律返回 null，
 *     交给 FAQ / AI 正常回答（问方法时不要把工具真的打开）
 *   - 匹配不到、非固定枚举词 ⇒ null（筛选品牌/城市等复杂句子留给后续批次）
 */

/** 购买指令里的疑问/方法类词：出现任意一个就绝不当成购买指令（v1.13.500 起已放宽，仅保问价/条件类） */
const ASK_OR_NEG_RE = /多少钱|价格|便宜|优惠|折扣|收费|费用|扣费|扣几次|扣多少|怎么算|几次|多少|吗|可不可以|可以吗|是否|为啥|为什么|失败|报错|无法|不能买|买不了|退款|退订|取消/

const PURCHASE_RE = /^(?:请|麻烦你?|帮忙|能不能(?:帮(?:我|忙))?|能否(?:帮(?:我|忙))?|可不可以(?:帮(?:我|忙))?|可以(?:帮(?:我|忙))?)?\s*(?:帮我|给我|替我|帮忙|为我)?\s*(?:我)?\s*(?:想|要|需要|打算|准备|想要|应该|该)?\s*(?:怎么(?:样)?|如何|怎样|咋样?|在哪(?:里)?|哪里|哪儿|去哪(?:里|儿)?)?\s*(?:才?能|可以)?\s*(?:购买|买|开通)\s*(?:一下|下)?\s*(.+?)\s*的?\s*(?:联通人口数据|联通人口次数|联通人口)\s*[。.!！?？]*\s*$/

/**
 * 从用户输入解析「购买某店联通人口」的门店关键词。
 * @param {string} text 用户原始输入
 * @returns {string|null} 门店关键词；不是该指令时返回 null
 */
export function parsePurchaseSmartsteps(text) {
  const s = String(text || '').trim()
  if (!s) return null
  if (ASK_OR_NEG_RE.test(s)) return null
  const m = s.match(PURCHASE_RE)
  if (!m) return null
  const keyword = m[1].trim()
  if (!keyword || keyword.length > 40) return null
  return keyword
}

// ===== v1.13.501 地图操作本机直达（P0：清除筛选 / 图层开关 / 地图工具） =====

/** 地图控制类带疑问词 ⇒ 视为「问方法/问状态」，不执行（交 FAQ / AI） */
const MAP_ASK_RE = /怎么|如何|怎样|在哪|哪里|为什么|为啥|吗|是否|能不能|可不可以|可以吗/

/** 清除筛选 / 显示全部门店 */
const CLEAR_FILTER_RE = /^(?:请|帮我|麻烦你?|帮忙)?\s*(?:清除|清空|取消|重置|去掉|恢复)\s*(?:一下)?\s*(?:所有|全部)?\s*的?\s*(?:筛选(?:条件)?|过滤(?:条件)?)\s*[。.!！]*$/
const SHOW_ALL_STORES_RE = /^(?:请|帮我|麻烦你?|帮忙)?\s*(?:显示|展示|查看|看)\s*(?:一下)?\s*(?:所有|全部)\s*的?\s*(?:我的)?门店\s*[。.!！]*$/

/** 图层开关：动词在前（显示竞品门店图层） / 把字句在后（把竞品图层关闭） */
const LAYER_VERB_RE = /^(?:请|帮我|麻烦你?|帮忙)?\s*(?:把|将)?\s*(显示|打开|开启|展开|展示|亮出|隐藏|关闭|关掉|关|收起|取消|不显示|不展示)\s*(?:一下)?\s*(.+?)\s*(?:的)?\s*(?:图层|层)?\s*[。.!！]*$/
const LAYER_PULL_RE = /^(?:请|帮我|麻烦你?|帮忙)?\s*(?:把|将)\s*(.+?)\s*(?:的)?\s*(?:图层|层)?\s*(显示|打开|开启|展开|展示|隐藏|关闭|关掉|关|收起|取消)\s*(?:一下)?\s*[。.!！]*$/
const LAYER_OFF_WORDS = ['隐藏', '关闭', '关掉', '关', '收起', '取消', '不显示', '不展示']

/** 热力图 / 聚合 开关 */
const HEAT_CLUSTER_RE = /^(?:请|帮我|麻烦你?|帮忙)?\s*(开启|打开|启动|显示|进入|关闭|关掉|关|取消|退出|隐藏)\s*(?:一下)?\s*(热力图(?:显示|图层|模式)?|聚合显示|聚合图层|聚合(?:模式)?)\s*[。.!！]*$/
const HEAT_CLUSTER_OFF_WORDS = ['关闭', '关掉', '关', '取消', '退出', '隐藏']

/** 清除绘制 / 测绘工具 */
const CLEAR_DRAW_RE = /^(?:请|帮我|麻烦你?|帮忙)?\s*(?:清除|清空|清理)\s*(?:一下)?\s*(?:所有|全部)?\s*的?\s*(?:绘制|画图|绘图)(?:图形|内容)?\s*[。.!！]*$/
const TOOL_START_RE = /^(?:请|帮我|麻烦你?|帮忙)?\s*(?:开始|进入|打开|开启|使用)?\s*(测量距离|测距|量距离|测量面积|测面积|量面积|绘制圆形|画一个圆|画个圆|画圆|画圆形)\s*[。.!！]*$/

function mapLayerWord(word) {
  if (/^(我的门店|我的店|自有门店)$/.test(word)) return 'markers'
  if (/^(竞品门店|竞品|竞争对手门店|竞争对手)$/.test(word)) return 'competitors'
  if (/^(品牌门店|品牌店)$/.test(word)) return 'brand_stores'
  if (/^(购物中心|商场)$/.test(word)) return 'shopping_centers'
  return null
}

function mapToolWord(word) {
  if (/^(测量距离|测距|量距离)$/.test(word)) return 'measure'
  if (/^(测量面积|测面积|量面积)$/.test(word)) return 'area'
  if (/^(绘制圆形|画一个圆|画个圆|画圆|画圆形)$/.test(word)) return 'circle'
  return null
}

/**
 * 解析地图控制类本机指令（清除筛选 / 图层开关 / 热力图·聚合·测绘工具）。
 * @param {string} text 用户原始输入
 * @returns {{name: string, args: object}|null} 工具调用；不是本机指令时返回 null
 */
export function parseMapControlIntent(text) {
  const s = String(text || '').trim()
  if (!s) return null
  if (MAP_ASK_RE.test(s)) return null

  // ① 清除筛选 / 显示全部门店
  if (CLEAR_FILTER_RE.test(s) || SHOW_ALL_STORES_RE.test(s)) {
    return { name: 'clear_filters', args: {} }
  }

  // ② 图层开关（动词在前）
  let m = s.match(LAYER_VERB_RE)
  if (m) {
    const layer = mapLayerWord(m[2].trim())
    if (layer) {
      return { name: 'toggle_layer', args: { layer, visible: !LAYER_OFF_WORDS.includes(m[1]) } }
    }
  }
  // ② 图层开关（把字句在后）
  m = s.match(LAYER_PULL_RE)
  if (m) {
    const layer = mapLayerWord(m[1].trim())
    if (layer) {
      return { name: 'toggle_layer', args: { layer, visible: !LAYER_OFF_WORDS.includes(m[2]) } }
    }
  }

  // ③ 热力图 / 聚合 开关
  m = s.match(HEAT_CLUSTER_RE)
  if (m) {
    const tool = /^热力图/.test(m[2]) ? 'heatmap' : 'cluster'
    return { name: 'activate_tool', args: { tool, enable: !HEAT_CLUSTER_OFF_WORDS.includes(m[1]) } }
  }

  // ④ 清除绘制
  if (CLEAR_DRAW_RE.test(s)) {
    return { name: 'activate_tool', args: { tool: 'clear' } }
  }

  // ⑤ 测绘工具
  m = s.match(TOOL_START_RE)
  if (m) {
    const tool = mapToolWord(m[1])
    if (tool) return { name: 'activate_tool', args: { tool } }
  }

  return null
}
