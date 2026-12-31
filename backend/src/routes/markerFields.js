/**
 * 「我的门店」列表字段设置（v1.13.455 显示偏好 + v1.13.536 自定义字段定义 + v1.13.537 定义复制/导入模板）
 *
 * ── 这个模块负责什么 ──────────────────────────────────────────────────────
 * ① `/prefs`：存"**这个账号**希望列表怎么显示这些字段"：显示名（label）、是否显示（visible）、顺序（sort_order）。
 *    系统字段与自定义字段**共用同一套显示规则**（`label` 非空覆盖默认名，空则回落）。
 * ② `/defs`：该账号的**自定义字段定义**（v1.13.536，设计稿 v2 §3/§4）：
 *    字段名 label / 类型 field_type / 下拉选项 options / 是否必填 required / 说明 note，软删（deleted_at）。
 *    值不在这里存 —— 值按 `{ "cf_xxxxxxxx": 值 }` 存在 `markers.custom_fields`（JSON 文本）。
 * ③ `/defs/copy`（v1.13.537）：把字段**定义**复制给其他账号（集团总部给成员 / 管理员给任意账号）——
 *    只复制字段名/类型/选项/必填/说明，⛔ 不复制任何值，⛔ 不自动同步；目标端生成新 `cf_` 编号。
 * ④ `/import-template`（v1.13.537）：当前账号的「导入字段值」CSV 模板（表头＝门店编号、门店名称、自定义字段显示名）。
 *
 * ⛔ 它**不做**什么（边界，别越界）：
 *   · 不改 markers 既有 43 列 —— 只新增 1 个 `custom_fields` 列；
 *   · 不影响任何算法 —— 体检 / 销售预测 / 开点余地 / AI 全按真实列名读，
 *     自定义字段只做记录 / 展示 / 导入 / 导出（设计稿 v2 §9）；
 *   · 不跨账号 —— 定义与 prefs 都按 `user_id` 落；`custom_fields` 已列入 syncCore 同步黑名单；
 *     唯一的跨账号动作是用户主动发起的「定义复制」，且 Copy 不搬任何值。
 *
 * 🔴 为什么 field_key 必须是**真实列名**（系统字段）或 `cf_xxxxxxxx`（自定义字段）：
 *   改名只换 label，key 永远稳定 ⇒ 不会出现「改个显示名就整列空白」。
 *   前端还有几个**虚字段**（如 `population` = 联通人口年月，数据不在 markers 表里），
 *   它们也用固定 key，后端一律按不透明字符串存（⛔ 不做白名单校验：
 *   字段会继续演进，硬编码白名单迟早漂移，反而制造"新字段存不进去"的怪问题）。
 *
 * 为什么按账号隔离：字段显示习惯是个人偏好（同公司两个人可能一个只看面积一个只看座位），
 *   与集团/子公司的数据可见域无关，故只按 `user_id` 落，不做组织级共享。
 *
 * 🔴 撞名校验（设计稿 v2 §4.1）：自定义字段名 / 显示名不得与系统字段名或同账号其它字段重名 ——
 *   导入按中文表头精确匹配，重名会让值不知该进哪个字段。系统字段保留名真源见 utils/storeSystemFields.js。
 */
import express from 'express'
import crypto from 'node:crypto'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'
import {
  SYSTEM_LIST_FIELD_LABELS,
  SYSTEM_RESERVED_NAMES,
  normFieldName
} from '../utils/storeSystemFields.js'

const router = express.Router()

/**
 * 为新字段生成 `cf_` + 8 位 hex 编号：在该账号下不重复，且**永不复用**已删字段的 key
 * （历史值还挂在旧 key 上，复用会把旧值"借尸还魂"）。
 */
function newFieldKey(db, userId) {
  for (let i = 0; i < 12; i++) {
    const cand = 'cf_' + crypto.randomBytes(4).toString('hex')
    const exists = db.prepare('SELECT 1 AS x FROM marker_field_defs WHERE user_id = ? AND field_key = ?').get(userId, cand)
    if (!exists) return cand
  }
  return ''
}

