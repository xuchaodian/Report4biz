/**
 * 「我的门店」列表字段偏好（v1.13.455）
 *
 * ── 这个模块只做一件事 ────────────────────────────────────────────────────
 * 存"**这个账号**希望列表怎么显示这些字段"：显示名（label）、是否显示（visible）、顺序（sort_order）。
 *
 * ⛔ 它**不做**什么（这几条是边界，别越界）：
 *   · 不增删 markers 的列 —— 表结构 43 列一个不动；
 *   · 不改导入行为 —— `routes/markers.js` 仍按 `row.xxx` 取固定列；
 *   · 不影响任何算法 —— 体检 / 销售预测 / 开点余地 / AI 全按真实列名读，
 *     界面上把 store_status 改叫「营业情况」不会让算法认不出它。
 *
 * 🔴 为什么 field_key 必须是**真实列名**：
 *   改名只换 label，key 永远稳定 ⇒ 不会出现「改个显示名就整列空白」。
 *   前端还有几个**虚字段**（如 `population` = 联通人口年月，数据不在 markers 表里），
 *   它们也用固定 key，后端一律按不透明字符串存（⛔ 不做白名单校验：
 *   43 列会继续演进，硬编码白名单迟早漂移，反而制造"新字段存不进去"的怪问题）。
 *
 * 为什么按账号隔离：字段显示习惯是个人偏好（同公司两个人可能一个只看面积一个只看座位），
 *   与集团/子公司的数据可见域无关，故只按 `user_id` 落，不做组织级共享。
 */
import express from 'express'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'

const router = express.Router()

/** 单个账号最多存多少条（= 列数上限的宽松值，防止恶意刷库） */
const MAX_FIELDS = 60
/** 显示名长度上限（与表头可读性匹配） */
const MAX_LABEL_LEN = 20
/** field_key 长度上限（真实列名最长 16 字符，留余量） */
const MAX_KEY_LEN = 32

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
 * 🔴 必须包事务：sql.js 在非事务态下每次 run() 都会 `db.export()` + 整库写盘（~54MB），
 *    60 条逐条 run 就是 60 次全库落盘（本项目曾因此触发内核 kcompactd 卡死）。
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
    console.error('[markerFields] 保存字段偏好失败:', error)
    res.status(500).json({ message: '保存字段设置失败' })
  }
})

export default router
