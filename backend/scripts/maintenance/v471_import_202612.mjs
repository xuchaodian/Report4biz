/**
 * v1.13.471 竞品快照 2026-12 导入（走真实 HTTP 路由，不绕过任何校验）
 *
 * 为什么写脚本而不是让运营点 9 次上传：
 *   ① 品牌名有一处必须改写：CSV 写「争鲜寿司」，库里品牌是「争鲜」——
 *      手填错一次就会造出第二个品牌，滨寿司→争鲜 的映射直接断掉；
 *   ② 9 个文件 8117 行，preview 的 total/openCount/blockImport 需要逐一核对留档。
 *
 * 两阶段：
 *   MODE=preview（默认）→ 只调 /preview，不写库
 *   MODE=import         → preview 通过后再调 /import
 *
 * 用法：
 *   DIR=/tmp/competitor202612 USER_ID=26 PERIOD=2026-12 MODE=preview \
 *     node scripts/maintenance/v471_import_202612.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const DIR = process.env.DIR || '/tmp/competitor202612'
const PERIOD = process.env.PERIOD || '2026-12'
const MODE = process.env.MODE || 'preview'
const USER_ID = Number(process.env.USER_ID || 26)
const BASE = process.env.BASE || 'http://127.0.0.1:3000'
const ONLY = process.env.ONLY ? process.env.ONLY.split(',').map(s => s.trim()) : null

// 🔴 CSV 文件名 → 库内品牌名。只此一处差异，必须硬编码，别让调用方自己猜。
const BRAND_ALIAS = { 争鲜寿司: '争鲜' }

const { getDb } = await import('../../src/models/database.js')
const { signToken } = await import('../../src/utils/tokenAuth.js')

const db = getDb()
const user = db.prepare('SELECT * FROM users WHERE id = ?').get(USER_ID)
if (!user) { console.error(`!! 用户 ${USER_ID} 不存在`); process.exit(1) }
const token = signToken(user)

async function post(endpoint, brand, buf, filename) {
  const fd = new FormData()
  fd.append('brand', brand)
  fd.append('period', PERIOD)
  fd.append('file', new Blob([buf], { type: 'text/csv' }), filename)
  const t0 = Date.now()
  const res = await fetch(`${BASE}/api/competitors/snapshots/${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: fd
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch (e) { json = { raw: text.slice(0, 300) } }
  return { status: res.status, json, ms: Date.now() - t0 }
}

const files = fs.readdirSync(DIR).filter(f => /\.csv$/i.test(f)).sort()
if (!files.length) { console.error(`!! ${DIR} 下没有 CSV`); process.exit(1) }

console.log(`[471] MODE=${MODE} 用户=${USER_ID}(${user.username}) 期次=${PERIOD} 文件=${files.length}\n`)

const summary = []
let blocked = 0

for (const f of files) {
  const csvBrand = f.replace(/^\d{6}/, '').replace(/\.csv$/i, '')
  if (ONLY && !ONLY.includes(csvBrand)) continue
  const brand = BRAND_ALIAS[csvBrand] || csvBrand
  const buf = fs.readFileSync(path.join(DIR, f))

  const pv = await post('preview', brand, buf, f)
  if (pv.status !== 200) {
    console.log(`✗ ${f} [${brand}] preview HTTP ${pv.status}: ${JSON.stringify(pv.json).slice(0, 200)}`)
    blocked++
    summary.push({ f, brand, ok: false, status: pv.status })
    continue
  }
  const j = pv.json
  const flag = j.blockImport ? 'BLOCK' : (j.samePeriodExists ? 'SAME_PERIOD' : 'OK')
  console.log(`· ${f.padEnd(20)} 品牌=${brand.padEnd(6)} total=${String(j.total).padStart(5)} open=${String(j.openCount).padStart(5)} `
    + `dupKey=${j.dupKeyCount} 无坐标=${j.missingCoordCount} 无key=${j.noKeyCount} key列=${j.hasKeyColumn} `
    + `同记=${j.sameHashExists} 同期=${j.samePeriodExists} 覆盖=${j.willReplace} 现有列表=${j.currentListCount} [${flag}] ${pv.ms}ms`)

  if (j.blockImport) { blocked++; summary.push({ f, brand, ok: false, block: true }); continue }

  let imp = null
  if (MODE === 'import') {
    imp = await post('import', brand, buf, f)
    if (imp.status !== 200) {
      console.log(`  ✗ import HTTP ${imp.status}: ${JSON.stringify(imp.json).slice(0, 200)}`)
      blocked++
      summary.push({ f, brand, ok: false, status: imp.status })
      continue
    }
    const r = imp.json
    console.log(`  ✓ 落库 snapshot=${r.snapshotId} total=${r.total} mirrored=${r.mirroredCount} `
      + `覆盖=${r.overwritten} 删旧=${r.deletedSnapshotRows} 列表替换=${r.listReplaced} 收编=${r.adopted} ${imp.ms}ms`)
  }
  summary.push({ f, brand, ok: true, total: j.total, blocked: j.blockImport, imported: !!imp })
}

const okN = summary.filter(s => s.ok).length
console.log(`\n[471] 完成：${okN}/${summary.length} 通过，${blocked} 失败/阻断；MODE=${MODE}`)
if (blocked) process.exitCode = 2