/** CSV 单元格转义（字段名可能含逗号/引号） */
function csvCell(v) {
  const s = String(v ?? '')
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

/**
 * 该账号可把「自定义字段定义」复制给哪些账号（v1.13.537）
 *   · admin  → 任意其他账号（scope='admin'）
 *   · 集团总部（organizations.owner_user_id=我，且未解散）→ 该集团成员（scope='org'）
 *   · 其他账号 → 无目标（scope='none'）
 * 复制只是把「字段定义」发过去（各自生成新 key、不搬任何值），不涉及数据可见域。
 */
function listCopyTargets(db, user) {
  const uid = user.id
  if (user.role === 'admin') {
    const rows = db.prepare(
      `SELECT id, username, company, role FROM users WHERE id <> ? ORDER BY id`
    ).all(uid)
    return {
      scope: 'admin',
      targets: rows.map((r) => ({ id: r.id, username: r.username, company: r.company || '', role: r.role || 'user' }))
    }
  }
  const org = db.prepare(
    `SELECT id, name FROM organizations WHERE owner_user_id = ? AND dissolved_at IS NULL ORDER BY id LIMIT 1`
  ).get(uid)
  if (!org) return { scope: 'none', targets: [] }
  const rows = db.prepare(
    `SELECT u.id, u.username, u.company, u.role
       FROM org_members m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = ? AND m.user_id <> ? AND m.member_role != 'owner'
      ORDER BY m.joined_at, u.id`
  ).all(org.id, uid)
  return {
    scope: 'org',
    orgName: org.name,
    targets: rows.map((r) => ({ id: r.id, username: r.username, company: r.company || '', role: r.role || 'user' }))
  }
}

/**
 * 单个账号最多存多少条偏好（防刷库）。
 * v1.13.536：13 个系统字段 + 最多 60 个自定义字段 = 73，原值 60 装不下 ⇒ 放宽到 200。
 */
const MAX_FIELDS = 200
/** 显示名长度上限（与表头可读性匹配） */
const MAX_LABEL_LEN = 20
/** field_key 长度上限（真实列名最长 16 字符，留余量） */
const MAX_KEY_LEN = 32
/** 每个账号最多建多少个自定义字段（够装一份 53 列的第三方报表字段 + 余量） */
const MAX_CUSTOM_FIELDS = 60
/** 字段说明长度上限 */
const MAX_NOTE_LEN = 120
/** 允许的字段类型 */
const FIELD_TYPES = ['text', 'number', 'date', 'select']
/** 下拉字段选项个数与长度上限 */
const MIN_OPTIONS = 2
const MAX_OPTIONS = 30
const MAX_OPTION_LEN = 20

/** 带 HTTP 状态码的业务错误（400/404 直接回给前端，其它当 500） */
class FieldError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function sendError(res, error, fallback, logTag) {
  if (error instanceof FieldError) {
    return res.status(error.status).json({ message: error.message })
  }
  console.error(logTag, error)
  return res.status(500).json({ message: fallback })
}

/** 解析 options JSON 列（存的是字符串数组） */
function parseOptions(raw) {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []
  } catch (e) {
    return []
  }
}

/** 定义行 → API 对象 */
function defToApi(r) {
  return {
    key: r.field_key,
    label: r.label,
    type: r.field_type,
    options: parseOptions(r.options),
    required: Number(r.required) === 1,
    note: r.note || '',
    deleted: !!r.deleted_at
  }
}

/** 该账号未删除的自定义字段定义（按创建顺序） */
function activeDefs(db, userId) {
  return db.prepare(
    `SELECT field_key, label, field_type, options, required, note, deleted_at
       FROM marker_field_defs
      WHERE user_id = ? AND deleted_at IS NULL
      ORDER BY created_at, field_key`
  ).all(userId)
}

