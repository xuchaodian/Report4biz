/**
 * 购物中心列表 v1.13.485 —— 城市 / 区县「恰好等于库内名称 ⇒ 精确匹配」，数值筛选「边打边筛」
 *
 * 这两件事都是 484 上线后的实测反馈：
 *   1) 484 把 city/district 一律改成 LIKE %v% 之后，中文地名互为子串的情况会串味：
 *      输「兴安」=> 兴安盟 + 大兴安岭地区；输「城区」=> 城区(阳泉) + 宿城区(宿迁)。
 *      打全名的用户只是想看那一个，却被别的城市稀释。⇒ 输入值**正好等于**库内某个真实取值时走 `=`。
 *      🔴 但绝不能改回一律 `=`：359 城 / 2,000+ 区县 没法下拉查找，用户只会打「上海」「闵行」，
 *         一律等值 ⇒ 恒 0 条（这正是 484 把 `=` 改 LIKE 的原因）。两者必须按输入值自身判断。
 *   2) 五个数值筛选只有 @change，而 el-input-number 的 change 只在失焦 / 回车 / 箭头时触发 ⇒
 *      打完「200」表格不动，用户以为筛选坏了。⇒ @input + 400ms debounce。
 *
 * 记法：G 组 = 后端精确/包含判据，H 组 = 前端 debounce 与提示的源码守卫。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const readSrc = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

const tmpDb = path.join(os.tmpdir(), `r4b-sc-485-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, server, base, adminToken

const HDR = 'store_code,name,store_category,city,district,trade_area,address,stars,comments,comments_202606,comments_202512,comments_202506,open_time,area_wan,floor,rank_info,latitude,longitude'

// 种子刻意只服务这两条语义，不要为别的断言加行（改了行数 G1/G2/G3 的计数就全错）：
//   「兴安盟」是「大兴安岭地区」的子串（city 侧）
//   「城区」是「宿城区」的子串（district 侧）
const SEED = [
  ['sc_xam1', '乌兰浩特万达', '购物中心', '兴安盟', '乌兰浩特市', '乌兰浩特', '兴安北大路1号', '4.3', '800', '760', '700', '650', '2015-09-01', '10', '1层至4层', '', '46.08', '122.07'],
  ['sc_xam2', '乌兰浩特百货', '百货商场', '兴安盟', '乌兰浩特市', '乌兰浩特', '兴安南大路2号', '4.1', '300', '280', '250', '240', '2012-05-01', '6', '1层至3层', '', '46.07', '122.06'],
  ['sc_dxal', '加格达奇购物中心', '购物中心', '大兴安岭地区', '加格达奇区', '加格达奇', '人民路3号', '4.2', '200', '190', '180', '170', '2014-07-01', '8', '1层至3层', '', '50.42', '124.12'],
  ['sc_yq', '阳泉华联', '百货商场', '阳泉市', '城区', '兴隆街', '兴隆街4号', '4.0', '500', '480', '450', '440', '2011-03-01', '9', '1层至5层', '', '37.86', '113.58'],
  ['sc_sq', '宿迁万达', '购物中心', '宿迁市', '宿城区', '幸福路', '幸福路5号', '4.6', '900', '880', '820', '800', '2018-12-01', '15', '1层至4层', '必逛榜', '33.96', '118.28'],
  ['sc_pd', '陆家嘴中心', '购物中心', '上海市', '浦东新区', '陆家嘴', '世纪大道6号', '4.7', '1200', '1000', '900', '860', '2017-01-01', '25', '-2层至6层', '', '31.23', '121.47'],
]

function csvBody(rows) {
  return [HDR, ...rows.map(r => r.join(','))].join('\n')
}

async function upload(content) {
  const fd = new FormData()
  fd.append('file', new Blob([content], { type: 'text/csv' }), 'test.csv')
  const res = await fetch(`${base}/api/shopping-centers/import-replace`, {
    method: 'POST', headers: { Authorization: `Bearer ${adminToken}` }, body: fd,
  })
  return { status: res.status, body: await res.json().catch(() => null) }
}

async function get(p) {
  const res = await fetch(base + p, { headers: { Authorization: `Bearer ${adminToken}` } })
  return { status: res.status, body: await res.json().catch(() => null) }
}

const names = (r) => r.body.data.map(x => x.name).sort()

beforeAll(async () => {
  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const { signToken } = await import('../src/utils/tokenAuth.js')
  const uid = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('sc485_admin', 'sc485@test.local', 'x', 'admin')`).run().lastInsertRowid
  adminToken = signToken({ id: uid, username: 'sc485_admin', role: 'admin', token_version: 0 })

  const express = (await import('express')).default
  const router = (await import('../src/routes/shopping-centers.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/shopping-centers', router)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`

  const up = await upload(csvBody(SEED))
  if (!up.body || up.body.count !== 6) throw new Error('种子数据导入失败：' + JSON.stringify(up.body))
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('G. 城市 / 区县：恰好等于库内名称 ⇒ 精确，否则包含', () => {
  it('G1 city=兴安盟（库内真有这个值）⇒ 精确，⛔ 不能把大兴安岭地区一起带出来', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('兴安盟'))
    expect(r.status).toBe(200)
    expect(r.body.total).toBe(2)
    expect(names(r)).toEqual(['乌兰浩特万达', '乌兰浩特百货'].sort())
    expect(r.body.matchMode.city).toBe('exact')
  })

  it('G2 city=兴安（不完整）⇒ 仍走包含匹配，兴安盟 + 大兴安岭地区都要出（⛔ 把 LIKE 干掉就只剩 0 条）', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('兴安'))
    expect(r.body.total).toBe(3)
    expect(names(r)).toEqual(['乌兰浩特万达', '乌兰浩特百货', '加格达奇购物中心'].sort())
    expect(r.body.matchMode.city).toBe('fuzzy')
  })

  it('G3 district=城区（阳泉市城区）⇒ 精确，⛔ 不能把宿迁市宿城区也带出来', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&district=' + encodeURIComponent('城区'))
    expect(r.body.total).toBe(1)
    expect(names(r)).toEqual(['阳泉华联'])
    expect(r.body.matchMode.district).toBe('exact')
  })

  it('G4 district=宿城（简写）⇒ 包含匹配命中「宿城区」', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&district=' + encodeURIComponent('宿城'))
    expect(r.body.total).toBe(1)
    expect(names(r)).toEqual(['宿迁万达'])
    expect(r.body.matchMode.district).toBe('fuzzy')
  })

  it('G5 城市/区县组合：两个都精确时结果一致（不会互相打架）', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('兴安盟') + '&district=' + encodeURIComponent('乌兰浩特市'))
    expect(r.body.total).toBe(2)
    expect(r.body.matchMode).toEqual({ city: 'exact', district: 'exact' })
  })

  it('G6 filterOptions.district 复用同一份判据：city=兴安盟 ⇒ 只列兴安盟的区县', async () => {
    const exact = await get('/api/shopping-centers?page=1&pageSize=1&city=' + encodeURIComponent('兴安盟'))
    expect(exact.body.filterOptions.district).toEqual(['乌兰浩特市'])
    // 包含匹配时反而更宽（大兴安岭的加格达奇区会进来），说明两处确实分开判断、没有各写一遍 LIKE
    const fuzzy = await get('/api/shopping-centers?page=1&pageSize=1&city=' + encodeURIComponent('兴安'))
    expect(fuzzy.body.filterOptions.district.sort()).toEqual(['乌兰浩特市', '加格达奇区'].sort())
  })

  it('G7 filterOptions.tradeArea 也复用同一份判据（商圈只在该区县内）', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=1&city=' + encodeURIComponent('兴安盟') + '&district=' + encodeURIComponent('乌兰浩特市'))
    expect(r.body.filterOptions.tradeArea).toEqual(['乌兰浩特'])
  })

  it('G8 不传城市/区县 ⇒ 不筛，matchMode 两个空串（不要回成 exact 让前端误提示）', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20')
    expect(r.body.total).toBe(6)
    expect(r.body.matchMode).toEqual({ city: '', district: '' })
  })
})

describe('H. 前端守卫：数值筛选边打边筛 + 包含匹配提示', () => {
  const VIEW = readSrc('frontend/src/views/ShoppingCenterView.vue')
  const template = VIEW.slice(0, VIEW.indexOf('<script setup>'))
  const script = VIEW.slice(VIEW.indexOf('<script setup>'), VIEW.indexOf('</script>'))

  it('H1 五个数值筛选都改成 @input 即时触发 + @change 兜底（⛔ 只留 @change＝失焦才生效）', () => {
    expect((template.match(/@input="handleNumericInput"/g) || []).length).toBe(5)
    expect((template.match(/@change="flushNumericSearch"/g) || []).length).toBe(5)
    // el-input-number 上不允许再出现裸的 @change="handleSearch"（那就是退回失焦才筛）
    expect(template).not.toMatch(/<el-input-number[\s\S]{0,400}?@change="handleSearch"/)
  })

  it('H2 debounce 有真实延迟且够长（⛔ 0ms / 直接调用 ⇒ 每敲一个字符发一次请求）', () => {
    const m = script.match(/const NUMERIC_DEBOUNCE_MS = (\d+)/)
    expect(m).toBeTruthy()
    expect(Number(m[1])).toBeGreaterThanOrEqual(300)
    expect(script).toMatch(/numericTimer = setTimeout\(/)
  })

  it('H3 debounce 落到下一拍再读 ref（EP 的 input 早于 update:modelValue ⇒ 同步读会拿到上一个字符）', () => {
    // setTimeout 回调里才调 flushNumericSearch，handler 体内不得直接调 handleSearch
    expect(script).toMatch(/setTimeout\(\(\) => \{ numericTimer = null; flushNumericSearch\(\) \}, NUMERIC_DEBOUNCE_MS\)/)
    const i = script.indexOf('const handleNumericInput')
    const body = script.slice(i, script.indexOf('\n}', i))
    expect(body).not.toMatch(/handleSearch\(\)/)
  })

  it('H4 签名去重：debounce 之后紧跟的失焦 @change 不得再发一次同样的请求', () => {
    const i = script.indexOf('const flushNumericSearch')
    const body = script.slice(i, script.indexOf('const handleNumericInput', i))
    expect(body).toMatch(/const sig = numericSig\(\)/)
    expect(body).toMatch(/if \(sig === lastNumericSig\) return/)
  })

  it('H5 包含匹配要在界面上说明（后端回传 matchMode ⇒ 统计行右侧提示）', () => {
    expect(template).toContain('v-if="fuzzyFilterHint"')
    expect(script).toMatch(/matchMode\.value = d\.matchMode \|\| \{ city: '', district: '' \}/)
    expect(script).toMatch(/matchMode\.value\.city === 'fuzzy'/)
    expect(script).toMatch(/matchMode\.value\.district === 'fuzzy'/)
    expect(VIEW).toMatch(/\.filt-hint\s*\{[\s\S]{0,120}white-space:\s*nowrap/)
  })

  it('H6 清除筛选时要把挂起的 debounce 撤掉（否则清空后 400ms 又用旧值发一次请求）', () => {
    const i = script.indexOf('const handleClearFilters')
    const body = script.slice(i, script.indexOf('const showAddDialog', i))
    expect(body).toMatch(/clearNumericTimer\(\)/)
    expect(body).toMatch(/lastNumericSig = ''/)
  })

  it('H7 清除筛选必须先把焦点所在的数值框 blur 掉（el-input-number 的未提交文本会压过 modelValue）', () => {
    // 实测复现：框里打完数字**没失焦**就点「清除筛选」⇒ model 置 null、后端返回全量，
    //   但框里仍显示旧数字；随后任何一次失焦都会把旧文本当 change 提交，
    //   把刚清掉的筛选项悄悄装回去 ⇒ 「清空了却恒 0 条」。
    const i = script.indexOf('const handleClearFilters')
    const body = script.slice(i, script.indexOf('const showAddDialog', i))
    expect(body).toMatch(/blurActiveNumeric\(\)/)
    // ⛔ 不要改成「换 key 重挂」：被移除的焦点元素会补发一次 change，旧值照样装回 model
    expect(template).not.toContain(':key="numericKey"')
    // 压住 blur 带出来的那次 change，否则清空前会多发一个旧值请求（会把「清空」再盖回去）
    expect(script).toMatch(/clearingNumeric = true/)
    expect(body).toMatch(/nextTick\(\(\) => \{ clearingNumeric = false \}\)/)
    expect(script).toMatch(/if \(clearingNumeric\) return/)
  })
})
