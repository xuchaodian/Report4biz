/**
 * 历史人口快照回放（P2 · v1.13.494）
 *
 * ── 为什么需要它 ───────────────────────────────────────────────────────
 * 投后回测要把「当年会做出的预测」拿来和真实销售比对。v1.13.493 的口径卡如实写着
 * 「人口/商圈/POI 用当前快照，无历史版本」—— 这不只是精度问题，更是**前视泄漏**：
 * 用 2026 年 10 月才买到的联通画像去回算 2024 年的门店，等于把未来信息灌进训练集与
 * 推理特征。本模块把「人口快照」统一收口成可回放的时点概念：
 *
 *   ① 联通画像（付费人口快照）：purchases.city_month = 数据月份（YYYYMM），
 *      按目标年度末（YYYY-12）做 as-of：只取 city_month ≤ 截止月的最近月度快照；
 *      没有合格快照 ⇒ 视为「无画像」（特征 0），**绝不借用未来月份**。
 *   ② 1km 网格常住人口（免费人口快照）：shapefiles.category='population' 每城一份，
 *      无数据月份字段，只能以 `created_at` 的入库年份作为快照年份；
 *      取上传年 ≤ 目标年度的最近版本；目标年度早于所有版本 ⇒ 回落最早可用版本，
 *      并标记 exact=false（口径卡/结果列显示「近似」）。
 *   ③ 训练集、参照店、目标店在 predictCore 里用**同一 as-of 年度**重建（整链回放），
 *      不把不同年份的快照混进同一份模型。
 *
 * ⛔ 不改 /predict 的在线语义（as-of 传空 ⇒ 与原行为一致）。
 * ⛔ 商圈 / POI / 竞品 / 自有门店仍为当前快照，不属本模块范围。
 */

/**
 * 目标实际年度 → 截止月份（该年 12 月，YYYYMM）。
 * @param {number|string} year
 * @returns {string|null}
 */
export function asOfMonthForYear(year) {
  if (year == null || year === '') return null
  const y = Number(year)
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return null
  return `${y}12`
}

/**
 * 归一化数据月份：'202604' / '2026-04' / '2026/04' → '202604'；不可识别 → ''。
 * @param {*} raw
 * @returns {string}
 */
export function normalizeCityMonth(raw) {
  if (raw == null) return ''
  const digits = String(raw).replace(/[^0-9]/g, '')
  if (digits.length < 6) return ''
  return digits.slice(0, 6)
}

/**
 * 数据月份是否不晚于截止月份（as-of）。
 * @param {*} cityMonth
 * @param {*} asOfMonth
 * @returns {boolean}
 */
export function isCityMonthAsOf(cityMonth, asOfMonth) {
  const cut = normalizeCityMonth(asOfMonth)
  if (!cut) return true
  const m = normalizeCityMonth(cityMonth)
  if (!m) return false
  return m <= cut
}

/**
 * 从候选购买行里挑 as-of 快照。
 * · 传 asOfMonth：仅 city_month 可识别且 ≤ 截止月的行；按 city_month 倒序、id 倒序取最近一条。
 * · 不传 asOfMonth：按 id 倒序取最近一条（与在线 /predict 原口径一致）。
 * @param {Array<{id?:number, city_month?:string, result_data?:string}>} rows
 * @param {string|number|null} asOfMonth
 * @returns {{row:object, month:string|null}|null}
 */
export function pickUnicomSnapshot(rows, asOfMonth) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const cut = normalizeCityMonth(asOfMonth)
  const pool = rows.filter((r) => {
    if (!r || !r.result_data) return false
    if (!cut) return true
    return isCityMonthAsOf(r.city_month, cut)
  })
  if (pool.length === 0) return null
  const key = (r) => {
    const m = normalizeCityMonth(r.city_month)
    const id = Number(r.id) || 0
    return cut ? `${m}|${String(id).padStart(12, '0')}` : String(id).padStart(12, '0')
  }
  const best = pool.slice().sort((a, b) => (key(b) > key(a) ? 1 : key(b) < key(a) ? -1 : 0))[0]
  const month = normalizeCityMonth(best.city_month)
  return { row: best, month: month || null }
}

/** 入库时间的年份（字符串前 4 位）；不可识别 → null */
export function uploadYearOf(createdAt) {
  if (createdAt == null) return null
  const m = String(createdAt).match(/(\d{4})/)
  if (!m) return null
  const y = Number(m[1])
  return y >= 2000 && y <= 2100 ? y : null
}

/**
 * 从某城市的人口网格行里挑版本。
 * · asOfYear 为空：取 id 最大（最近上传）—— 在线 /predict 原口径。
 * · asOfYear 给定：取上传年 ≤ asOfYear 的最近版本（exact=true）；
 *   若没有（目标年早于所有版本）⇒ 取**最早**可用版本并标 exact=false（近似回落）。
 * @param {Array<{id:number, created_at?:string}>} rows
 * @param {number|string|null} asOfYear
 * @returns {{row:object, year:number|null, exact:boolean}|null}
 */
export function pickGridRow(rows, asOfYear) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const withYear = rows.map((row) => ({ row, id: Number(row.id) || 0, year: uploadYearOf(row.created_at) }))
  const y = asOfYear == null || asOfYear === '' ? null : Number(asOfYear)
  if (!Number.isInteger(y)) {
    const best = withYear.slice().sort((a, b) => b.id - a.id)[0]
    return { row: best.row, year: best.year, exact: true }
  }
  const eligible = withYear.filter((x) => x.year != null && x.year <= y)
  if (eligible.length) {
    eligible.sort((a, b) => (b.year - a.year) || (b.id - a.id))
    const pick = eligible[0]
    return { row: pick.row, year: pick.year, exact: true }
  }
  // 无 ≤ 目标年的版本 ⇒ 回落最早可用版本（最接近目标年的历史起点）
  const known = withYear.filter((x) => x.year != null)
  if (known.length) {
    known.sort((a, b) => (a.year - b.year) || (a.id - b.id))
    const pick = known[0]
    return { row: pick.row, year: pick.year, exact: false }
  }
  // 连入库年份都没有（异常数据）：退回最近行并标近似
  const best = withYear.slice().sort((a, b) => b.id - a.id)[0]
  return { row: best.row, year: null, exact: false }
}

/**
 * 汇总逐店快照标注（回测结果顶部的「人口快照回放」行）。
 * @param {Array<{gridYear:?number, gridExact:?boolean, uniMonth:?string}>} snaps
 * @returns {{total:number, gridExact:number, gridFallback:number, gridMissing:number, uniMatched:number, uniNone:number}}
 */
export function summarizePopSnaps(snaps) {
  const list = Array.isArray(snaps) ? snaps : []
  const out = { total: list.length, gridExact: 0, gridFallback: 0, gridMissing: 0, uniMatched: 0, uniNone: 0 }
  for (const s of list) {
    if (!s || s.gridYear == null) out.gridMissing++
    else if (s.gridExact) out.gridExact++
    else out.gridFallback++
    if (s.uniMonth) out.uniMatched++
    else out.uniNone++
  }
  return out
}

/** 单店快照标注 → 展示文案（前端/口径说明共用；无快照如实写无） */
export function popSnapLabel(snap) {
  if (!snap) return '—'
  const g = snap.gridYear != null ? `${snap.gridYear}版${snap.gridExact ? '' : '(近似)'}` : '无网格'
  const u = snap.uniMonth ? `${String(snap.uniMonth).slice(0, 4)}-${String(snap.uniMonth).slice(4, 6)}` : '无联通快照'
  return `网格 ${g} / 联通 ${u}`
}
