/**
 * 「报告取数」与「门店购买」的口径分流 —— v1.13.342
 *
 * 背景：`POST /api/smartsteps/population`（立项报告人口，v1.13.341）真正付费成功后，
 * 会在同一事务写一条 `purchases` 行，`store_type='report'`。这样设计是**必要的**：
 *   ① 购买履历要能追溯这笔消费；② 报告下次能按「点 + 半径」复用它，不重复扣费。
 *
 * 但它**不是门店购买**：
 *   · `store_name` 是候选点位名，而候选点位在独立表 `store_candidates`，不在 `markers`；
 *     ⇒ `LEFT JOIN markers` 取不到城市/区县/门店编号，订单号会退化成裸点位名。
 *   · 按 `store_name` 分组的门店统计会把它当一家店，虚增「购买次数 / 星级」。
 *   · `result_data` 只有 1001（人口）一项服务，没有门店商圈报表的 1002~1013 全套指标；
 *     ⇒ 详情图表 / 343 指标宽表 / 订单对比看板会大面积空白，用户以为「报表坏了」。
 *
 * ⇒ 所有「按门店」统计 / 关联 / 汇总的读点必须排除它；
 *   `/history` 与 `/quota` **不排除**（前者要可追溯，后者确实扣了 1 次配额）。
 *
 * 🔴 项目铁律「派生/解析算法必抽单一函数共用」：判据只在这一个文件里，
 *    各路由一律用 `STORE_ONLY_SQL` / `isReportPurchase()`，⛔ 不许就地写 'report' 字面量。
 */

export const REPORT_STORE_TYPE = 'report'

/**
 * 「商圈洞察刷新」的扣费行 —— v1.13.439
 *
 * 背景：`POST /api/districts/refresh` 原先是 4 个扣减点里**唯一不写 purchases** 的
 * （只 `UPDATE admin_quota SET remaining_quota - 1`）。而授权闸门的「账号可用次数」
 * 口径是 `users.quota − Σ purchases.quota_used` ⇒ 商圈刷新**完全不进这个分母**：
 * 给子公司分配 100 次，把 120 次全刷在商圈上，「已消耗」仍是 0、闸门仍放行，
 * 只能靠平台物理池兜底 —— 分配出去的额度在商圈这条路上没有约束力。
 *
 * 现在扣费时同事务写一条本类型的行，让闸门口径覆盖全部扣减入口。
 *
 * ⚠️ 它不是门店购买：`radius` 为 NULL（商圈是多边形，没有半径概念）、
 * `store_name` 是商圈名而非门店名、`result_data` 是多边形人口结构。
 * 因此所有「按门店」的读点都必须排除它（见 `storeOnlySql()`）。
 */
export const DISTRICT_STORE_TYPE = 'district'

/**
 * 商圈行的 `store_name` 前缀 —— 双保险。
 *
 * 主判据是 `store_type`，前缀只是**第二道**隔离：`sales-forecast` / `site-select` 等处
 * 有按 `store_name = ?` 取最近一条 `result_data` 的写法，商圈名与门店名理论上可能重名
 * （都叫「万象城」）。加了前缀后，即使某个读点漏加 `store_type` 过滤，也不会误命中。
 */
export const DISTRICT_STORE_NAME_PREFIX = '[商圈] '

/** 非门店行的类型清单 —— 新增类型只改这里 */
const NON_STORE_TYPES = [REPORT_STORE_TYPE, DISTRICT_STORE_TYPE]

/**
 * 门店口径 SQL 片段（带别名）。
 *
 * ⚠️ `p` 前缀不可省：`/by-store` 会 `LEFT JOIN markers m`，而 markers 也有 `store_type` 列，
 * 裸列名会直接报 `ambiguous column name: store_type`（v1.13.342 HTTP 层测试抓到）。
 * 用 `IS NULL OR NOT IN` 而不是 `= 'xxx'`：存量行的 store_type 允许为空，不能把它误排除。
 *
 * ⚠️ 不是所有查询都给 purchases 起了别名（如 sales-forecast / site-select 是裸 `FROM purchases`），
 * 那种场景用 `storeOnlySql('')`，⛔ 不要自己复制这段 SQL。
 */
