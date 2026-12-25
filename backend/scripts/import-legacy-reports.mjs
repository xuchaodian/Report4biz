#!/usr/bin/env node
/**
 * 旧系统报表 1001 历史库存导入 SQL 生成器（v1.13.522）
 *
 * 输入：legacy_1001_inventory_20261225.json（由旧系统 2842 份 xlsx 的「商圈数据」1001 块解析而来）
 * 输出：可直接喂给 sqlite3 的 SQL 事务（CREATE TABLE IF NOT EXISTS + DELETE + 2392 条 INSERT）
 *
 * 为什么只产出 SQL、不直接改库（同 scripts/backfill-shapefile-bbox.mjs）：
 *   本项目库是 sql.js（整份库常驻 backend 进程内存、定时整库回写）。独立脚本/CLI 直接写
 *   webgis.db 会被后端内存副本覆盖回去 ⇒ 流程必须是：
 *
 *     node scripts/import-legacy-reports.mjs --json <清单.json> --out /tmp/legacy_reports.sql
 *     pm2 stop webgis-backend
 *     cp database/webgis.db /root/Report4biz_backups/db_legacy_<ts>/webgis.db   # 停服后快照
 *     sqlite3 database/webgis.db < /tmp/legacy_reports.sql
 *     pm2 start webgis-backend
 *
 * 幂等：事务内 DELETE FROM legacy_reports 后全量 INSERT；重跑结果一致。
 * 约束：只写 legacy_reports 一张表，⛔ 不碰 purchases / smartsteps_cache / 配额。
 *
 * 用法：
 *   node scripts/import-legacy-reports.mjs --json <清单.json> [--out <sql 文件>] [--expect 2392]
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BACKEND = path.resolve(HERE, '..')

// ⚠️ 与 src/models/database.js 的 legacy_reports DDL 必须列名/顺序一致（测试 legacyReportsImport.test.js 守卫）
export const LEGACY_DDL = `CREATE TABLE IF NOT EXISTS legacy_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  circle_id TEXT NOT NULL,
  city_month TEXT NOT NULL,
  radius INTEGER NOT NULL,
  store_name TEXT,
  city TEXT,
  city_raw TEXT,
  center_lng REAL,
  center_lat REAL,
  p0_sum INTEGER,
  copies INTEGER DEFAULT 1,
  coord_source TEXT,
  source_file TEXT,
  source_user TEXT,
  shop_id TEXT,
  data TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
)`

export const LEGACY_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_circle ON legacy_reports(circle_id)`,
  `CREATE INDEX IF NOT EXISTS idx_legacy_geo ON legacy_reports(city_month, radius, center_lat)`,
]

/** 1001 data 的键：清单里是大写（原始表头 P0_SUM…），生产 apiResult["1001"] 是小写 → 统一小写 */
export function toApiData(upperData) {
  const out = {}
  for (const [k, v] of Object.entries(upperData || {})) out[String(k).toLowerCase()] = v
  return out
}

/**
 * 城市名归一：已有「市 / 自治州 / 盟 / 地区」后缀保留；其余补「市」。
 * ⛔ 不能简单按 endswith('州') 保留 —— 「苏州 / 杭州 / 广州」要补市，只有「…自治州」保留（吸收过坑）。
 */
export function normCity(raw) {
  const c = String(raw || '').trim()
  if (!c) return ''
  if (c.endsWith('市')) return c
  if (c.endsWith('自治州') || c.endsWith('盟') || c.endsWith('地区')) return c
  return c + '市'
}

function q(v) {
  if (v === null || v === undefined) return 'NULL'
  return `'${String(v).replace(/'/g, "''")}'`
}

function n(v) {
  if (v === null || v === undefined || v === '') return 'NULL'
  const x = Number(v)
  return Number.isFinite(x) ? String(x) : 'NULL'
}

/**
 * 把清单 JSON 变成导入 SQL。
 * 校验失败直接 throw（⛔ 不静默丢行）。
 */
