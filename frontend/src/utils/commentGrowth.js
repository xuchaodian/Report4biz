/**
 * 购物中心「评论增量」唯一真源（v1.13.484）
 *
 * 三处消费：列表表格（近6月/近1年两列）、地图 popup（评论数下方两行）、
 * 表格筛选 → 地图 visibleIds 联动的行级判据。
 *
 * 🔴 铁律：「没数据」≠「增量 0」。
 *   任一期缺值（null / '' / undefined —— 导入时缺值写的是 null，前端老数据可能给 ''）
 *   ⇒ 返回 **null**，调用方必须显示 `-` / 排除出筛选结果。
 *   ⛔ 绝不 COALESCE / `|| 0`：那会把「没有趋势数据」渲染成「停滞 0」，与真实持平无法区分。
 */

const toNumOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * 评论增量 = 当期（comments，2026-12 期）− 指定基期
 * @param {object} row 购物中心行
 * @param {'6m'|'1y'} span 6m ⇒ comments_202606；1y ⇒ comments_202512
 * @returns {number|null} null = 无趋势数据
 */
export function commentGrowth(row, span = '6m') {
  if (!row) return null
  const cur = toNumOrNull(row.comments)
  const prev = toNumOrNull(span === '1y' ? row.comments_202512 : row.comments_202606)
  if (cur === null || prev === null) return null
  return cur - prev
}

/**
 * 评论增量增长率（%） = 增量 ÷ 基期 × 100
 * @param {object} row 购物中心行
 * @param {'6m'|'1y'} span 6m ⇒ comments_202606；1y ⇒ comments_202512
 * @returns {number|null} null = 无趋势数据或基期为 0（除零无意义，调用方只显示数值不显示百分比）
 *
 * 🔴 基期必须取与 commentGrowth 同一期（6m→202606、1y→202512），⛔ 两处串期会得到自相矛盾的数值与百分比。
 */
export function commentGrowthPct(row, span = '6m') {
  const growth = commentGrowth(row, span)
  if (growth === null) return null
  const prev = toNumOrNull(span === '1y' ? row.comments_202512 : row.comments_202606)
  if (prev === null || prev === 0) return null
  return (growth / prev) * 100
}

/** 增量文案：正数带 +（含千分位），null 给 `-` */
export function formatGrowth(v) {
  if (v === null || v === undefined) return '-'
  return (v > 0 ? '+' : '') + Number(v).toLocaleString()
}

/** 增长率文案：正数带 +、1 位小数（+25% / +12.5% / -8.3%），null 给 `-` */
export function formatGrowthPct(v) {
  if (v === null || v === undefined) return '-'
  return (v > 0 ? '+' : '') + Number(v.toFixed(1)) + '%'
}

/** 增量配色：涨=主色 #2563eb，跌/持平/无数据=次要灰（与列表、popup 同一口径） */
export function growthColor(v) {
  return v !== null && v !== undefined && v > 0 ? '#2563eb' : '#909399'
}
