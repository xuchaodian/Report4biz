/**
 * AI 助手本机动作意图解析（v1.13.499 购买；v1.13.500 购买放宽；v1.13.501 地图操作 P0；v1.13.502 筛选门店 P1；v1.13.503 定位城市 P1；v1.13.504 打开功能页 P1）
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
 *   ③ parseFilterStoresIntent  v1.13.502 筛选门店 P1：
 *        - 「帮我显示大米先生的门店」「只看上海的门店」「显示北京的已开业门店」等
 *          → filter_markers / filter_competitors / filter_brand_stores / filter_shopping_centers
 *          （只做本地条件筛选，不查库、不扣配额、不耗高德）
 *   ④ parseLocateCityIntent    v1.13.503 定位城市 P1：
 *        - 「定位到上海」「跳转到北京」「去上海」「上海地图」→ locate_city
 *          （主要城市走内置中心坐标，纯本机 map.setView，不发任何网络请求）
 *   ⑤ parseNavigateFeatureIntent v1.13.504 打开功能页 P1：
 *        - 「打开门店体检」「进入销售预测」「去品牌管理页面」等（9 个固定页面）
 *          → navigate_to_feature（只走前端真实 router.push，权限仍归路由守卫；不查库、不扣配额）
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

// ===== v1.13.502 筛选门店本机直达（P1：我的门店 / 竞品 / 品牌门店 / 购物中心） =====

/** 问法 / 统计 / 对比词 ⇒ 不执行筛选，交 FAQ / AI */
const FILTER_ASK_RE = /怎么|如何|怎样|在哪|哪里|为什么|为啥|吗|好不好|行不行|行吗|是否|多少|几(?:家|个|条|成)|哪些|哪个|什么|有没有|对比|比较|\bvs\b/i

/** 其它动作 / 功能名 ⇒ 不抢（交 AI 或对应批次） */
const FILTER_OTHER_RE = /购买|买|开通|联通人口|人口|体检|分析|评估|排名|导出|导入|新增|添加|创建|删除|移除|修改|编辑|保存|复制|打开|跳转|定位|导航|前往|进入|热力图|聚合|测距|测量|面积|画圆|绘制|清除|清空|取消筛选|重置|图层|清洗|登录|注册|密码|设置|销售预测|智能选址|城市洞察|商圈洞察|品牌管理|基础数据|数据同步|候选点位|数量|总数|统计|分布|同比|环比|优惠|折扣|促销/

/** 请求前缀（可叠加，如「能不能帮我」/「麻烦你」） */
const FILTER_PREFIX_RE = /^(?:可不可以帮我|能不能帮我|能否帮我|可以帮我|麻烦你|请帮我|帮我|帮忙|给我|替我|可不可以|能不能|能否|可以|我想|我要|我需要|需要|想要|麻烦|请|我)\s*/

/** 筛选动词 */
const FILTER_VERB_RE = /^(?:只想看|只想显示|只看|仅看|只显示|仅显示|只筛选|只查|只留下|只保留|只要|筛选出|筛选一下|筛选|过滤出|过滤|显示一下|显示|展示一下|展示|查看一下|查看|看看|看一下|查询一下|查询|找一下|找出|列出|搜索一下|搜索|看)\s*/

/** 门店类型（与 tools.js store_type 枚举措辞一致；真实库值为 已开业 / 重点候选 / 一般候选） */
const STORE_TYPE_PATTERNS = [
  ['已开业', /已开业|已营业|开业中|营业中|在营业|正在营业/],
  ['重点候选', /重点候选/],
  ['一般候选', /一般候选/]
]

/** 门店分类（与 tools.js store_category 描述一致） */
const CATEGORY_WORDS = ['社区店', '临街店', '商场店', '写字楼店', '交通枢纽店', '校园店', '景区店', '专业市场店', '履约店']

