/**
 * 自定义字段「值」的匹配 / 清洗 / 合并（v1.13.537，设计稿 v2 §6）
 *
 * 用在三处：
 *   ① 门店台账导入 `/api/markers/import`（新建行顺带写自定义字段值）
 *   ② 导入字段值 `/api/markers/import-custom-values`（按编号/店名匹配已有门店，写自定义字段值）
 *   ③ 模板 / 测试（表头与字段值的清洗口径唯一来源）
 *
 * 匹配规则（严格精确、⛔ 模糊/LIKE/猜列；设计稿 v2 §6.1）：
 *   表头 → ① 自定义 `field_key`（cf_xxxxxxxx）→ ② 当前生效显示名（prefs.label || defs.label）
 *          → ③ `defs.label`（改过显示名后的旧中文名）
 *   系统字段的 key / 中文名（SYSTEM_RESERVED_NAMES）一律走系统列，⛔ 不参与自定义匹配；
 *   都未命中 ⇒ `unrecognized`（调用方负责提示，⛔ 不自动建字段）。
 *
 * 值清洗（设计稿 v2 §6.4）：
 *   text   trim + 截断 500 字
 *   number parseFloat + isFinite
 *   date   YYYY-MM-DD / YYYY/M/D → 归一化 YYYY-MM-DD（校验真实日期）
 *   select 必须命中 options（trim 后精确匹配）
 *   单行 JSON > 8192 字节 ⇒ 该行自定义值整体丢弃（由调用方计数），⛔ 不让整行失败。
 */
import { SYSTEM_RESERVED_NAMES, normFieldName } from './storeSystemFields.js'

/** 文本字段值最大长度（截断，不报错） */
export const MAX_TEXT_LEN = 500
/** 单行 custom_fields JSON 体积上限（字符数，与 design v2 §10 一致） */
export const MAX_ROW_BYTES = 8192
/** 允许的字段类型（与 markerFields.js 的 FIELD_TYPES 一致） */
export const CUSTOM_TYPES = ['text', 'number', 'date', 'select']

/** 某字段的「生效显示名」：prefs.label 非空则覆盖定义名 */
export function effectiveLabel(def, prefsLabels = {}) {
  const raw = prefsLabels instanceof Map ? prefsLabels.get(def.key) : (prefsLabels || {})[def.key]
  const s = String(raw ?? '').trim()
  return s || String(def.label || def.key || '')
}

/**
 * 构建表头匹配表（归一化表头 → field_key）
 * 优先级：field_key > 生效显示名 > 定义名（后者被前者覆盖）
 */
export function buildFieldMatchers(defs = [], prefsLabels = {}) {
  const byHeader = new Map()
  const set = (name, key) => {
    const n = normFieldName(name)
    if (n) byHeader.set(n, key)
  }
  for (const d of defs || []) set(d.label, d.key)              // ③ 定义名（旧中文名）
  for (const d of defs || []) set(effectiveLabel(d, prefsLabels), d.key) // ② 生效显示名
  for (const d of defs || []) set(d.key, d.key)                // ① 字段编号（模板表头）
  return byHeader
}

/**
 * 表头 → 自定义字段列映射。
 * @param {string[]} headers CSV 表头
 * @param {Array} defs 该账号未删除的自定义字段定义（API 格式）
 * @param {object|Map} prefsLabels field_key → 显示名
 * @returns {{ columns: Array<{header:string,key:string,def:object}>, duplicates: Array<{header:string,key:string,label:string,usedHeader:string}>, unrecognized: string[], systemHeaders: string[] }}
 *   columns     成功匹配到自定义字段的列（同一字段多列命中时只有第一列生效）
 *   duplicates  指向同一字段但被忽略的后续列
 *   unrecognized 既不是系统保留名、也不是自定义字段的列（⛔ 不自动建字段）
 *   systemHeaders 系统字段 key / 中文名（由系统列逻辑处理，不纳入自定义匹配）
 */
export function buildColumnMapping(headers = [], defs = [], prefsLabels = {}) {
  const byKey = new Map((defs || []).map((d) => [d.key, d]))
  const matchers = buildFieldMatchers(defs, prefsLabels)
  const columns = []
  const duplicates = []
  const unrecognized = []
  const systemHeaders = []
  const usedKeys = new Map()
  const seen = new Set()
  for (const raw of headers || []) {
    const header = String(raw ?? '')
    if (!header || seen.has(header)) continue
    seen.add(header)
    const norm = normFieldName(header)
    if (!norm) continue
    const key = matchers.get(norm)
    if (key && byKey.has(key)) {
      if (usedKeys.has(key)) {
        duplicates.push({ header, key, label: effectiveLabel(byKey.get(key), prefsLabels), usedHeader: usedKeys.get(key) })
      } else {
        usedKeys.set(key, header)
        columns.push({ header, key, def: byKey.get(key) })
      }
      continue
    }
    if (SYSTEM_RESERVED_NAMES.has(norm)) {
      systemHeaders.push(header)
      continue
    }
    unrecognized.push(header)
  }
  return { columns, duplicates, unrecognized, systemHeaders }
}

const pad2 = (n) => String(n).padStart(2, '0')

/**
 * 按字段类型清洗单个单元格的值。
 * @returns {{ok:true, value:any, truncated?:boolean} | {ok:false, empty?:boolean, reason?:string, raw?:string}}
 */