/** 清洗下拉选项：去空、去重（忽略大小写）、限长、限个数 */
function normalizeOptions(raw) {
  if (raw === undefined || raw === null) raw = []
  if (!Array.isArray(raw)) throw new FieldError('下拉选项必须是数组')
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const s = String(item ?? '').trim()
    if (!s) continue
    if (s.length > MAX_OPTION_LEN) {
      throw new FieldError(`下拉选项「${s.slice(0, 10)}…」超过 ${MAX_OPTION_LEN} 个字`)
    }
    const n = s.toLowerCase()
    if (seen.has(n)) continue
    seen.add(n)
    out.push(s)
  }
  if (out.length < MIN_OPTIONS) throw new FieldError(`下拉字段至少需要 ${MIN_OPTIONS} 个选项`)
  if (out.length > MAX_OPTIONS) throw new FieldError(`下拉选项最多 ${MAX_OPTIONS} 个（当前 ${out.length} 个）`)
  return out
}

/**
 * 校验自定义字段「字段名」可用：非空、限长、不撞系统字段保留名、不撞同账号其它字段
 * （含其它字段在偏好里设的显示名；已删除字段与孤立偏好不占名）。
 * @returns {string} 清洗后的 label
 */
function assertLabelAvailable(db, userId, rawLabel, exceptKey = null) {
  const label = String(rawLabel ?? '').trim()
  if (!label) throw new FieldError('字段名不能为空')
  if (label.length > MAX_LABEL_LEN) throw new FieldError(`字段名不能超过 ${MAX_LABEL_LEN} 个字`)
  const norm = normFieldName(label)
  if (SYSTEM_RESERVED_NAMES.has(norm)) {
    throw new FieldError(`「${label}」是系统字段名，请换一个名称`)
  }
  const defs = db.prepare(
    `SELECT field_key, label FROM marker_field_defs WHERE user_id = ? AND deleted_at IS NULL`
  ).all(userId)
  for (const d of defs) {
    if (d.field_key === exceptKey) continue
    if (normFieldName(d.label) === norm) throw new FieldError(`已存在同名字段「${label}」`)
  }
  const activeKeys = new Set(defs.map((d) => d.field_key))
  const prefs = db.prepare(
    `SELECT field_key, label FROM marker_field_prefs
      WHERE user_id = ? AND label IS NOT NULL AND TRIM(label) <> ''`
  ).all(userId)
  for (const p of prefs) {
    if (p.field_key === exceptKey) continue
    // 只认「仍然存在的字段」：已删除字段 / 未知 key 的旧偏好不占名
    if (!activeKeys.has(p.field_key) && !(p.field_key in SYSTEM_LIST_FIELD_LABELS)) continue
    if (normFieldName(p.label) === norm) {
      throw new FieldError(`显示名「${label}」已被其他字段使用`)
    }
  }
  return label
}

/**
 * 校验本次保存的字段设置里，所有**生效显示名**互不重复、且自定义改名不撞系统字段保留名。
 * 只对已知字段（13 个列表系统字段 + 该账号未删除自定义字段）做；未知 key（历史遗留）跳过，不阻断保存。
 */
function validatePrefsLabels(db, userId, clean) {
  const prefsByKey = new Map(clean.map((f) => [f.key, f]))
  const defs = activeDefs(db, userId)
  const known = []
  for (const [key, label] of Object.entries(SYSTEM_LIST_FIELD_LABELS)) {
    known.push({ key, defaultLabel: label })
  }
  for (const d of defs) known.push({ key: d.field_key, defaultLabel: d.label })

  const eff = new Map()
  for (const f of known) {
    const p = prefsByKey.get(f.key)
    const override = p && p.label ? p.label : ''
    if (override) {
      const n = normFieldName(override)
      if (SYSTEM_RESERVED_NAMES.has(n) && n !== normFieldName(f.defaultLabel)) {
        throw new FieldError(`显示名「${override}」与系统字段重名，请换一个名称`)
      }
    }
    eff.set(f.key, override || f.defaultLabel)
  }
  const seen = new Map()
  for (const f of known) {
    const label = eff.get(f.key)
    const n = normFieldName(label)
    if (seen.has(n)) {
      throw new FieldError(`显示名「${label}」重复，请为不同字段使用不同名称`)
    }
    seen.set(n, f.key)
  }
}

