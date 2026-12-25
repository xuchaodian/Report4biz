/**
 * legacy_reports 历史库存导入测试 —— v1.13.522
 *
 * 本测试钉死的不变量：
 *   A. 清单口径：1001 大写键 → 生产同构的小写键（{"1001": {...}}），键数必须 76；
 *   B. 城市归一：「苏州/杭州/广州」必须补「市」（⛔ endswith('州') 一刀切会漏），
 *      「…自治州 / 盟 / 地区」保留原样；
 *   C. SQL 只写 legacy_reports：DELETE + INSERT 幂等；不出现任何 purchases / smartsteps_cache 写操作；
 *      单引号必须翻倍转义；无坐标写成 NULL；
 *   D. 生成的 SQL 真跑（sql.js 内存库）：建表、唯一索引、2392 行导入、再跑一次行数不变、data 可反解；
 *   E. database.js 的 legacy_reports DDL 与脚本 LEGACY_DDL 列名/顺序一致（防漂移）。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import initSqlJs from 'sql.js'

import {
  LEGACY_DDL,
  LEGACY_INDEXES,
  toApiData,
  normCity,
  buildImportSql,
} from '../scripts/import-legacy-reports.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BACKEND = path.resolve(HERE, '..')
const INVENTORY = path.resolve(BACKEND, '..', '..', 'workbuddy过程文件', 'legacy_1001_inventory_20261225.json')

function mkData(p0) {
  const d = { P0_SUM: p0, PALL_SUM: p0 + 10 }
  for (let i = 0; i < 74; i++) d[`X${i}`] = i
  return d
}

function mkInv() {
  const circles = [
    {
      circleId: '202606-500-0001', cityMonth: '202606', radius: 500, storeName: "O'Neil 广场店",
      lng: 121.4737, lat: 31.2304, city: '上海', coordSource: 'index', p0Sum: 100,
      copies: 1, primaryFile: 'f1.xlsx', overlapId: null,
    },
    {
      circleId: '202512-300-0002', cityMonth: '202512', radius: 300, storeName: '苏州测试店',
      lng: null, lat: null, city: '苏州', coordSource: null, p0Sum: 200,
      copies: 2, primaryFile: 'f2.xlsx', overlapId: null,
    },
  ]
  const records = [
    { sourceFile: 'f1.xlsx', userName: 'zensho_sh_01', shopId: 'S1', data: mkData(100) },
    { sourceFile: 'f2.xlsx', userName: 'zensho_sh_02', shopId: '', data: mkData(200) },
  ]
  return { meta: { uniqueCircles: 2 }, circles, records }
}

describe('toApiData / normCity', () => {
  it('大写 76 键 → 小写，值不变', () => {
    const lower = toApiData(mkData(123))
    expect(Object.keys(lower).length).toBe(76)
    expect(lower.p0_sum).toBe(123)
    expect(lower.pall_sum).toBe(133)
    expect(lower.P0_SUM).toBeUndefined()
  })

  it('城市归一：地级市补「市」，自治州/盟/地区保留原样', () => {
    expect(normCity('上海')).toBe('上海市')
    expect(normCity('上海市')).toBe('上海市')
    expect(normCity('苏州')).toBe('苏州市')
    expect(normCity('杭州')).toBe('杭州市')
    expect(normCity('广州')).toBe('广州市')
    expect(normCity('延边朝鲜族自治州')).toBe('延边朝鲜族自治州')
    expect(normCity('锡林郭勒盟')).toBe('锡林郭勒盟')
    expect(normCity('大兴安岭地区')).toBe('大兴安岭地区')
    expect(normCity('')).toBe('')
    expect(normCity(null)).toBe('')
  })
})

describe('buildImportSql：校验与转义', () => {
  it('圆数不符 / 缺 primaryFile / 键数不是 76 / circleId 重复 ⇒ 抛错', () => {
    const inv = mkInv()
    expect(() => buildImportSql(inv, { expect: 2392 })).toThrow(/圆数不符/)
    expect(() => buildImportSql(inv, { expect: 2 })).not.toThrow()
    const bad1 = mkInv(); bad1.circles[0].primaryFile = 'nope.xlsx'
    expect(() => buildImportSql(bad1, { expect: 2 })).toThrow(/primaryFile/)
    const bad2 = mkInv(); bad2.records[0].data = { P0_SUM: 1 }
    expect(() => buildImportSql(bad2, { expect: 2 })).toThrow(/键数/)
    const bad3 = mkInv(); bad3.circles[1].circleId = bad3.circles[0].circleId
    expect(() => buildImportSql(bad3, { expect: 2 })).toThrow(/circleId/)
  })

  it('SQL 只写 legacy_reports；单引号翻倍；无坐标 NULL；city 归一 + city_raw 原文', () => {
    const { sql, stats } = buildImportSql(mkInv(), { expect: 2 })
    expect(stats.rows).toBe(2)
    expect(stats.noCoord).toBe(1)
    expect(sql).toContain('BEGIN;')
    expect(sql).toContain('COMMIT;')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS legacy_reports')
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_circle ON legacy_reports(circle_id)')
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_legacy_geo ON legacy_reports(city_month, radius, center_lat)')
    expect(sql).toContain('DELETE FROM legacy_reports;')
    expect((sql.match(/INSERT INTO legacy_reports/g) || []).length).toBe(2)
    expect(sql).toContain("'O''Neil 广场店'")         // 单引号翻倍
    expect(sql).toContain("'上海市'")
    expect(sql).toContain("'上海'")
    expect(sql).toContain("'苏州市'")
    expect(sql).toContain("'苏州'")
    // 无坐标：lng/lat/coord_source 均 NULL
    expect(sql).toMatch(/202512-300-0002', '202512', 300, '苏州测试店', '苏州市', '苏州', NULL, NULL, 200, 2, NULL,/)
    // data 为小写键的 {"1001": {...}}，与 production apiResult 同构
    expect(sql).toContain('\'{"1001":{"p0_sum":100')
    // 不触碰其它表
    expect(sql).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+(purchases|smartsteps_cache|users|admin_quota)\b/i)
  })
})

describe('sql.js 真跑：DDL + 导入 + 幂等 + 反解', () => {
  it('2 行样本：建表/索引/写入/二次导入仍 2 行/data 可解析', async () => {
    const SQL = await initSqlJs()
    const db = new SQL.Database()
    const { sql } = buildImportSql(mkInv(), { expect: 2 })
    db.run(sql)
    db.run(sql) // 幂等：DELETE + 重插
    const cnt = db.exec(`SELECT COUNT(*) FROM legacy_reports`)[0].values[0][0]
    expect(cnt).toBe(2)
    const cols = db.exec(`PRAGMA table_info(legacy_reports)`)[0].values.map((r) => r[1])
    for (const c of ['circle_id', 'city_month', 'radius', 'store_name', 'city', 'city_raw',
      'center_lng', 'center_lat', 'p0_sum', 'copies', 'coord_source', 'source_file',
      'source_user', 'shop_id', 'data']) {
      expect(cols).toContain(c)
    }
    const rows = db.exec(`SELECT circle_id, city, city_raw, center_lng, center_lat, source_user, shop_id, data
                            FROM legacy_reports ORDER BY circle_id`)[0].values
    expect(rows[0][0]).toBe('202512-300-0002')
    expect(rows[0][3]).toBeNull()
    expect(rows[0][4]).toBeNull()
    expect(rows[0][5]).toBe('zensho_sh_02')
    const data0 = JSON.parse(rows[0][7])
    expect(data0['1001'].p0_sum).toBe(200)
    expect(Object.keys(data0['1001']).length).toBe(76)
    expect(rows[1][1]).toBe('上海市')
    expect(rows[1][2]).toBe('上海')
    expect(rows[1][6]).toBe('S1')
    // 唯一索引生效：同 circle_id 直接插第二条（绕过 DELETE）必报错
    expect(() => db.run(`INSERT INTO legacy_reports (circle_id, city_month, radius, data) VALUES ('202606-500-0001','202606',500,'{}')`)).toThrow(/UNIQUE/)
    db.close()
  })
})

describe('DDL 一致性守卫（database.js ↔ 导入脚本）', () => {
  function colsOf(sqlBlock) {
    const body = sqlBlock.split('(').slice(1).join('(').split(')')[0]
    return body.split('\n').map((l) => l.trim()).filter(Boolean)
      .map((l) => l.split(/\s+/)[0])
      .filter((c) => c && c !== 'FOREIGN' && c !== 'PRIMARY' && c !== 'UNIQUE' && c !== 'CHECK' && c !== 'CONSTRAINT')
  }

  it('两处 legacy_reports 列名与顺序完全一致', () => {
    const dbSrc = fs.readFileSync(path.join(BACKEND, 'src/models/database.js'), 'utf8')
    expect(dbSrc).toContain('CREATE TABLE IF NOT EXISTS legacy_reports')
    expect(dbSrc).toContain('idx_legacy_circle ON legacy_reports(circle_id)')
    expect(dbSrc).toContain('idx_legacy_geo ON legacy_reports(city_month, radius, center_lat)')
    const m = dbSrc.match(/CREATE TABLE IF NOT EXISTS legacy_reports \(([\s\S]*?)\n {2}\)`/)
    expect(m).toBeTruthy()
    expect(colsOf(m[0])).toEqual(colsOf(LEGACY_DDL))
    expect(LEGACY_INDEXES.length).toBe(2)
    // 约束注释：不加 user_id
    expect(dbSrc).toContain('不加 user_id')
  })

  it('脚本不修改其它表 / 不加载整库', () => {
    const src = fs.readFileSync(path.join(BACKEND, 'scripts/import-legacy-reports.mjs'), 'utf8')
    expect(src).toMatch(/DELETE FROM legacy_reports/)
    expect(src).not.toMatch(/INSERT INTO (purchases|smartsteps_cache)/)
    expect(src).toContain('pm2 stop webgis-backend')
  })
})

const hasInventory = fs.existsSync(INVENTORY)
describe.skipIf(!hasInventory)('真实清单（若存在）', () => {
  it('2392 行、73 无坐标、2392 条 INSERT、data 字节量 > 3MB', () => {
    const inv = JSON.parse(fs.readFileSync(INVENTORY, 'utf8'))
    const { sql, stats } = buildImportSql(inv, { expect: 2392 })
    expect(stats.rows).toBe(2392)
    expect(stats.noCoord).toBe(73)
    expect(stats.dataBytes).toBeGreaterThan(3e6)
    expect((sql.match(/INSERT INTO legacy_reports/g) || []).length).toBe(2392)
    expect((sql.match(/DELETE FROM legacy_reports;/g) || []).length).toBe(1)
  })
})