/** 常见城市（无「市」后缀；仅用于把「上海」「北京」等从短语里识别出来） */
const CITY_NAMES = [
  '北京', '上海', '天津', '重庆', '广州', '深圳', '成都', '杭州', '武汉', '南京', '西安', '苏州', '郑州', '长沙',
  '青岛', '宁波', '合肥', '佛山', '东莞', '沈阳', '大连', '厦门', '福州', '济南', '昆明', '哈尔滨', '长春',
  '石家庄', '太原', '南昌', '贵阳', '南宁', '海口', '兰州', '银川', '西宁', '乌鲁木齐', '呼和浩特', '拉萨',
  '无锡', '常州', '徐州', '南通', '扬州', '镇江', '泰州', '盐城', '淮安', '连云港', '宿迁', '温州', '嘉兴',
  '绍兴', '金华', '台州', '湖州', '丽水', '衢州', '舟山', '泉州', '漳州', '莆田', '宁德', '龙岩', '三明',
  '南平', '珠海', '中山', '惠州', '江门', '肇庆', '汕头', '湛江', '茂名', '揭阳', '梅州', '清远', '韶关',
  '潮州', '阳江', '云浮', '河源', '汕尾', '烟台', '潍坊', '临沂', '济宁', '淄博', '威海', '泰安', '德州',
  '聊城', '菏泽', '枣庄', '日照', '东营', '滨州', '莱芜', '唐山', '保定', '廊坊', '沧州', '邯郸', '邢台',
  '秦皇岛', '张家口', '承德', '衡水', '洛阳', '开封', '新乡', '安阳', '南阳', '许昌', '平顶山', '周口',
  '商丘', '信阳', '焦作', '驻马店', '漯河', '濮阳', '三门峡', '鹤壁', '襄阳', '宜昌', '荆州', '黄冈',
  '孝感', '十堰', '荆门', '黄石', '咸宁', '随州', '恩施', '株洲', '湘潭', '衡阳', '岳阳', '常德', '郴州',
  '邵阳', '益阳', '永州', '怀化', '娄底', '张家界', '赣州', '九江', '上饶', '宜春', '吉安', '抚州', '景德镇',
  '萍乡', '新余', '鹰潭', '芜湖', '蚌埠', '安庆', '阜阳', '滁州', '马鞍山', '淮南', '淮北', '铜陵', '黄山',
  '六安', '宿州', '亳州', '池州', '宣城', '绵阳', '德阳', '南充', '宜宾', '泸州', '乐山', '达州', '自贡',
  '内江', '遂宁', '攀枝花', '广元', '眉山', '广安', '资阳', '雅安', '西昌', '遵义', '六盘水', '安顺',
  '毕节', '铜仁', '凯里', '大理', '丽江', '曲靖', '玉溪', '昭通', '普洱', '保山', '临沧', '文山', '景洪',
  '桂林', '柳州', '北海', '玉林', '钦州', '梧州', '贵港', '百色', '河池', '来宾', '崇左', '贺州', '防城港',
  '三亚', '儋州', '琼海', '文昌', '万宁', '东方', '宝鸡', '咸阳', '渭南', '延安', '汉中', '榆林', '安康',
  '商洛', '铜川', '天水', '酒泉', '嘉峪关', '张掖', '武威', '庆阳', '平凉', '定西', '陇南', '嘉峪关',
  '包头', '鄂尔多斯', '赤峰', '通辽', '呼伦贝尔', '乌兰察布', '巴彦淖尔', '乌海', '锡林浩特', '吉林',
  '鞍山', '抚顺', '本溪', '丹东', '锦州', '营口', '阜新', '辽阳', '盘锦', '铁岭', '朝阳', '葫芦岛',
  '大庆', '齐齐哈尔', '牡丹江', '佳木斯', '鸡西', '双鸭山', '伊春', '七台河', '鹤岗', '黑河', '绥化',
  '义乌', '昆山', '张家港', '常熟', '太仓', '江阴', '宜兴', '晋江', '石狮', '慈溪', '余姚', '乐清',
  '瑞安', '诸暨', '东阳', '海宁', '桐乡', '平湖', '温岭', '临海', '龙泉'
].sort((a, b) => b.length - a.length)

const DISTRICT_RE = /([\u4e00-\u9fa5]{2,4}?(?:区|县|旗))(?!域)/
const STAR_RE = /(?:至少|最少|不低于|超过|高于)?\s*([1-5一二三四五])\s*星(?:级)?(?:以上|及以上|或以上)?/
const CN_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5 }
const TRAIL_NOISE_RE = /(?:的|里|内|中|所有|全部|都|门店列表|门店|店铺|店|列表|记录|数据|一下|谢谢|多谢|感谢|吧|呀|啊|哦|啦|呗|哈)$/
const REST_SPLIT_NOISE_RE = /^[的里内中\s]+/
const KEYWORD_RE = /^[\u4e00-\u9fa5A-Za-z0-9·\-_]+$/

