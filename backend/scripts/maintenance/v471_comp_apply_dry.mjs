/**
 * 竞品下发 · 真执行验证（只在库副本上跑）
 *
 * 目的：证明「总部重传新一期后直接下发」时，applyPlan 实际落库的结果是什么
 *      （duplicate 不写、deleted 真删）。
 *
 * 用法：
 *   cp 生产库 /tmp/comp_apply.db
 *   R4B_DB_PATH=/tmp/comp_apply.db node scripts/maintenance/v471_comp_apply_dry.mjs
 */
process.env.R4B_DB_PATH = process.env.R4B_DB_PATH || '/tmp/comp_apply.db'

const OWNER = Number(process.env.OWNER || 26)
const MEM = Number(process.env.MEM || 4)

const { getDb } = await import('../../src/models/database.js')
const core = await import('../../src/utils/syncCore.js')
const db = getDb()

const cnt = (uid) => db.prepare('SELECT COUNT(*) c FROM competitors WHERE user_id = ?').get(uid).c
const mem = db.prepare('SELECT scope_json FROM org_members WHERE user_id = ?').get(MEM)

console.log(`[before] owner(${OWNER})=${cnt(OWNER)}  target(${MEM})=${cnt(MEM)}`)

const plan = core.buildPlan(db, {
  kind: 'competitors',
  direction: 'group_to_member',
  sourceUserId: OWNER,
  targetUserId: MEM,
  scopeJson: mem ? mem.scope_json : null,
  targetLabel: '泉膳(中国)投资有限公司',
})
console.log(`[plan] added=${plan.counts.added} updated=${plan.counts.updated} deleted=${plan.counts.deleted} duplicate=${plan.counts.duplicate} noChange=${plan.counts.noChange}`)

const res = core.applyPlan(db, { plan, excluded: [], batchId: 0, sourceLabel: '泉膳(中国)投资有限公司' })
console.log(`[apply] inserted=${res.inserted} updated=${res.updated} deleted=${res.deleted} skipped=${res.skipped} failed=${res.failed} status=${res.status}`)
console.log(`[after] owner(${OWNER})=${cnt(OWNER)}  target(${MEM})=${cnt(MEM)}`)

const byBrand = db.prepare(`
  SELECT brand, COUNT(*) n FROM competitors WHERE user_id = ? GROUP BY brand ORDER BY brand
`).all(MEM)
console.log(`[after] target 按品牌: ${byBrand.length ? byBrand.map(r => r.brand + '=' + r.n).join(', ') : '(空)'}`)
