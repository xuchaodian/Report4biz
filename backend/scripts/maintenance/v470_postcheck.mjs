/**
 * v1.13.470 试点：迁移后只读复核（不碰生产库）
 *
 * 在**库副本**上跑 syncCore.buildPlan，验证：
 *   1) 总部「子公司 → 集团」拉取不再落进 duplicate / selfOrigin，而是 updated/noChange
 *   2) 成员改一个坐标后，同一动作能识别出 updated=1 且 changes 含 latitude
 *   3) 总部侧 118 行只读镜像的 origin_owner 指向子公司
 *
 * 用法（服务器）：
 *   cp 生产库 /tmp/v470_post.db
 *   R4B_DB_PATH=/tmp/v470_post.db node scripts/maintenance/v470_postcheck.mjs
 */
process.env.R4B_DB_PATH = process.env.R4B_DB_PATH || '/tmp/v470_post.db'

const OWNER = 26
const MEMBER = 27

const { getDb } = await import('../../src/models/database.js')
const core = await import('../../src/utils/syncCore.js')

const db = getDb()
const mem = db.prepare('SELECT scope_json FROM org_members WHERE user_id = ?').get(MEMBER)
const scopeJson = mem ? mem.scope_json : null
const label = db.prepare("SELECT COALESCE(NULLIF(TRIM(company),''), username) AS n FROM users WHERE id = ?").get(MEMBER)

console.log('成员 scope:', String(scopeJson).slice(0, 80))
console.log('成员显示名:', label && label.n)

function plan(tag) {
  const p = core.buildPlan(db, {
    kind: 'markers',
    direction: 'member_to_group',
    sourceUserId: MEMBER,
    targetUserId: OWNER,
    scopeJson,
    targetLabel: (label && label.n) || ''
  })
  console.log(`[${tag}] counts =`, JSON.stringify(p.counts))
  const first = (p.items.updated || [])[0] || (p.items.duplicate || [])[0] || (p.items.skipped || [])[0]
  if (first) console.log(`[${tag}] 首条 =`, JSON.stringify({ rowId: first.rowId, name: first.name, changes: first.changes }))
  return p
}

// 1) 迁移后原样拉取
const p1 = plan('迁移后·原样')

// 2) 在副本上改一个成员坐标（模拟子公司维护），再拉
const target = db.prepare(
  'SELECT id, name, latitude, longitude FROM markers WHERE user_id = ? AND merged_into IS NULL ORDER BY id LIMIT 1'
).get(MEMBER)
if (target) {
  db.prepare("UPDATE markers SET latitude = latitude + 0.02, updated_at = datetime('now') WHERE id = ?").run(target.id)
  console.log(`\n[模拟子公司改坐标] 成员行 ${target.id} ${target.name}: ${target.latitude} -> ${Number(target.latitude) + 0.02}`)
  const p2 = plan('子公司改坐标后')
  const hit = (p2.items.updated || []).find((x) => x.rowId === target.id)
  console.log('[子公司改坐标后] 该行命中 updated:', !!hit, hit ? JSON.stringify(hit.changes) : '')
}

// 3) 总部镜像行口径
const mir = db.prepare(
  "SELECT COUNT(*) AS n, COUNT(DISTINCT origin_owner) AS labels, MIN(origin_owner) AS label FROM markers WHERE user_id = ? AND origin_user_id = ? AND merged_into IS NULL"
).get(OWNER, MEMBER)
console.log('\n总部镜像行:', JSON.stringify(mir))

const own = db.prepare(
  'SELECT COUNT(*) AS n FROM markers WHERE user_id = ? AND merged_into IS NULL AND sync_readonly = 0 AND origin_user_id IS NULL'
).get(OWNER)
console.log('总部仍自有:', JSON.stringify(own))

const memOwn = db.prepare(
  'SELECT COUNT(*) AS n FROM markers WHERE user_id = ? AND merged_into IS NULL AND sync_readonly = 0'
).get(MEMBER)
console.log('成员自有可写:', JSON.stringify(memOwn))