function stripPrefixAndVerb(text) {
  let s = text.trim()
  let prev
  do {
    prev = s
    s = s.replace(FILTER_PREFIX_RE, '').trim()
  } while (s !== prev)
  do {
    prev = s
    s = s.replace(FILTER_VERB_RE, '').trim()
  } while (s !== prev)
  return s
}

/** 城市词后面紧跟的边界是否合理（避免「成都你六姐」里的「成都」、「中山路店」里的「中山」被当城市） */
function cityBoundaryOk(after) {
  if (!after) return true
  if (/^[\s的,，、]/.test(after)) return true
  if (/^市/.test(after)) return true
  if (/^(?:已开业|已营业|营业中|在营业|正在营业|重点候选|一般候选)/.test(after)) return true
  if (CATEGORY_WORDS.some(c => after.startsWith(c))) return true
  if (/^[\u4e00-\u9fa5]{2,4}?(?:区|县|旗)/.test(after)) return true
  if (/^(?:门店|店铺|店|列表|记录)/.test(after)) return true
  if (/^[1-5一二三四五]星/.test(after)) return true
  return false
}

function extractCity(s) {
  // ① 带「市」的城市
  const m = s.match(/([\u4e00-\u9fa5]{2,4}?)市/)
  if (m) {
    const name = m[1]
    if (!/(?:超市|市场|都市|城市|门市|上市)$/.test(name) && !/[超都门城上]/.test(name.slice(-1))) {
      return { city: name, rest: s.replace(m[0], ' ') }
    }
  }
  // ② 内置常见城市名
  for (const c of CITY_NAMES) {
    let idx = s.indexOf(c)
    if (idx < 0) continue
    // 前缀必须位于开头或分隔之后（避免「新上海」等）
    if (idx > 0 && /[\u4e00-\u9fa5]/.test(s[idx - 1])) continue
    const after = s.slice(idx + c.length)
    if (!cityBoundaryOk(after)) continue
    // 后面紧跟「市」一并吃掉
    const tail = after.startsWith('市') ? c + '市' : c
    return { city: c, rest: s.replace(tail, ' ') }
  }
  return null
}

/**
 * 解析「筛选门店」类本机指令（我的门店 / 竞品 / 品牌门店 / 购物中心）。
 * 只解析固定维度：城市、区县、门店类型、门店分类、品牌/名称关键词、购物中心星级、图层对象。
 * @param {string} text 用户原始输入
 * @returns {{name: string, args: object}|null}
 */
