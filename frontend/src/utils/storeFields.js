/**
 * 「我的门店」列表字段清单 —— 单一来源（v1.13.455）
 *
 * ── 这个文件负责什么 ──────────────────────────────────────────────────────
 * ① 声明列表**能显示哪些字段**（顺序即默认顺序）、每个字段的宽度/对齐/渲染方式；
 * ② 给出「默认清单 × 用户偏好」的合并算法（`mergeFieldPrefs`）；
 * ③ 给出「提交给后端」的差异快照（`buildPrefsPayload`）。
 *
 * ── ⛔ 它不负责什么 ───────────────────────────────────────────────────────
 * · 不定义导入字段（那是 `utils/importSpecs.js`，含必填与算法门槛说明）；
 * · 不改表结构、不改后端读取 —— `key` 就是 markers 的真实列名（`population` 是唯一的虚字段：
 *   联通人口年月来自 purchases，不在 markers 里，只是恰好放在这张表显示）；
 * · 不参与任何算法：把「门店状态」改名叫「营业情况」，体检/预测读的还是 `store_status`。
 *
 * 🔴 为什么 `name` 要 `locked: true`（不可隐藏）：
 *   列表是用来"认店"的。允许把门店名称藏掉之后，剩下的列全是 90px 的编码/数字，
 *   用户会看不懂自己在看什么，第一反应还会是"数据丢了"。锁定它是产品层面的护栏。
 */

/** 渲染方式（模板里按它分支，避免把 13 种列写成 13 段重复 slot） */
export const RENDER = {
  TEXT: 'text',             // 直接输出文本
  NAME: 'name',             // 门店名 + 星级 + 集团下发标签（带省略号与 title）
  POPULATION: 'population', // 联通人口数据年月（带 12 个月过期提醒）
  TYPE_TAG: 'typeTag',      // 门店类型 el-tag（按类型着色）
  AREA: 'area'              // 面积带单位 ㎡
}

/**
 * 默认字段清单。
 * width / minWidth / align / overflow 都沿用改造前静态列的原始取值 ——
 * 本期只做"可改名 / 可隐藏 / 可排序"，**不动任何列的视觉规格**（列宽一变，横向滚动位置就会跳）。
 */
export const STORE_LIST_FIELDS = [
  // v1.13.535：编号列支持点表头排序（sortable: true ⇒ 模板传 :sortable="'custom'"，排序在脚本内做并重算分页）
  { key: 'store_code', label: '编号', width: 90, sortable: true },
  { key: 'brand', label: '品牌', width: 100 },
  { key: 'name', label: '门店名称', minWidth: 240, render: RENDER.NAME, locked: true },
  { key: 'population', label: '联通人口', width: 110, align: 'center', render: RENDER.POPULATION },
  { key: 'store_type', label: '类型', width: 100, align: 'center', render: RENDER.TYPE_TAG },
  { key: 'city', label: '城市', width: 90 },
  { key: 'district', label: '区县', width: 90 },
  { key: 'store_status', label: '门店状态', width: 90, align: 'center', dash: true },
  { key: 'store_area', label: '面积', width: 80, align: 'right', render: RENDER.AREA, dash: true },
  { key: 'seats', label: '座位', width: 70, align: 'right', dash: true },
  { key: 'mall_type', label: '商场类型', width: 100, overflow: true, dash: true },
  { key: 'trade_area_type', label: '商圈类型', width: 100, overflow: true, dash: true },
  { key: 'store_category', label: '门店区分', width: 100, align: 'center', dash: true }
]

/** 字段 key 集合（默认顺序；`buildPrefsPayload` 用它判断"顺序是否还是默认"） */
export const STORE_LIST_FIELD_KEYS = STORE_LIST_FIELDS.map((f) => f.key)

/**
 * 门店编号比较器（升序；数字段按数值比较 ⇒ SH2 排在 SH10 前）。
 *
 * 🔴 空编号恒排最后（与 `UsersView.vue::sortByCompany` 同一约定）：
 *    默认字符串排序会把空串顶到最前，一排没填编号的门店占满第一屏。
 *
 * @param {any} a 门店对象（取 store_code）或编号字符串
 * @param {any} b 同上
 * @returns {number} 负数/0/正数
 */
export function compareStoreCode(a, b) {
  const pick = (v) => String((v && typeof v === 'object' ? v.store_code : v) ?? '').trim()
  const x = pick(a)
  const y = pick(b)
  if (!x && !y) return 0
  if (!x) return 1
  if (!y) return -1
  return x.localeCompare(y, 'zh-Hans-CN', { numeric: true })
}

/**
 * 按编号排序门店列表（v1.13.535）。
 *
 * 🔴 排序必须落在**筛选后的整张表**上、且在分页之前：`el-table` 的
 *    `sortable="custom"` 只发事件不排序（分页后单元格里只有当前页 20 行，
 *    用 EP 默认前端排序会变成"仅当前页内排"，翻页后顺序对不上）。
 * 🔴 空编号恒排最后 —— 降序时也不跟着翻到最前（`compareStoreCode` 已把空值判为
 *    最后，故只对非空对乘方向，不让方向翻转空值位置）。
 * 🔴 返回新数组（不原地改 `filteredMarkers` 的上游数组），JS 排序稳定 ⇒ 同编号保持原顺序。
 *
 * @param {Array} rows 门店列表
 * @param {'ascending'|'descending'|''|null} order 排序方向；空/其它值 ⇒ 原样返回（不排序）
 * @returns {Array}
 */
