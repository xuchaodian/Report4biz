/**
 * v1.13.471 部署验证：在库副本上模拟「总部导入某品牌新一期 → 下发子公司」
 *
 * 目的只有一个：证明**服务器上这份代码**（而不是本地那份）在「源行 id 全变」时
 * 不再判 duplicate + 删空子公司。生产库只读，全部写入落在 /tmp 副本。
 *
 * 用法：
 *   cp database/webgis.db /tmp/v471_repoint.db
 *   R4B_DB_PATH=/tmp/v471_repoint.db node scripts/maintenance/v471_repoint_verify.mjs
 *   MEM=4 BRAND=寿司郎 ...
 */
process.env.R4B_DB_PATH = process.env.R4B_DB_PATH || '/tmp/v471_repoint.db'

const OWNER = Number(process.env.OWNER || 26)
const MEM = Number(process.env.MEM || 4)
const BRAND = process.env.BRAND || '寿司郎'

const { getDb } = await import('../../src/models/database.js')
const core = await import('../../src/utils/syncCore.js')
const db = getDb()

const mem = db.prepare('SELECT scope_json FROM org_members WHERE user_id = ?').get(MEM)
const scopeJson = mem ? mem.scope_json : null

const plan = () => core.buildPlan(db, {
  kind: 'competitors',
  direction: 'group_to_member',
  sourceUserId: OWNER,
  targetUserId: MEM,
  scopeJson,
  targetLabel: '泉膳(中国)投资有限公司'
})

function show(tag, p) {
  const c = p.counts
  console.log(`[${tag}] total=${c.total} added=${c.added} updated=${c.updated} pointerOnly=${p.items.updated.filter(u => u.pointerOnly).length} deleted=${c.deleted} noChange=${c.noChange} skipped=${c.skipped} duplicate=${c.duplicate} outOfScope=${c.outOfScope}`)
  for (const d of (p.items.duplicate || []).slice(0, 2)) console.log(`   ↳ dup 源行${d.rowId} ${d.name || ''} by=${d.by}`)
  for (const d of (p.items.deleted || []).slice(0, 2)) console.log(`   ↳ del 镜像行${d.mirrorRowId} ${d.name || ''} reason=${d.reason}`)
}

const targetBefore = db.prepare('SELECT COUNT(*) c FROM competitors WHERE user_id = ?').get(MEM).c
show(`现状 ${BRAND}`, plan())

// ---- 模拟「导入覆盖该品牌」：DELETE 同品牌非只读快照行 + 原样重插 ⇒ 源行 id 全变 ----
const rows = db.prepare('SELECT * FROM competitors WHERE user_id = ? AND brand = ? ORDER BY id').all(OWNER, BRAND) || []
if (!rows.length) { console.log(`!! 源侧没有品牌「${BRAND}」的行，换一个品牌再试`); process.exit(1) }
const oldIds = rows.map(r => Number(r.id))

// 删除 + 重插必须在同一事务里：中途被杀会留下「源行删了一半」的副本（已踩过一次）
db.beginTx()
db.prepare(`DELETE FROM competitors
             WHERE user_id = ? AND brand = ?
               AND snapshot_id IS NOT NULL
               AND (sync_readonly IS NULL OR sync_readonly != 1)`).run(OWNER, BRAND)

const ins = db.prepare(`
  INSERT INTO competitors (store_code, brand, name, store_type, store_category, city, district,
    address, description, latitude, longitude, status, icon_color, user_id, industry,
    trading_area, price, rating, reviews, taste_score, environment_score, service_score,
    period, snapshot_id, created_at, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))
`)
const newIds = []
for (const r of rows) {
  newIds.push(Number(ins.run(
    r.store_code, r.brand, r.name, r.store_type, r.store_category, r.city, r.district,
    r.address, r.description, r.latitude, r.longitude, r.status, r.icon_color, OWNER,
    r.industry, r.trading_area, r.price, r.rating, r.reviews, r.taste_score,
    r.environment_score, r.service_score, '2026-12', r.snapshot_id
  ).lastInsertRowid))
}
db.commitTx()
const reused = newIds.filter(i => oldIds.includes(i)).length
console.log(`\n[重传模拟] ${BRAND}：旧行 ${oldIds.length} → 新行 ${newIds.length}，id 复用 ${reused}（0 = 全变，符合快照导入）\n`)

const p2 = plan()
show(`重传后 ${BRAND}`, p2)

const res = core.applyPlan(db, { plan: p2, excluded: [], batchId: null, sourceLabel: '471 模拟' })
console.log(`[apply] inserted=${res.inserted} updated=${res.updated} deleted=${res.deleted} failed=${res.failed}`)

const targetAfter = db.prepare('SELECT COUNT(*) c FROM competitors WHERE user_id = ?').get(MEM).c
const mirrorNow = db.prepare(`SELECT COUNT(*) c FROM competitors
                               WHERE user_id = ? AND origin_user_id = ?
                                 AND origin_row_id IN (SELECT id FROM competitors WHERE user_id = ?)`)
  .get(MEM, OWNER, OWNER).c
const staleNow = db.prepare(`SELECT COUNT(*) c FROM competitors
                              WHERE user_id = ? AND origin_user_id = ?
                                AND origin_row_id NOT IN (SELECT id FROM competitors WHERE user_id = ?)`)
  .get(MEM, OWNER, OWNER).c
console.log(`[结果] 目标行数 ${targetBefore} → ${targetAfter}（不变才对）｜指针有效 ${mirrorNow} 行｜指针失效 ${staleNow} 行`)

const p3 = plan()
console.log(`[再下发一次] updated=${p3.counts.updated} deleted=${p3.counts.deleted} duplicate=${p3.counts.duplicate} noChange=${p3.counts.noChange}`)