/**
 * GET /api/marker-fields/prefs
 * 返回该账号的字段偏好（只返回**改过**的字段，前端负责与默认清单合并）。
 * 没配过 ⇒ `{ fields: [] }`，前端就用全默认，不写库。
 */
router.get('/prefs', authenticate, (req, res) => {
  try {
    const db = getDb()
    const rows = db.prepare(
      `SELECT field_key, label, visible, sort_order
         FROM marker_field_prefs
        WHERE user_id = ?
        ORDER BY sort_order IS NULL, sort_order, field_key`
    ).all(req.user.id)

    res.json({
      fields: rows.map((r) => ({
        key: r.field_key,
        label: r.label || '',
        visible: Number(r.visible) === 1,
        order: r.sort_order === null || r.sort_order === undefined ? null : Number(r.sort_order)
      }))
    })
  } catch (error) {
    console.error('[markerFields] 读取字段偏好失败:', error)
    res.status(500).json({ message: '获取字段设置失败' })
  }
})

/**
 * PUT /api/marker-fields/prefs
 * 全量覆盖该账号的字段偏好。
 *
 * body: `{ fields: [{ key, label, visible, order }] }`
 * 语义是「这一份就是全部」—— 所以先删后插。传空数组 = 清空回默认。
 *
 * 🔴 必须包事务：sql.js 在非事务态下每次 run() 都会 `db.export()` + 整库写盘，
 *    几十条逐条 run 就是几十次全库落盘（本项目曾因此触发内核 kcompactd 卡死）。
 */
router.put('/prefs', authenticate, (req, res) => {
  try {
    const raw = req.body?.fields
    if (!Array.isArray(raw)) {
      return res.status(400).json({ message: 'fields 必须是数组' })
    }
    if (raw.length > MAX_FIELDS) {
      return res.status(400).json({ message: `字段设置最多 ${MAX_FIELDS} 项（当前 ${raw.length} 项）` })
    }

    // 清洗：丢掉没有 key 的项、去重（后者覆盖前者）、截断超长文本
    const seen = new Set()
    const clean = []
    for (const f of raw) {
      const key = String(f?.key ?? '').trim()
      if (!key || key.length > MAX_KEY_LEN || seen.has(key)) continue
      seen.add(key)
      const label = String(f?.label ?? '').trim().slice(0, MAX_LABEL_LEN)
      const order = Number.isFinite(Number(f?.order)) ? Number(f.order) : null
      clean.push({ key, label, visible: f?.visible === false || f?.visible === 0 || f?.visible === '0' ? 0 : 1, order })
    }

    const db = getDb()
    // 显示名撞名校验（改完再查，失败直接 400、不落任何数据）
    validatePrefsLabels(db, req.user.id, clean)

    db.beginTx()
    try {
      db.prepare('DELETE FROM marker_field_prefs WHERE user_id = ?').run(req.user.id)
      const ins = db.prepare(
        `INSERT INTO marker_field_prefs (user_id, field_key, label, visible, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))`
      )
      for (const f of clean) {
        ins.run(req.user.id, f.key, f.label || null, f.visible, f.order)
      }
      db.commitTx()
    } catch (e) {
      try { db.rollbackTx() } catch (e2) { /* 事务已结束等情况忽略 */ }
      throw e
    }

    res.json({ message: `已保存 ${clean.length} 项字段设置`, saved: clean.length })
  } catch (error) {
    return sendError(res, error, '保存字段设置失败', '[markerFields] 保存字段偏好失败:')
  }
})

// ============================================================================
// 自定义字段定义（v1.13.536）
// ============================================================================

/**
 * GET /api/marker-fields/import-template
 * 「导入字段值」的 CSV 模板（v1.13.537）：表头＝门店编号、门店名称 + 该账号当前未删除自定义字段的生效显示名。
 * 带 BOM 以便 Excel 正确识别 UTF-8。
 */