export function storeOnlySql(alias = 'p') {
  const col = alias ? `${alias}.store_type` : 'store_type'
  const list = NON_STORE_TYPES.map((t) => `'${t}'`).join(', ')
  return `(${col} IS NULL OR ${col} NOT IN (${list}))`
}

/** 默认形式（`p.` 前缀），供已有 `FROM purchases p` 的读点直接拼 */
export const STORE_ONLY_SQL = storeOnlySql('p')

/**
 * **只排除商圈行**（保留 report 行）—— v1.13.439
 *
 * 为什么不能一律用 `storeOnlySql()`：销售预测（`sales-forecast.js` 的
 * `boughtRows` / `unRows` / `boughtNames`）与选址复用（`site-select.js` /
 * `smartsteps.js` / `candidates.js`）读的是**候选点位**的已购人口。
 * 而 `report` 行的 `store_name` 恰恰是候选点位名 ⇒ 它是这些点位的合法来源，
 * 排除掉会让「该候选点已买过人口」的判定失效（重复扣费）。
 *
 * 商圈行则绝不能进：它是多边形人口、radius 为 NULL，
 * 一旦被当成点位复用 ⇒ 拿一个"整片商圈"的数去当"500 米圆"的数用。
 */
export function excludeDistrictSql(alias = '') {
  const col = alias ? `${alias}.store_type` : 'store_type'
  return `(${col} IS NULL OR ${col} <> '${DISTRICT_STORE_TYPE}')`
}

/** 该行是不是「立项报告人口取数」 */
export function isReportPurchase(storeType) {
  return String(storeType || '') === REPORT_STORE_TYPE
}

/** 该行是不是「商圈洞察刷新」 */
export function isDistrictPurchase(storeType) {
  return String(storeType || '') === DISTRICT_STORE_TYPE
}

/** 该行是否属于「非门店」类（报告取数 / 商圈刷新）—— 按门店语义的读点一律排除 */
export function isNonStorePurchase(storeType) {
  return NON_STORE_TYPES.includes(String(storeType || ''))
}

/** 展示用类型名：非门店行显示中文，其余保持原值（已开业 / 重点候选 / 一般候选 …） */
export function storeTypeLabel(storeType) {
  if (isReportPurchase(storeType)) return '报告取数'
  if (isDistrictPurchase(storeType)) return '商圈人口'
  return storeType || ''
}

/** 报告取数行的来源说明（履历 / 详情共用，⛔ 不在两个组件里各写一份文案） */
export const REPORT_SOURCE_NOTE =
  '立项报告人口取数（候选点位）· 仅含联通 1001 人口服务，不含门店商圈全套指标；报表导出与对比看板的其余指标为空属正常。'

/** 商圈刷新行的来源说明 */
export const DISTRICT_SOURCE_NOTE =
  '商圈洞察「刷新最新数据」取数（多边形人口）· 计入配额消耗，但不对应门店，故无半径与门店维度指标。'