export function parseFilterStoresIntent(text) {
  const raw = String(text || '').trim()
  if (!raw || raw.length > 60) return null
  if (FILTER_ASK_RE.test(raw)) return null
  if (FILTER_OTHER_RE.test(raw)) return null

  let s0 = raw.replace(/[。.!！?？]+$/g, '').trim()
  let s = stripPrefixAndVerb(s0)
  if (!s) return null

  // 目标图层（识别后从串中移除关键词）
  let target = 'filter_markers'
  let layerHit = false
  if (/竞品|竞争对手|对手/.test(s)) {
    target = 'filter_competitors'; layerHit = true
    s = s.replace(/竞品门店|竞争对手门店|竞品|竞争对手|对手/g, ' ')
  } else if (/品牌门店|品牌店/.test(s)) {
    target = 'filter_brand_stores'; layerHit = true
    s = s.replace(/品牌门店|品牌店/g, ' ')
  } else if (/购物中心|商场(?!店)|mall/i.test(s)) {
    target = 'filter_shopping_centers'; layerHit = true
    s = s.replace(/购物中心|商场|mall/gi, ' ')
  }
  s = s.trim()
  if (!s) {
    // 只剩图层词（如「只看竞品」「筛选品牌门店」）→ 显示该图层全部
    return layerHit ? { name: target, args: {} } : null
  }

  const args = {}

  // ① 购物中心星级
  if (target === 'filter_shopping_centers') {
    const m = s.match(STAR_RE)
    if (m) {
      const n = CN_NUM[m[1]] || Number(m[1])
      if (n >= 1 && n <= 5) args.min_stars = n
      s = s.replace(m[0], ' ')
    }
  }

  // ② 门店类型（仅我的门店）
  if (target === 'filter_markers') {
    for (const [val, re] of STORE_TYPE_PATTERNS) {
      if (re.test(s)) {
        args.store_type = val
        s = s.replace(re, ' ')
        break
      }
    }
    // 只说了「候选」没说重点/一般 ⇒ 含糊，交 AI
    if (!args.store_type && /候选/.test(s)) return null
  }

  // ③ 门店分类（仅我的门店；「商场店」是分类不是购物中心图层）
  if (target === 'filter_markers') {
    for (const c of CATEGORY_WORDS) {
      if (s.includes(c)) {
        args.store_category = c
        s = s.replace(c, ' ')
        break
      }
    }
  }

  // ④ 城市
  const cityHit = extractCity(s)
  if (cityHit) {
    args.city = cityHit.city
    s = cityHit.rest
  }

  // ⑤ 区县
  const dm = s.match(DISTRICT_RE)
  if (dm) {
    args.district = dm[1]
    s = s.replace(dm[1], ' ')
  }

  // ⑥ 剩余部分 = 品牌/名称关键词（并列多条件、脏字符一律放弃交 AI）
  let rest = s.replace(/[\s,，、。.!！?？]+/g, '')
  let prev
  do {
    prev = rest
    rest = rest.replace(TRAIL_NOISE_RE, '')
  } while (rest !== prev)
  rest = rest.replace(REST_SPLIT_NOISE_RE, '').trim()
  if (rest === '我' || rest === '我们') rest = ''
  if (rest) {
    // 「上海和北京」「大米先生和星巴克」这类并列条件无法用单值参数表达 ⇒ 交 AI；
    // 「浦江绿地乐和城」这种含「和」的单个店名（拆分后有一侧不足 2 字）照常当关键词
    const parts = rest.split(/[和与及、]/).filter(Boolean)
    if (parts.length >= 2 && parts.every(p => p.length >= 2)) return null
    if (rest.length < 2 || rest.length > 20 || !KEYWORD_RE.test(rest)) return null
    args.keyword = rest
  }

  // 只有图层无可执行条件（我的门店无任何条件）⇒ 交 AI
  if (target === 'filter_markers' && !Object.keys(args).length) return null
  return { name: target, args }
}

// ===== v1.13.503 定位城市本机直达（P1：定位到上海 / 跳转到北京 / 上海地图） =====

/** 定位类带疑问 / 条件 / 失败词 ⇒ 不执行（交 FAQ / AI） */
const LOCATE_ASK_RE = /怎么|如何|怎样|在哪|哪里|哪儿|为什么|为啥|吗|是否|能不能|能否|可不可以|可以吗|多少|几(?:家|个|条)|哪些|哪个|什么|对比|比较|失败|报错|错误|不了|不到|无法|不能|有没有|我的位置|当前位置|我所在|所在位置/

/** 提到这些词 ⇒ 不是「定位城市」指令（交给各工具批次 / AI，宁可漏拦不误伤） */
const LOCATE_OTHER_RE = /门店|店铺|店|竞品|对手|购物中心|商场|品牌|图层|筛选|过滤|购买|买|开通|联通|人口|体检|预测|选址|洞察|候选|基础数据|数据同步|报表|导出|导入|新增|添加|删除|修改|编辑|保存|热力图|聚合|绘制|测量|面积|距离|画圆|清除|清空|取消|重置|登录|注册|密码|设置|统计|分布|排名|评估|分析|优惠|折扣|天气|出差|旅游|美食|餐厅|酒店|咖啡/

/** 请求前缀（可叠加，如「请帮我」「麻烦你」） */
const LOCATE_PREFIX_RE = /^(?:可不可以帮我|能不能帮我|能否帮我|可以帮我|请帮我|麻烦你|帮我|给我|替我|为我|帮忙|可不可以|能不能|能否|可以|我想|我要|我需要|想要|麻烦|请|想|要|我)\s*/

/** 「把地图 / 将视图」等主语前缀 */
const LOCATE_MAP_PREFIX_RE = /^(?:把|将|让)?(?:地图视图|地图|视图|画面)\s*/

/** 定位动词（到/至 可跟在动词后，也可省略） */
const LOCATE_VERB_RE = /^(?:定位|跳转|跳到|跳至|跳去|移动|移到|移至|切换|切到|切至|转到|转至|转向|前往|去往|去|到|聚焦|对准|居中|导航)\s*/