export function cleanCustomValue(def, raw) {
  const type = def?.type || 'text'
  const str = raw === null || raw === undefined ? '' : String(raw)
  const trimmed = str.trim()
  if (trimmed === '') return { ok: false, empty: true }

  if (type === 'number') {
    const n = parseFloat(trimmed)
    if (!Number.isFinite(n)) return { ok: false, reason: 'not_number', raw: trimmed }
    return { ok: true, value: n }
  }

  if (type === 'date') {
    const m = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
    if (!m) return { ok: false, reason: 'not_date', raw: trimmed }
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    if (y < 1900 || y > 2999 || mo < 1 || mo > 12 || d < 1 || d > 31) {
      return { ok: false, reason: 'not_date', raw: trimmed }
    }
    const dt = new Date(Date.UTC(y, mo - 1, d))
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
      return { ok: false, reason: 'not_date', raw: trimmed }
    }
    return { ok: true, value: `${y}-${pad2(mo)}-${pad2(d)}` }
  }

  if (type === 'select') {
    const opts = Array.isArray(def?.options) ? def.options : []
    if (!opts.includes(trimmed)) return { ok: false, reason: 'not_option', raw: trimmed }
    return { ok: true, value: trimmed }
  }

  // text（默认）
  return trimmed.length > MAX_TEXT_LEN
    ? { ok: true, value: trimmed.slice(0, MAX_TEXT_LEN), truncated: true }
    : { ok: true, value: trimmed }
}

/**
 * 按列映射取出**一行**的自定义字段值。
 * 空单元格不写入（不清空已有值）；非法值只丢该值并进 errors；必填缺失只提醒不阻断。
 * @param {object} row       Papa.parse 后的行对象（键=表头）
 * @param {Array}  columns   buildColumnMapping().columns
 * @param {object|Map} prefsLabels
 * @returns {{ values: object, errors: Array<{key:string,label:string,reason:string,raw:string}>, requiredMissing: Array<{key:string,label:string}> }}
 */
export function collectCustomValues(row, columns = [], prefsLabels = {}) {
  const values = {}
  const errors = []
  for (const col of columns || []) {
    const def = col.def
    if (!def) continue
    const raw = row ? row[col.header] : undefined
    const r = cleanCustomValue(def, raw)
    if (r.ok) {
      values[def.key] = r.value
    } else if (!r.empty) {
      errors.push({
        key: def.key,
        label: effectiveLabel(def, prefsLabels),
        reason: r.reason || 'invalid',
        raw: String(r.raw ?? '').slice(0, 60)
      })
    }
  }
  const requiredMissing = []
  for (const col of columns || []) {
    const def = col.def
    if (!def || !def.required) continue
    if (!(def.key in values)) {
      requiredMissing.push({ key: def.key, label: effectiveLabel(def, prefsLabels) })
    }
  }
  return { values, errors, requiredMissing }
}

/** 解析 markers.custom_fields JSON（坏 JSON / 非对象 ⇒ {}） */
export function parseCustomFields(raw) {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch (e) {
    return {}
  }
}

/**
 * 把本行新值合并到已有自定义字段 JSON，并校验单行体积上限（8192）。
 * @returns {{ json: string|null, bytes: number, oversize: boolean }}
 *   oversize=true 时 json=null（调用方丢弃该行自定义值、门店照常保留）
 */
export function mergeCustomFields(existingRaw, values = {}) {
  const base = parseCustomFields(existingRaw)
  const merged = { ...base, ...(values || {}) }
  const json = JSON.stringify(merged)
  if (json.length > MAX_ROW_BYTES) {
    return { json: null, bytes: json.length, oversize: true }
  }
  return { json, bytes: json.length, oversize: false }
}

/** 把 errors 数组聚合成「字段 → 次数」映射（结果页展示用） */
export function countByLabel(errors = [], key = 'label') {
  const out = {}
  for (const e of errors || []) {
    const k = e[key] || e.key || '未知字段'
    out[k] = (out[k] || 0) + 1
  }
  return out
}

// ---------------------------------------------------------------------------
// 读取该账号的自定义字段定义与显示名（供 routes/markers.js 导入链路使用）
// ---------------------------------------------------------------------------

/** 安全解析 options JSON（存的是字符串数组） */
function parseOptionsSafe(raw) {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.map((x) => String(x)) : []
  } catch (e) {
    return []
  }
}

/** 该账号**未删除**的自定义字段定义（API 格式，按创建顺序；与 routes/markerFields.js::defToApi 同构） */
export function loadCustomDefs(db, userId) {
  const rows = db.prepare(
    `SELECT field_key, label, field_type, options, required, note
       FROM marker_field_defs
      WHERE user_id = ? AND deleted_at IS NULL
      ORDER BY created_at, field_key`
  ).all(userId)
  return rows.map((r) => ({
    key: r.field_key,
    label: r.label,
    type: r.field_type || 'text',
    options: parseOptionsSafe(r.options),
    required: Number(r.required) === 1,
    note: r.note || ''
  }))
}

/** 该账号在 prefs 里给字段改过的显示名：Map<field_key, label>（只含非空） */
export function loadPrefsLabels(db, userId) {
  const m = new Map()
  const rows = db.prepare(
    `SELECT field_key, label FROM marker_field_prefs
      WHERE user_id = ? AND label IS NOT NULL AND TRIM(label) <> ''`
  ).all(userId)
  for (const r of rows) m.set(r.field_key, r.label)
  return m
}