export function buildImportSql(inv, opts = {}) {
  if (!inv || !Array.isArray(inv.circles) || !Array.isArray(inv.records)) {
    throw new Error('清单缺少 circles / records')
  }
  const expect = opts.expect === undefined ? 2392 : Number(opts.expect)
  if (expect > 0 && inv.circles.length !== expect) {
    throw new Error(`圆数不符：清单 ${inv.circles.length}，期望 ${expect}`)
  }
  const circles = inv.circles
  const byFile = new Map()
  for (const r of inv.records) byFile.set(r.sourceFile, r)

  // circleId 唯一
  const seen = new Set()
  for (const c of circles) {
    if (!c.circleId || seen.has(c.circleId)) throw new Error(`circleId 重复或缺失：${c.circleId}`)
    seen.add(c.circleId)
  }

  const rows = []
  let noCoord = 0
  let dataBytes = 0
  for (const c of circles) {
    const rec = byFile.get(c.primaryFile)
    if (!rec || !rec.data) throw new Error(`找不到 primaryFile 对应记录：${c.primaryFile}`)
    const lower = toApiData(rec.data)
    const kn = Object.keys(lower).length
    if (kn !== 76) throw new Error(`1001 键数 ${kn} ≠ 76：${c.sourceFile}`)
    if (!('p0_sum' in lower)) throw new Error(`缺 p0_sum：${c.sourceFile}`)
    if (c.lng == null || c.lat == null) noCoord++
    const dataJson = JSON.stringify({ '1001': lower })
    dataBytes += Buffer.byteLength(dataJson)
    const cityRaw = c.city || ''
    rows.push(
      'INSERT INTO legacy_reports (circle_id, city_month, radius, store_name, city, city_raw, ' +
        'center_lng, center_lat, p0_sum, copies, coord_source, source_file, source_user, shop_id, data) VALUES (' +
        [
          q(c.circleId),
          q(c.cityMonth),
          n(c.radius),
          q(c.storeName),
          q(normCity(cityRaw) || null),
          q(cityRaw || null),
          n(c.lng),
          n(c.lat),
          n(c.p0Sum),
          n(c.copies == null ? 1 : c.copies),
          q(c.coordSource || null),
          q(c.primaryFile),
          q(rec.userName || null),
          q(rec.shopId || null),
          q(dataJson),
        ].join(', ') +
        ');'
    )
  }

  const sql = [
    `-- legacy_reports import ${new Date().toISOString()}`,
    `-- rows=${rows.length} noCoord=${noCoord} dataBytes=${dataBytes}`,
    'BEGIN;',
    LEGACY_DDL + ';',
    ...LEGACY_INDEXES.map((s) => s + ';'),
    'DELETE FROM legacy_reports;',
    ...rows,
    'COMMIT;',
    '',
  ].join('\n')

  return {
    sql,
    stats: {
      rows: rows.length,
      noCoord,
      dataBytes,
      sqlBytes: Buffer.byteLength(sql),
      months: countBy(circles, (c) => c.cityMonth),
      radii: countBy(circles, (c) => String(c.radius)),
    },
  }
}

function countBy(arr, fn) {
  const m = {}
  for (const x of arr) {
    const k = fn(x)
    m[k] = (m[k] || 0) + 1
  }
  return Object.fromEntries(Object.entries(m).sort((a, b) => a[0].localeCompare(b[0])))
}

function main() {
  const argv = process.argv.slice(2)
  const arg = (name, fallback) => {
    const i = argv.indexOf('--' + name)
    return i > -1 && argv[i + 1] ? argv[i + 1] : fallback
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`用法: node scripts/import-legacy-reports.mjs --json <清单.json> [--out <sql>] [--expect 2392]`)
    process.exit(0)
  }
  const jsonPath = arg('json', path.join(BACKEND, 'data', 'legacy_1001_inventory_20261225.json'))
  const outPath = arg('out', '')
  const expect = arg('expect', '2392')
  if (!fs.existsSync(jsonPath)) {
    console.error(`清单不存在：${jsonPath}（用 --json 指定）`)
    process.exit(1)
  }
  const inv = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
  const { sql, stats } = buildImportSql(inv, { expect })
  if (outPath) {
    fs.writeFileSync(outPath, sql)
    console.error(`已写出 ${outPath}（${stats.sqlBytes} bytes）`)
  } else {
    process.stdout.write(sql)
  }
  console.error(JSON.stringify(stats))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