/** 显示类动词：必须带「地图/视图」兜底词，避免和「显示上海的门店」抢 */
const LOCATE_DISPLAY_VERB_RE = /^(?:显示|展示|查看|看看|看一下|看|打开)\s*/

/** 地点尾部可省略的「的地图 / 视图 / 区域」等 */
const LOCATE_TAIL_NOISE_RE = /(?:的)?(?:地图|视图|画面|区域|城市|市区|范围)$/

/** 地点是否为城市（可带区县/地址），且不越界（「上海出差」「上海天气」不算） */
function isLocatePlace(place) {
  const t = place.replace(/\s+/g, '')
  if (!t || t.length < 2 || t.length > 20) return false
  if (!/^[\u4e00-\u9fa5A-Za-z0-9·\-_]+$/.test(t)) return false
  const hit = extractCity(t)
  if (!hit) return false
  const rest = hit.rest.replace(/\s+/g, '')
  if (!rest) return true
  // 剩余部分只允许以区县/旗开头（城市+区县/街道）
  return /^(?:的)?[\u4e00-\u9fa5]{2,4}?(?:区|县|旗)/.test(rest)
}

/**
 * 解析「定位城市」类本机指令（跳转地图视野，不调豆包）。
 * 只接受城市（可带区县）与「地图/视图」兜底词的显示类说法；疑问/统计/其它动作一律 null。
 * @param {string} text 用户原始输入
 * @returns {{name: string, args: object}|null}
 */
export function parseLocateCityIntent(text) {
  const raw = String(text || '').trim()
  if (!raw || raw.length > 40) return null
  if (LOCATE_ASK_RE.test(raw)) return null
  if (LOCATE_OTHER_RE.test(raw)) return null

  let s = raw.replace(/[。.!！?？]+$/g, '').trim()
  if (!s) return null

  let prev
  do {
    prev = s
    s = s.replace(LOCATE_PREFIX_RE, '').trim()
  } while (s !== prev)
  s = s.replace(LOCATE_MAP_PREFIX_RE, '').trim()
  if (!s) return null

  // ① 定位/跳转/移动/切换/前往/去/到 + (到|至|去|往)? + 地点
  let m = s.match(LOCATE_VERB_RE)
  if (m) {
    let rest = s.slice(m[0].length).trim()
    rest = rest.replace(/^(?:到|至|去|往)\s*/, '').replace(/^一下\s*/, '').trim()
    let place = rest.replace(LOCATE_TAIL_NOISE_RE, '').trim().replace(/[啊呀吧呢嘛呗]+$/g, '').trim()
    if (isLocatePlace(place)) return { name: 'locate_city', args: { location: place } }
    return null
  }

  // ② 显示/查看/打开 + 地点 + 地图/视图（必须有兜底词）
  m = s.match(LOCATE_DISPLAY_VERB_RE)
  if (m) {
    const rest = s.slice(m[0].length).replace(/^一下\s*/, '').trim()
    const place = rest.replace(/(?:的)?(?:地图|视图|画面)$/, '').trim()
    if (place && place !== rest && isLocatePlace(place)) {
      return { name: 'locate_city', args: { location: place } }
    }
    return null
  }

  // ③ 无动词，仅「地点 + 地图/视图」（如「上海地图」）
  if (/(?:的)?(?:地图|视图)$/.test(s)) {
    const place = s.replace(/(?:的)?(?:地图|视图)$/, '').trim()
    if (isLocatePlace(place)) return { name: 'locate_city', args: { location: place } }
  }

  return null
}

// ===== v1.13.504 打开功能页本机直达（P1：门店体检 / 候选点位 / 智能选址 / … 9 个固定页面） =====

/** 疑问 / 失败 / 说明词 ⇒ 不执行（交 FAQ / AI；「门店体检在哪」「怎么打开销售预测」仍走 FAQ） */
const NAV_ASK_RE = /怎么|如何|怎样|在哪|哪里|哪儿|为什么|为啥|吗|是否|能不能|能否|可不可以|可以吗|多少|几(?:个|家)|哪些|哪个|什么|有没有|对比|比较|失败|报错|错误|打不开|进不去|无法|不了|不能|权限|教程|步骤|说明/

/** 请求前缀（可叠加，如「请帮我」）；循环剥离 */
const NAV_PREFIX_RE = /^(?:可不可以帮我|能不能帮我|能否帮我|可以帮我|请帮我|麻烦你|帮我|帮忙|给我|替我|为我|可不可以|能不能|能否|可以|我想|我要|我需要|想要|麻烦|请|想|要|我)\s*/