export function sortStoresByCode(rows, order) {
  const list = Array.isArray(rows) ? rows : []
  if (order !== 'ascending' && order !== 'descending') return list
  const dir = order === 'descending' ? -1 : 1
  return [...list].sort((a, b) => {
    const x = String(a?.store_code ?? '').trim()
    const y = String(b?.store_code ?? '').trim()
    if (!x && !y) return 0
    if (!x) return 1
    if (!y) return -1
    return dir * compareStoreCode(x, y)
  })
}

/**
 * 把「默认清单」与「该账号的偏好」合并成完整的列定义。
 *
 * ⚠️ 返回**全部**字段（含 `visible: false` 的），由调用方自己 `.filter(f => f.visible)` 渲染。
 *    为什么不在这里过滤：`buildPrefsPayload` 要用"含隐藏列"的下标去判断顺序是否还是默认，
 *    先过滤会让后面每一列的下标都左移，于是"只藏一列"也会被误判成"整个顺序都改了"，
 *    提交一堆多余的 order。
 *
 * 合并规则：
 *   · 未配置的字段 ⇒ 默认 label / 可见 / 位置；
 *   · 配了 label 但为空 ⇒ 回落默认（用户清空输入框＝想恢复原名，不是想要空白表头）；
 *   · `order` 只对配置过的字段生效，未配置的用默认下标补 ⇒ "只藏一列"不会打乱整张表；
 *   · `locked` 字段强制可见（见文件头说明）；
 *   · 偏好里出现默认清单没有的 key ⇒ **忽略**（前端没有它的渲染方式，渲出来是空白列）。
 *
 * @param {Array} prefs 后端 `GET /api/marker-fields/prefs` 返回的数组
 * @returns {Array} 合并后的**全部**列定义（已按 order 排序，未过滤 visible）
 */
export function mergeFieldPrefs(prefs) {
  const byKey = new Map()
  for (const p of Array.isArray(prefs) ? prefs : []) {
    const k = String(p?.key ?? '').trim()
    if (k) byKey.set(k, p)
  }

  const merged = STORE_LIST_FIELDS.map((field, index) => {
    const pref = byKey.get(field.key)
    const order = pref && Number.isFinite(Number(pref.order)) ? Number(pref.order) : index
    const visible = field.locked ? true : (pref ? pref.visible !== false : true)
    const label = pref && String(pref.label || '').trim() ? String(pref.label).trim() : field.label
    return { ...field, label, visible, order }
  })

  // 稳定排序：order 相同时按默认下标保底，避免同 order 的两个字段每次渲染顺序不同
  merged.sort((a, b) => (a.order - b.order) || (STORE_LIST_FIELD_KEYS.indexOf(a.key) - STORE_LIST_FIELD_KEYS.indexOf(b.key)))
  return merged
}

/**
 * 生成提交给后端的偏好快照。
 *
 * 🔴 后端是**全量覆盖**语义（传什么就是全部），而这里只交出**与默认有差异**的字段：
 *    把 13 条默认值也写进库的话，将来某个版本的默认中文名一改，老用户就永远停在旧名上
 *    （因为他库里"显式覆盖"了）。存差异 ⇒ 默认值能跟着版本走。
 *
 * ⚠️ 传入的必须是 `mergeFieldPrefs` 的**完整结果**（含隐藏列），否则下标会错位（见上）。
 *
 * @param {Array} fields mergeFieldPrefs 的结果
 * @returns {Array<{key:string,label:string,visible:boolean,order:number}>}
 */
export function buildPrefsPayload(fields) {
  const list = Array.isArray(fields) ? fields : []
  const out = []
  list.forEach((f, index) => {
    const def = STORE_LIST_FIELDS.find((d) => d.key === f.key)
    if (!def) return                                  // 未知 key 不提交
    const labelIsDefault = String(f.label || '') === def.label
    const visibleIsDefault = f.visible !== false
    const orderIsDefault = STORE_LIST_FIELD_KEYS[index] === f.key
    if (labelIsDefault && visibleIsDefault && orderIsDefault) return
    out.push({
      key: f.key,
      label: labelIsDefault ? '' : f.label,           // '' ⇒ 后端存 null ⇒ 回落默认
      visible: f.visible !== false,
      order: index
    })
  })
  return out
}

/**
 * 设置弹窗里的「上移/下移」：交换数组两项后统一重编号，返回新数组（不原地改）。
 * ⚠️ 锁定字段（门店名称）不参与交换 —— 它的列位置变了会让"认店"那一眼更难找。
 */
export function moveField(list, index, delta) {
  const arr = Array.isArray(list) ? [...list] : []
  const target = index + delta
  if (index < 0 || index >= arr.length || target < 0 || target >= arr.length) return arr
  if (arr[index]?.locked || arr[target]?.locked) return arr
  const tmp = arr[index]
  arr[index] = arr[target]
  arr[target] = tmp
  return arr
}