router.get('/import-template', authenticate, (req, res) => {
  try {
    const db = getDb()
    const uid = req.user.id
    const defs = activeDefs(db, uid)
    const prefsRows = db.prepare(
      `SELECT field_key, label FROM marker_field_prefs
        WHERE user_id = ? AND label IS NOT NULL AND TRIM(label) <> ''`
    ).all(uid)
    const prefs = new Map(prefsRows.map((p) => [p.field_key, p.label]))
    const header = ['门店编号', '门店名称', ...defs.map((d) => prefs.get(d.field_key) || d.label)]
    const csv = '\ufeff' + header.map(csvCell).join(',') + '\r\n'
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="store-custom-fields-template.csv"')
    res.send(csv)
  } catch (error) {
    return sendError(res, error, '生成模板失败', '[markerFields] 生成字段导入模板失败:')
  }
})

/**
 * GET /api/marker-fields/copy-targets
 * 可复制字段定义的目标账号：admin → 任意其他账号；集团总部 → 该集团成员；其余 → 空。
 */
router.get('/copy-targets', authenticate, (req, res) => {
  try {
    const db = getDb()
    res.json(listCopyTargets(db, req.user))
  } catch (error) {
    return sendError(res, error, '获取可复制账号失败', '[markerFields] 读取可复制账号失败:')
  }
})

/**
 * GET /api/marker-fields/defs
 * 该账号的自定义字段定义。默认只返回未删除的；`?includeDeleted=1` 连已删除的一起返回（回收站）。
 */
router.get('/defs', authenticate, (req, res) => {
  try {
    const db = getDb()
    const includeDeleted = req.query.includeDeleted === '1' || req.query.includeDeleted === 'true'
    const rows = db.prepare(
      `SELECT field_key, label, field_type, options, required, note, deleted_at
         FROM marker_field_defs
        WHERE user_id = ? ${includeDeleted ? '' : 'AND deleted_at IS NULL'}
        ORDER BY created_at, field_key`
    ).all(req.user.id)
    res.json({ fields: rows.map(defToApi) })
  } catch (error) {
    return sendError(res, error, '获取自定义字段失败', '[markerFields] 读取自定义字段失败:')
  }
})

/**
 * POST /api/marker-fields/defs/copy（v1.13.537）
 * 把本账号的字段**定义**复制给其他账号（集团总部 → 子公司成员；admin → 任意账号）。
 * body: `{ keys?: string[], targetUserIds: number[] }`；`keys` 省略或空数组 = 当前账号全部未删除字段。
 *
 * 🔴 只复制 label / field_type / options / required / note：
 *    · ⛔ 不复制值（markers.custom_fields 不跨账号，设计稿 v2 §8）；
 *    · ⛔ 不复制显示偏好（prefs 是各账号自己的显示习惯）；
 *    · 目标端各自生成新 `cf_` 编号；同名已存在 / 撞目标显示名 / 对方达上限 ⇒ 跳过该项并在结果里说明。
 */