/**
 * 导航动词（**必须出现**：只说「门店体检」这种名词短语不算指令，交 FAQ / AI）。
 * 长词在前（跳转到 / 切换到 / 导航到），避免短词先匹配后剩出「到…」。
 */
const NAV_VERB_RE = /^(?:带我去|带我到|领我去|领我到|导航到|导航去|跳转到|跳转至|跳到|跳转|切换到|切到|切至|切换|转到|转至|前往|进入|打开|开启|访问|导航|显示|展示|查看|看一下|看看|去|到|进)\s*/

/** 动词后的「一下」 */
const NAV_LEAD_NOISE_RE = /^(?:一下|下)\s*/

/** 页面名后可省略的「页面 / 入口 / 功能页 / 看板」等 */
const NAV_TAIL_NOISE_RE = /(?:的)?(?:页面|功能页|界面|功能|入口|模块|看板|页)$/

/** 句尾语气词 / 致谢 */
const NAV_TAIL_PARTICLE_RE = /(?:[啊呀吧呢嘛呗哦啦哈]+|谢谢|多谢|感谢)$/

/**
 * 页面别名表 —— key 必须与 `NAVIGATE_FEATURE_PATHS` 的 key 完全一致（9 项）。
 * 小写归一后精确整句匹配：剩余部分不在此表 ⇒ null（宁可漏拦，不让「打开XX」误跳页面）。
 */
const NAV_FEATURE_ALIASES = {
  '门店体检': ['门店体检', '体检', '位置体检'],
  '候选点位': ['候选点位', '候选点', '候选门店'],
  '智能选址': ['智能选址', 'AI选址', '自动选址'],
  '城市洞察': ['城市洞察'],
  '商圈洞察': ['商圈洞察'],
  '销售预测': ['销售预测', '开店测算'],
  '品牌管理': ['品牌管理', '品牌图标', '设置图标'],
  '基础数据': ['基础数据'],
  '数据同步': ['数据同步', '集团同步']
}

const NAV_ALIAS_MAP = (() => {
  const map = new Map()
  for (const [feature, aliases] of Object.entries(NAV_FEATURE_ALIASES)) {
    for (const a of aliases) map.set(String(a).toLowerCase(), feature)
  }
  return map
})()

/**
 * 解析「打开功能页」类本机指令（只走前端真实 router.push，不查库、不扣配额、不调豆包）。
 * 结构：请求前缀? + 导航动词 + 一下? + 页面名(含别名) + 页面/入口? + 语气词?
 * 疑问 / 失败 / 名词短语 / 表外页面 ⇒ null（交 FAQ / AI）。
 * @param {string} text 用户原始输入
 * @returns {{name: string, args: {feature: string}}|null}
 */
export function parseNavigateFeatureIntent(text) {
  const raw = String(text || '').trim()
  if (!raw || raw.length > 40) return null
  if (NAV_ASK_RE.test(raw)) return null

  let s = raw.replace(/[。.!！?？]+$/g, '').trim()
  if (!s) return null

  // 冒号写法：「功能页：门店体检」/「打开功能页：门店体检」⇒ 去掉「功能页：」保留「打开」
  s = s.replace(/(?:功能页|页面)\s*[:：]\s*/g, '').trim()
  if (!s) return null

  // ① 剥请求前缀（循环，如「请帮我」）
  let prev
  do {
    prev = s
    s = s.replace(NAV_PREFIX_RE, '').trim()
  } while (s !== prev)

  // ② 必须有明确导航动词（名词短语如「门店体检」不跳页）
  const m = s.match(NAV_VERB_RE)
  if (!m) return null
  s = s.slice(m[0].length).trim()
  s = s.replace(NAV_LEAD_NOISE_RE, '').trim()

  // ③ 尾部语气词 + 页面后缀（可叠加，如「门店体检的页面吧」）
  let guard = 0
  do {
    prev = s
    s = s.replace(NAV_TAIL_PARTICLE_RE, '').trim()
    s = s.replace(NAV_TAIL_NOISE_RE, '').trim()
    guard++
  } while (s !== prev && guard < 4)

  if (!s) return null
  const feature = NAV_ALIAS_MAP.get(s.toLowerCase())
  if (!feature) return null
  return { name: 'navigate_to_feature', args: { feature } }
}
