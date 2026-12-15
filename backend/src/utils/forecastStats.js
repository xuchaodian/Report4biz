/**
 * 销售预测 /stats 的样本构成统计（v1.13.491）
 *
 * 背景：/stats 原先把 `stores`（全部已开业门店 2,817 家）和 `samples`（8 行）
 *   并排下发，前端写成「当前销售样本 8 行（已开业店 2,817 家）」——
 *   客户会以为 2,817 家门店有销售数据、只是行数没对齐，实际只有 4 家店录过。
 *   样本构成必须分开给：样本行数 / **有样本的门店数** / 覆盖城市数 / 最新年份，
 *   以及已开业门店总数（分母）单独命名 openStores。
 */

/**
 * @param {object} db getDb() 返回的 sql.js 封装
 * @param {{userId?:number, isAdmin?:boolean}} opts
 */
export function sampleComposition(db, { userId, isAdmin = false } = {}) {
  const scopeM = isAdmin ? '1=1' : 'm.user_id = ?'
  const args = isAdmin ? [] : [userId]
  const join = `FROM store_sales s JOIN markers m ON s.store_id = m.id AND m.merged_into IS NULL WHERE ${scopeM} AND m.store_type = '已开业'`

  const openStores = db.prepare(
    isAdmin
      ? `SELECT COUNT(*) c FROM markers WHERE store_type = '已开业' AND merged_into IS NULL`
      : `SELECT COUNT(*) c FROM markers WHERE user_id = ? AND store_type = '已开业' AND merged_into IS NULL`
  ).get(...args).c

  // 样本行 = 门店 × 年份（与 L2/L3 门槛同口径）
  const samples = db.prepare(
    `SELECT COUNT(*) c FROM (SELECT s.store_id, s.year ${join} GROUP BY s.store_id, s.year)`
  ).get(...args).c

  // 有样本的独立门店数（⛔ 不是已开业门店总数）
  const sampleStores = db.prepare(
    `SELECT COUNT(DISTINCT s.store_id) c ${join}`
  ).get(...args).c

  const sampleCities = db.prepare(
    `SELECT COUNT(DISTINCT m.city) c ${join} AND m.city IS NOT NULL AND TRIM(m.city) != ''`
  ).get(...args).c

  const latestYear = db.prepare(
    `SELECT MAX(s.year) y ${join}`
  ).get(...args).y

  // 含档位估值的样本行（沿用原 /stats 口径）
  const bandSamples = db.prepare(
    `SELECT COUNT(*) c FROM (
       SELECT s.store_id, s.year ${join} AND s.sales_band IS NOT NULL
       GROUP BY s.store_id, s.year
     )`
  ).get(...args).c

  return {
    openStores,
    samples,
    sampleStores,
    sampleCities,
    latestYear: latestYear == null ? null : Number(latestYear),
    bandSamples
  }
}
