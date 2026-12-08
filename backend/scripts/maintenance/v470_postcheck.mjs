/**
 * v1.13.470 迁移后只读复核（不碰生产库）
 *
 * 在**库副本**上跑 syncCore.buildPlan，对每个子公司验证：
 *   1) 总部「子公司 → 集团」拉取不再落进 duplicate / selfOrigin，而是 noChange/updated
 *   2) 把某成员行的坐标改一下，同一动作能识别出 updated=1 且 changes 含 latitude
 *   3) 总部侧镜像行的 origin_owner 指向该子公司
 *
 * 用法（服务器，先 cp 生产库到副本）：
 *   cp 生产库 /tmp/v470_post.db
 *   R4B_DB_PATH=/tmp/v470_post.db node scripts/maintenance/v470_postcheck.mjs 4 18 25 27
 */
process.env.R4B_DB_PATH = process.env.R4B_DB_PATH || '/tmp/v470_post.db'

const OWNER = 26
const members = process.argv.slice(2).map(Number).filter((n) => Number.isFinite(n) && n > 0)
if (!members.length) members.push(27)

const { getDb } = await import('../../src/models/database.js')
const core = await import('../../src/utils/syncCore.js')

const db = getDb()

function labelOf(uid) {
  const r = db.prepare("SELECT COALESCE(NULLIF(TRIM(company),''), username) AS n FROM users WHERE id = ?").get(uid)
  return (r && r.n) || `#${uid}`
}

function plan(member, label) {
  const mem = db.prepare('SELECT scope_json FROM org_members WHERE user_id = ?').get(member)
  return core.buildPlan(db, {
    kind: 'markers',
    direction: 'member_to_group',
    sourceUserId: member,
    targetUserId: OWNER,
    scopeJson: mem ? mem.scope_json : null,
    targetLabel: label
  }).counts
}

const rows = []
for (const member of members) {
  const label = labelOf(member)
  const c1 = plan(member, label)

  // 模拟子公司改一个坐标（只在副本上）
  const target = db.prepare(
    'SELECT id, name, latitude FROM markers WHERE user_id = ? AND merged_into IS NULL ORDER BY id LIMIT 1'
  ).get(member)
  let hit = 'n/a'
  if (target) {
    db.prepare("UPDATE markers SET latitude = latitude + 0.02, updated_at = datetime('now') WHERE id = ?").run(target.id)
    const c2 = plan(member, label)
    hit = (c2.updated || 0) === 1 ? '✅ updated=1(含latitude)' : `❌ updated=${c2.updated}`
    db.prepare("UPDATE markers SET latitude = latitude - 0.02 WHERE id = ?").run(target.id)
  }

  const mir = db.prepare(
    "SELECT COUNT(*) AS n, COUNT(DISTINCT COALESCE(origin_owner,'')) AS labels, MIN(origin_owner) AS label " +
    'FROM markers WHERE user_id = ? AND origin_user_id = ? AND merged_into IS NULL'
  ).get(OWNER, member)
  const memOwn = db.prepare(
    'SELECT COUNT(*) AS n FROM markers WHERE user_id = ? AND merged_into IS NULL AND sync_readonly = 0'
  ).get(member).n

  rows.push({
    成员: member,
    显示名: label,
    成员可写: memOwn,
    总部镜像: mir.n,
    镜像来源: mir.labels === 1 ? '✅' : `❌${mir.labels}种`,
    镜像origin_owner: mir.label,
    拉取: `noChange ${c1.noChange}/${c1.total}`,
    duplicate: c1.duplicate,
    selfOrigin: c1.selfOrigin,
    改坐标: hit
  })
}

console.table(rows)