/**
 * 「从 Excel 报表导入」的行识别 —— v1.13.430
 *
 * 背景：`POST /api/purchase/import/commit` 落库时在 `result_data` 里写了 `importMeta`
 * （文件名 / 解析出的原名 / 确认后的门店名 / 是否人工确认）。这批行与「真调联通购买」
 * 在表结构上**完全同形**（同 radius、同 city_month、同 store_type），只有这个键能区分。
 *
 * 为什么必须区分：门店对比 / 相似店 / 排名 会把命中的那条记录的人口数直接摆到表里，
 * 但导入的是**报表导出时点**的月份（如 202609），新购是当前月份 ⇒ 不标来源与月份，
 * 用户会把两个期次的数字并排当同期比较。这不是数据错误，是**没有告知**。
 *
 * 判据为什么不用别的列：
 *   · `quota_used === 0` —— 站不住：退款中/试用/补偿的行同样可能是 0，会误伤真购买；
 *   · `store_type`      —— 导入写的是门店自身类型（如「重点候选」），与购买无法区分；
 *   · `reportRows`      —— 目前只有导入会写，但它本质是**渲染快照**，语义不该兼作来源判据。
 *
 * ⚠️ 判据只在本文件，⛔ 别处写 `'"importMeta"'` 字面量（改键名会漏改）。
 * ⚠️ SQL 片段带 `p.` 前缀，与 `STORE_ONLY_SQL` 同理（`/by-store` 有 JOIN）。
 */
export const IMPORT_META_KEY = 'importMeta'

/**
 * 🔴 匹配的是 **`"importMeta":`（带冒号）**，不是 `"importMeta"`。
 * 只匹配键名会让「某个字段的**值**刚好是字符串 importMeta」的记录被误判成导入行
 * （如备注/文件名里出现该串）。冒号是 JSON 键的**结构性**标记，不会出现在值里。
 */
export const IMPORT_FLAG_SQL =
  `(p.result_data IS NOT NULL AND p.result_data LIKE '%"${IMPORT_META_KEY}":%')`

/**
 * 前端展示用的来源标记。`isImport === null/undefined` ⇒ 调用方没判（老接口），
 * 此时不要瞎猜成「购买」，由调用方自行决定是否展示。
 * ⚠️ 名字带 `import` 前缀：与 `visibleScope.js::sourceLabels`（集团来源账号）不是一回事。
 * @param {boolean|null|undefined} isImport
 * @returns {'导入'|'购买'|''}
 */
export function importSourceLabel(isImport) {
  if (isImport === true) return '导入'
  if (isImport === false) return '购买'
  return ''
}

/**
 * JS 侧同一判据（给只有已解析 result_data 的读点用，如详情 / 分享）。
 * 兼容字符串与对象两种形态。
 * 🔴 字符串走 `JSON.parse` 精确判键 —— 不能只 `includes('"importMeta"')`：
 *    值里出现该串（备注、文件名）会被误判成导入行，而这两处的后果是「来源标错」。
 *    43KB 解析一次约 0.5ms，只在详情/分享这种单行场景调用，不值得为省这点而牺牲正确性。
 */
export function isImportPurchase(resultData) {
  if (typeof resultData === 'string') {
    if (!resultData.includes(`"${IMPORT_META_KEY}"`)) return false   // 快速失败
    try {
      resultData = JSON.parse(resultData)
    } catch {
      // 非 JSON 串（result_data 理论上不会出现）⇒ 退化为键形态匹配，宁可多判也不漏判导入
      return new RegExp(`"${IMPORT_META_KEY}"\\s*:`).test(resultData)
    }
  }
  if (!resultData || typeof resultData !== 'object') return false
  return resultData[IMPORT_META_KEY] != null
}

/**
 * 从 `purchases.result_data` 里取出实际包含的服务码。
 * 兼容三种存量外壳：{ apiResult: {...} } / 裸 { '1001': ... } / 数组。
 * 用途：详情里说明「为什么这张表没有客流 / 消费指标」—— 不是坏了，是只买了人口服务。
 */
export function storedServiceCodes(resultData) {
  let obj = resultData
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj) } catch { return [] }
  }
  if (!obj || typeof obj !== 'object') return []
  const api = (obj.apiResult && typeof obj.apiResult === 'object') ? obj.apiResult : obj
  if (Array.isArray(api)) {
    return api.map((x) => String(x?.service_code ?? '')).filter(Boolean)
  }
  return Object.keys(api).filter((k) => /^\d{4}$/.test(k)).sort()
}