router.post('/defs/copy', authenticate, (req, res) => {
  try {
    const db = getDb()
    const uid = req.user.id
    const body = req.body || {}
    const rawKeys = body.keys
    if (rawKeys !== undefined && rawKeys !== null && !Array.isArray(rawKeys)) {
      throw new FieldError('keys 必须是数组')
    }
    const targetIds = [...new Set(
      (Array.isArray(body.targetUserIds) ? body.targetUserIds : [])
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0)
    )]
    if (!targetIds.length) throw new FieldError('请选择要复制到的账号')
    if (targetIds.includes(uid)) throw new FieldError('不能复制给自己')

    const mine = activeDefs(db, uid)
    if (!mine.length) throw new FieldError('当前账号还没有自定义字段，请先新增字段')
    let sources = mine
    if (Array.isArray(rawKeys) && rawKeys.length) {
      const want = [...new Set(rawKeys.map((k) => String(k || '').trim()).filter(Boolean))]
      const byKey = new Map(mine.map((d) => [d.field_key, d]))
      const missing = want.filter((k) => !byKey.has(k))
      if (missing.length) throw new FieldError(`字段不存在或已删除：${missing.slice(0, 3).join('、')}`)
      sources = want.map((k) => byKey.get(k))
    }

    const allowed = new Set(listCopyTargets(db, req.user).targets.map((t) => t.id))
    const denied = targetIds.filter((id) => !allowed.has(id))
    if (denied.length) {
      throw new FieldError('无权复制到所选账号（仅集团总部可复制给成员，或管理员复制给任意账号）', 403)
    }

    const results = []
    let addedCount = 0
    let skippedCount = 0
    db.beginTx()
    try {
      for (const tid of targetIds) {
        const tu = db.prepare('SELECT id, username FROM users WHERE id = ?').get(tid)
        if (!tu) {
          const skipped = sources.map((d) => ({ label: d.label, reason: '账号不存在' }))
          skippedCount += skipped.length
          results.push({ userId: tid, username: `#${tid}`, added: [], skipped })
          continue
        }
        const added = []
        const skipped = []
        let count = db.prepare(
          `SELECT COUNT(*) AS n FROM marker_field_defs WHERE user_id = ? AND deleted_at IS NULL`
        ).get(tid)?.n || 0
        for (const s of sources) {
          if (count >= MAX_CUSTOM_FIELDS) {
            skipped.push({ label: s.label, reason: `对方已达上限（${MAX_CUSTOM_FIELDS} 个）` })
            continue
          }
          let label
          try {
            label = assertLabelAvailable(db, tid, s.label)
          } catch (e) {
            skipped.push({ label: s.label, reason: e instanceof FieldError ? e.message : '字段名校验失败' })
            continue
          }
          const key = newFieldKey(db, tid)
          if (!key) {
            skipped.push({ label: s.label, reason: '生成字段编号失败' })
            continue
          }
          const type = s.field_type
          db.prepare(
            `INSERT INTO marker_field_defs (user_id, field_key, label, field_type, options, required, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
          ).run(
            tid, key, label, type,
            type === 'select' ? (s.options || null) : null,
            Number(s.required) === 1 ? 1 : 0,
            s.note || ''
          )
          added.push({ key, label })
          count++
        }
        addedCount += added.length
        skippedCount += skipped.length
        results.push({ userId: tid, username: tu.username, added, skipped })
      }
      db.commitTx()
    } catch (e) {
      try { db.rollbackTx() } catch (e2) { /* 忽略 */ }
      throw e
    }

    const hitAccounts = results.filter((r) => r.added.length).length
    res.json({
      message: addedCount > 0
        ? `已复制 ${addedCount} 个字段定义到 ${hitAccounts} 个账号` + (skippedCount > 0 ? `（跳过 ${skippedCount} 个）` : '')
        : `未复制任何字段（跳过 ${skippedCount} 个，详见结果）`,
      addedCount,
      skippedCount,
      results
    })
  } catch (error) {
    return sendError(res, error, '复制字段定义失败', '[markerFields] 复制字段定义失败:')
  }
})

/**
 * POST /api/marker-fields/defs
 * 新建自定义字段。body: `{ label, type?, options?, required?, note? }`；`key` 由服务端生成（`cf_` + 8 位 hex），创建后不可变。
 */
router.post('/defs', authenticate, (req, res) => {
  try {
    const db = getDb()
    const uid = req.user.id
    const body = req.body || {}
    const label = assertLabelAvailable(db, uid, body.label)
    const type = body.type === undefined || body.type === null || body.type === '' ? 'text' : String(body.type)
    if (!FIELD_TYPES.includes(type)) throw new FieldError(`字段类型只能是 ${FIELD_TYPES.join(' / ')}`)
    const options = type === 'select' ? normalizeOptions(body.options) : []
    const required = body.required === true || body.required === 1 || body.required === '1' || body.required === 'true' ? 1 : 0
    const note = String(body.note ?? '').trim().slice(0, MAX_NOTE_LEN)

    const activeCount = db.prepare(
      `SELECT COUNT(*) AS n FROM marker_field_defs WHERE user_id = ? AND deleted_at IS NULL`
    ).get(uid)?.n || 0
    if (activeCount >= MAX_CUSTOM_FIELDS) {
      throw new FieldError(`自定义字段最多 ${MAX_CUSTOM_FIELDS} 个（当前 ${activeCount} 个），如需新增请先删除不用的字段`)
    }

    // key 永不复用：已删除字段的 key 也不再分配给新字段（历史值还挂在那个 key 上）
    const key = newFieldKey(db, uid)
    if (!key) throw new FieldError('生成字段编号失败，请重试', 500)

    db.beginTx()
    try {
      db.prepare(
        `INSERT INTO marker_field_defs (user_id, field_key, label, field_type, options, required, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
      ).run(uid, key, label, type, type === 'select' ? JSON.stringify(options) : null, required, note)
      db.commitTx()
    } catch (e) {
      try { db.rollbackTx() } catch (e2) { /* 忽略 */ }
      throw e
    }

    const row = db.prepare(
      `SELECT field_key, label, field_type, options, required, note, deleted_at
         FROM marker_field_defs WHERE user_id = ? AND field_key = ?`
    ).get(uid, key)
    res.status(201).json({ field: defToApi(row) })
  } catch (error) {
    return sendError(res, error, '新增自定义字段失败', '[markerFields] 新增自定义字段失败:')
  }
})

/**
 * PUT /api/marker-fields/defs/:key
 * 改字段名 / 类型 / 下拉选项 / 必填 / 说明；**key 不可改**（body 里带了 key 也忽略）。
 */
router.put('/defs/:key', authenticate, (req, res) => {
  try {
    const db = getDb()
    const uid = req.user.id
    const key = String(req.params.key || '').trim()
    const row = db.prepare(
      `SELECT field_key, label, field_type, options, required, note, deleted_at
         FROM marker_field_defs WHERE user_id = ? AND field_key = ?`
    ).get(uid, key)
    if (!row || row.deleted_at) throw new FieldError('字段不存在', 404)

    const body = req.body || {}
    const label = body.label === undefined
      ? row.label
      : assertLabelAvailable(db, uid, body.label, key)

    const type = body.type === undefined ? row.field_type : String(body.type)
    if (!FIELD_TYPES.includes(type)) throw new FieldError(`字段类型只能是 ${FIELD_TYPES.join(' / ')}`)

    let options
    if (type !== 'select') {
      options = []
    } else if (body.options !== undefined) {
      options = normalizeOptions(body.options)
    } else if (row.field_type === 'select') {
      options = parseOptions(row.options)
    } else {
      throw new FieldError(`下拉字段至少需要 ${MIN_OPTIONS} 个选项`)
    }

    const required = body.required === undefined
      ? Number(row.required) === 1 ? 1 : 0
      : (body.required === true || body.required === 1 || body.required === '1' || body.required === 'true' ? 1 : 0)
    const note = body.note === undefined
      ? (row.note || '')
      : String(body.note ?? '').trim().slice(0, MAX_NOTE_LEN)

    db.beginTx()
    try {
      db.prepare(
        `UPDATE marker_field_defs
            SET label = ?, field_type = ?, options = ?, required = ?, note = ?, updated_at = datetime('now')
          WHERE user_id = ? AND field_key = ?`
      ).run(label, type, type === 'select' ? JSON.stringify(options) : null, required, note, uid, key)
      db.commitTx()
    } catch (e) {
      try { db.rollbackTx() } catch (e2) { /* 忽略 */ }
      throw e
    }

    const next = db.prepare(
      `SELECT field_key, label, field_type, options, required, note, deleted_at
         FROM marker_field_defs WHERE user_id = ? AND field_key = ?`
    ).get(uid, key)
    res.json({ field: defToApi(next) })
  } catch (error) {
    return sendError(res, error, '保存自定义字段失败', '[markerFields] 修改自定义字段失败:')
  }
})

/**
 * DELETE /api/marker-fields/defs/:key
 * 默认**软删**（置 deleted_at）：列表不再渲染、导入不再匹配，但 markers 里的历史值原样保留，可恢复。
 * `?purge=1` 才真删字段定义（历史值仍留在 markers.custom_fields 里，不遍历门店逐行改）。
 */
router.delete('/defs/:key', authenticate, (req, res) => {
  try {
    const db = getDb()
    const uid = req.user.id
    const key = String(req.params.key || '').trim()
    const purge = req.query.purge === '1' || req.query.purge === 'true'
    const row = db.prepare(
      `SELECT field_key, deleted_at FROM marker_field_defs WHERE user_id = ? AND field_key = ?`
    ).get(uid, key)
    if (!row) throw new FieldError('字段不存在', 404)

    if (purge) {
      db.beginTx()
      try {
        db.prepare('DELETE FROM marker_field_defs WHERE user_id = ? AND field_key = ?').run(uid, key)
        // 彻底删定义时顺手清掉该字段的显示偏好（历史值仍在 markers.custom_fields，不碰门店行）
        db.prepare('DELETE FROM marker_field_prefs WHERE user_id = ? AND field_key = ?').run(uid, key)
        db.commitTx()
      } catch (e) {
        try { db.rollbackTx() } catch (e2) { /* 忽略 */ }
        throw e
      }
      return res.json({ message: '字段定义已彻底删除（历史数据保留）', purged: true })
    }

    if (!row.deleted_at) {
      db.beginTx()
      try {
        db.prepare(`UPDATE marker_field_defs SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE user_id = ? AND field_key = ?`).run(uid, key)
        db.commitTx()
      } catch (e) {
        try { db.rollbackTx() } catch (e2) { /* 忽略 */ }
        throw e
      }
    }
    res.json({ message: '字段已删除（历史数据保留，可在「已删除字段」里恢复）', purged: false })
  } catch (error) {
    return sendError(res, error, '删除自定义字段失败', '[markerFields] 删除自定义字段失败:')
  }
})

/**
 * POST /api/marker-fields/defs/:key/restore
 * 恢复被软删的字段定义（回到列表与导入匹配）。字段数达上限 / 字段名已被占用时拒绝。
 */
router.post('/defs/:key/restore', authenticate, (req, res) => {
  try {
    const db = getDb()
    const uid = req.user.id
    const key = String(req.params.key || '').trim()
    const row = db.prepare(
      `SELECT field_key, label, deleted_at FROM marker_field_defs WHERE user_id = ? AND field_key = ?`
    ).get(uid, key)
    if (!row) throw new FieldError('字段不存在', 404)

    if (row.deleted_at) {
      const activeCount = db.prepare(
        `SELECT COUNT(*) AS n FROM marker_field_defs WHERE user_id = ? AND deleted_at IS NULL`
      ).get(uid)?.n || 0
      if (activeCount >= MAX_CUSTOM_FIELDS) {
        throw new FieldError(`自定义字段最多 ${MAX_CUSTOM_FIELDS} 个（当前 ${activeCount} 个），请先删除不用的字段再恢复`)
      }
      assertLabelAvailable(db, uid, row.label, key)
      db.beginTx()
      try {
        db.prepare(`UPDATE marker_field_defs SET deleted_at = NULL, updated_at = datetime('now') WHERE user_id = ? AND field_key = ?`).run(uid, key)
        db.commitTx()
      } catch (e) {
        try { db.rollbackTx() } catch (e2) { /* 忽略 */ }
        throw e
      }
    }

    const next = db.prepare(
      `SELECT field_key, label, field_type, options, required, note, deleted_at
         FROM marker_field_defs WHERE user_id = ? AND field_key = ?`
    ).get(uid, key)
    res.json({ field: defToApi(next) })
  } catch (error) {
    return sendError(res, error, '恢复自定义字段失败', '[markerFields] 恢复自定义字段失败:')
  }
})

export default router
