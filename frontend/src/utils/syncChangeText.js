// ============================================================================
// 同步预览「更新」行的差异说明 —— 纯逻辑（零 UI 依赖，便于 vitest 直测）
// ----------------------------------------------------------------------------
// 背景（v1.13.472 修显示缺陷）：
//   竞品换期重传时，导入按**品牌** `DELETE 旧行 + INSERT 新行`（源行 id 全变）。
//   后端 v1.13.471 的 `isStaleOwnMirror()` 会把子公司镜像**改挂到新源行**，
//   这类行计入 `items.updated` 但带 `pointerOnly: true`、`changes: []`
//   —— 业务字段一字未变，变的只是 `origin_row_id` 这根指针。
//
//   旧实现：`(row.changes || []).map(...).join('；')` 对空数组返回 `''`
//   ⇒ 「说明」列渲染成一片空白，用户看到「更新」标签却没有任何差异，
//     无法判断是「数据真的没变」还是「页面没渲染出来」。
//
//   本模块只负责「这行该写什么说明」，不碰 DOM；数字/空值格式化也收在这里，
//   避免格式化口径散落在模板与函数里。
// ============================================================================

/** 纯指针变更（源行换期重编号、镜像改挂）的说明文案 */
export const POINTER_ONLY_TEXT = '仅重新挂接（源门店编号变化，门店数据未变）'

/** 兜底：既没有 changes 也不是 pointerOnly —— ⛔ 宁可显式写一句，也不留空白 */
export const NO_CHANGE_TEXT = '无字段变化'

/** 与后端 syncCore.SNAPSHOT_KIND 同值（快照行的 kind 标识） */
export const SNAPSHOT_KIND = 'competitor_snapshots'

/** null / undefined / 空串统一显示「空」，避免界面上出现 `null` 或空洞 */
export function formatChangeValue (v) {
  return (v === null || v === undefined || v === '') ? '空' : String(v)
}

/**
 * 快照行的「明细变了但头表计数没变」说明。
 *
 * 只在一种情况下出现：同一期次重传，本辖区**行数恰好相同**、门店被整批替换
 * ⇒ 后端 `changes`（total_count / open_count 等）为空，但 `detailChanged = true`。
 * 此时若显示「无字段变化」是错的：明细确实换了，只是总数没动。
 */
export function snapshotDetailOnlyText (row) {
  return `明细已更新（本辖区 ${row?.detailRows ?? 0} 行，门店有增减）`
}

/**
 * 「更新」行的差异说明。
 *
 * @param {object} row previewRows 里的一行（`{...items.updated, action:'updated'}`）
 * @returns {string} **永不返回空串**
 */
export function syncChangeText (row) {
  const list = Array.isArray(row?.changes) ? row.changes : []
  if (list.length) {
    return list
      .map(c => `${c?.field ?? '?'}: ${formatChangeValue(c?.from)} → ${formatChangeValue(c?.to)}`)
      .join('；')
  }
  // 后端三条 updated 路径都会显式给判据，按语义优先级回显：
  //   ① 竞品/门店「重挂认领」 ⇒ pointerOnly=true（业务字段未变，只换了 origin_row_id）
  //   ② 快照「明细整批替换、行数恰好相同」 ⇒ detailChanged=true（头表计数没变）
  //   ③ 其余（理论上不出现）
  if (row?.pointerOnly) return POINTER_ONLY_TEXT
  if (row?.kind === SNAPSHOT_KIND && row?.detailChanged) return snapshotDetailOnlyText(row)
  return NO_CHANGE_TEXT
}
