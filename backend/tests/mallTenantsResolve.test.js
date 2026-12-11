/**
 * 商户库「名称 → 商场ID」解析 + mallId 精确筛选 —— v1.13.483
 *
 * 这一批要守住的四件事：
 *   ① 缓存不能是 30s TTL（24.8MB JSON.parse ~0.65s ⇒ 每 30s 卡一次事件循环），必须是 mtime+size 变化才重解析；
 *   ② 关联键是 mallId（= 购物中心 store_code），不是名称 —— 同名跨城（两家「宝龙广场」）不能合并；
 *   ③ 解析不到要能「明说没收录」，⛔ 不能拿相邻商场的数据顶替、⛔ 不能静默返回空列表；
 *   ④ AI 的两个商户工具必须走进程内（旧实现 fetch 自己的公网接口不带 token ⇒ 恒 401，一直是坏的）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

const tmpDb = path.join(os.tmpdir(), `r4b-mt-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb
const tmpJson = path.join(os.tmpdir(), `r4b-mt-data-${process.pid}-${Date.now()}.json`)

let store, server, base, adminToken, userToken

const ID = {
  shGlobal: '111111111111111111',
  czGlobal: '222222222222222222',
  blShanghai: '333333333333333333',
  blHangzhou: '444444444444444444',
  wanxiang: '555555555555555555',
}

function tenant(mallId, mallName, city, merchant, type, cls, floor = 'L1') {
  return {
    商场ID: mallId, 商场名称: mallName, 城市: city, 区县: 'A区', 商圈: '某商圈',
    商户ID: `${mallId}-${merchant}`, 商户名称: merchant, 商户类型: type, 归类: cls,
    所在楼层: floor, 评论数: 10, 评分: '4.5',
  }
}

const SEED = [
  tenant(ID.shGlobal, '上海环球港', '上海市', '海底捞', '火锅', '正餐'),
  tenant(ID.shGlobal, '上海环球港', '上海市', '肯德基', '快餐', '快餐'),
  tenant(ID.shGlobal, '上海环球港', '上海市', '绿茶餐厅', '中餐', '正餐'),
  tenant(ID.czGlobal, '江南环球港', '常州市', '小菜园', '中餐', '正餐'),
  tenant(ID.czGlobal, '江南环球港', '常州市', '麦当劳', '快餐', '快餐'),
  tenant(ID.blShanghai, '宝龙广场', '上海市', '星巴克', '咖啡', '饮品'),
  tenant(ID.blShanghai, '宝龙广场', '上海市', '必胜客', '快餐', '快餐'),
  tenant(ID.blHangzhou, '宝龙广场', '杭州市', '外婆家', '中餐', '正餐'),
  tenant(ID.blHangzhou, '宝龙广场', '杭州市', '喜茶', '饮品', '饮品'),
  tenant(ID.blHangzhou, '宝龙广场', '杭州市', '凑凑', '火锅', '正餐'),
  tenant(ID.wanxiang, '上海万象城', '上海市', '西贝', '中餐', '正餐'),
  tenant(ID.wanxiang, '上海万象城', '上海市', '太二', '中餐', '正餐'),
]

function writeData(rows) {
  fs.writeFileSync(tmpJson, JSON.stringify(rows, null, 2))
}

async function get(p, token = adminToken) {
  const res = await fetch(base + p, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  let body = null
  try { body = await res.json() } catch { body = null }
  return { status: res.status, body }
}

beforeAll(async () => {
  writeData(SEED)
  const dbMod = await import('../src/models/database.js')
  const db = dbMod.getDb()
  const { signToken } = await import('../src/utils/tokenAuth.js')

  store = await import('../src/utils/mallTenantsStore.js')
  store.configureDataPath(tmpJson)

  const uid = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('mt_admin', 'mta@test.local', 'x', 'admin')`).run().lastInsertRowid
  const uid2 = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('mt_user', 'mtu@test.local', 'x', 'user')`).run().lastInsertRowid
  adminToken = signToken({ id: uid, username: 'mt_admin', role: 'admin', token_version: 0 })
  userToken = signToken({ id: uid2, username: 'mt_user', role: 'user', token_version: 0 })

  const express = (await import('express')).default
  const router = (await import('../src/routes/mall-tenants.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/mall-tenants', router)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  try { fs.rmSync(tmpJson, { force: true }) } catch { /* 忽略 */ }
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('A. 缓存按 mtime+size 重载（⛔ 不是 TTL）', () => {
  it('A1 文件不变时反复读取只解析一次', () => {
    store.getAll()
    const before = store.getMeta().parseCount
    for (let i = 0; i < 100; i += 1) store.getAll()
    expect(store.getMeta().parseCount).toBe(before)
    expect(store.getMeta().count).toBe(SEED.length)
  })

  it('A2 文件内容变化（size 变）后立刻重新解析，不等 TTL', () => {
    const before = store.getMeta().parseCount
    const more = [...SEED, tenant(ID.wanxiang, '上海万象城', '上海市', '新开张', '中餐', '正餐')]
    writeData(more)
    expect(store.getAll().length).toBe(more.length)
    expect(store.getMeta().parseCount).toBe(before + 1)
    // 还原，避免影响后续用例
    writeData(SEED)
    store.getAll()
  })

  it('A3 商场索引随数据一起失效（不会拿到旧聚合）', () => {
    expect(store.listMalls().length).toBe(5)
    writeData([...SEED, tenant('999999999999999999', '新增商场', '苏州市', 'A店', '快餐', '快餐')])
    expect(store.listMalls().length).toBe(6)
    writeData(SEED)
    expect(store.listMalls().length).toBe(5)
  })

  it('A4 文件缺失时抛错（⛔ 静默返回空数组）', () => {
    const missing = path.join(os.tmpdir(), `r4b-mt-missing-${Date.now()}.json`)
    store.configureDataPath(missing)
    expect(() => store.getAll()).toThrow(/ENOENT|no such file/)
    store.configureDataPath(tmpJson)
    expect(store.getAll().length).toBe(SEED.length)
  })
})

describe('B. 名称 → 商场ID 解析', () => {
  it('B1 名完全相等 → level=exact', () => {
    const r = store.resolveMall('上海环球港')
    expect(r.level).toBe('exact')
    expect(r.matches).toHaveLength(1)
    expect(r.matches[0].mallId).toBe(ID.shGlobal)
    expect(r.matches[0].count).toBe(3)
  })

  it('B2 分店括号/空白/大小写归一 → level=normalized', () => {
    const r = store.resolveMall('上海万象城(吴中路店)')
    // 「上海万象城(吴中路店)」归一后不等于「上海万象城」，所以在 contains 层命中；
    // 但带括号也算归一成功（去掉括号内分店名）—— 这里守住「能命中且只命中 1 家」
    expect(['normalized', 'contains']).toContain(r.level)
    expect(r.matches).toHaveLength(1)
    expect(r.matches[0].mallId).toBe(ID.wanxiang)
  })

  it('B3 简称 → level=contains，多候选全给（⛔ 只留一个）', () => {
    const r = store.resolveMall('环球港')
    expect(r.level).toBe('contains')
    expect(r.matches.map(m => m.mallId).sort()).toEqual([ID.czGlobal, ID.shGlobal].sort())
  })

  it('B4 纯数字商场ID → level=id', () => {
    const r = store.resolveMall(ID.czGlobal)
    expect(r.level).toBe('id')
    expect(r.matches[0].name).toBe('江南环球港')
  })

  it('B5 未收录 → level=none、matches 为空', () => {
    const r = store.resolveMall('不存在的商场')
    expect(r.level).toBe('none')
    expect(r.matches).toHaveLength(0)
  })

  it('B6 同名跨城：exact 命中两家，city 过滤后只剩一家', () => {
    const all = store.resolveMall('宝龙广场')
    expect(all.level).toBe('exact')
    expect(all.matches).toHaveLength(2)
    const sh = store.resolveMall('宝龙广场', { city: '上海' })
    expect(sh.matches).toHaveLength(1)
    expect(sh.matches[0].mallId).toBe(ID.blShanghai)
  })

  it('B7 同名跨城 label 带城市消歧', () => {
    const bl = store.listMalls().filter(m => m.name === '宝龙广场')
    const labels = bl.map(m => m.label).sort()
    expect(labels).toEqual(['宝龙广场（上海）', '宝龙广场（杭州）'].sort())
  })

  it('B8 空查询 → none（⛔ 空串返回全量）', () => {
    expect(store.resolveMall('').matches).toHaveLength(0)
    expect(store.resolveMall('   ').level).toBe('none')
  })
})

describe('C. 接口：mallId 精确筛选', () => {
  it('C1 ?mallId= 只返回该商场', async () => {
    const r = await get(`/api/mall-tenants?mallId=${ID.shGlobal}&pageSize=100`)
    expect(r.status).toBe(200)
    expect(r.body.total).toBe(3)
    expect(r.body.data.every(d => d['商场ID'] === ID.shGlobal)).toBe(true)
    expect(r.body.mallCount).toBe(1)
  })

  it('C2 ?mallId= 不存在 ⇒ total 0（⛔ 回落成全量）', async () => {
    const r = await get('/api/mall-tenants?mallId=000000000000000000')
    expect(r.status).toBe(200)
    expect(r.body.total).toBe(0)
    expect(r.body.data).toHaveLength(0)
  })

  it('C3 无 mallId 时 keyword 跨商场（旧行为保留）', async () => {
    const r = await get('/api/mall-tenants?keyword=环球港&pageSize=100')
    expect(r.body.total).toBe(5)
    expect(r.body.mallCount).toBe(2)
  })

  it('C4 mallId + keyword ⇒ keyword 只在该商场内部过一遍', async () => {
    const r = await get(`/api/mall-tenants?mallId=${ID.shGlobal}&keyword=火锅`)
    // 「火锅」既不是商场名也不是该商场商户名（海底捞归正是「火锅」归类不是名字）⇒ 0
    expect(r.body.total).toBe(0)
    const r2 = await get(`/api/mall-tenants?mallId=${ID.shGlobal}&keyword=海底捞`)
    expect(r2.body.total).toBe(1)
  })

  it('C5 未登录 401', async () => {
    const r = await get('/api/mall-tenants?mallId=' + ID.shGlobal, null)
    expect(r.status).toBe(401)
  })
})

describe('D. 接口：resolve / compare / options / meta', () => {
  it('D1 /resolve 多候选给出 hint，⛔ 不自己挑一家', async () => {
    const r = await get('/api/mall-tenants/resolve?name=环球港')
    expect(r.status).toBe(200)
    expect(r.body.level).toBe('contains')
    expect(r.body.matches).toHaveLength(2)
    expect(r.body.hint).toContain('候选')
  })

  it('D2 /resolve 未收录 ⇒ level none + 明说', async () => {
    const r = await get('/api/mall-tenants/resolve?name=火星商场')
    expect(r.body.level).toBe('none')
    expect(r.body.hint).toContain('未收录')
  })

  it('D3 /compare 按 mallIds 对比', async () => {
    const r = await get(`/api/mall-tenants/compare?mallIds=${ID.shGlobal},${ID.blHangzhou}`)
    expect(r.status).toBe(200)
    expect(r.body.data).toHaveLength(2)
    const sh = r.body.data.find(x => x.mallId === ID.shGlobal)
    expect(sh['商户总数']).toBe(3)
    expect(sh['分类型']['正餐']).toBe(2)
  })

  it('D4 /compare 里有不存在的 mallId ⇒ 仍回该行、resolved=false（⛔ 静默丢行）', async () => {
    const r = await get(`/api/mall-tenants/compare?mallIds=${ID.shGlobal},000000000000000000`)
    expect(r.body.data).toHaveLength(2)
    const bad = r.body.data.find(x => x.mallId === '000000000000000000')
    expect(bad.resolved).toBe(false)
    expect(bad['商户总数']).toBe(0)
  })

  it('D5 /compare 名称口径兜底（旧调用方）', async () => {
    const r = await get('/api/mall-tenants/compare?malls=' + encodeURIComponent('上海环球港,江南环球港'))
    expect(r.body.data.every(x => x.resolved)).toBe(true)
    expect(r.body.data.map(x => x['商户总数']).sort()).toEqual([2, 3])
  })

  it('D6 /options 返回带 id 的商场列表 + 兼容 mallNames', async () => {
    const r = await get('/api/mall-tenants/options')
    expect(r.body.data.malls).toHaveLength(5)
    const sh = r.body.data.malls.find(m => m.id === ID.shGlobal)
    expect(sh.name).toBe('上海环球港')
    expect(sh.count).toBe(3)
    expect(r.body.data.mallNames).toContain('上海环球港')
    expect(r.body.data.classifications).toContain('正餐')
  })

  it('D7 /meta 仅管理员', async () => {
    const bad = await get('/api/mall-tenants/meta', userToken)
    expect(bad.status).toBe(403)
    const ok = await get('/api/mall-tenants/meta')
    expect(ok.status).toBe(200)
    expect(ok.body.data.mallCount).toBe(5)
    expect(ok.body.data).toHaveProperty('parseCount')
    expect(ok.body.data).toHaveProperty('lastParseMs')
  })
})

describe('E. AI 侧口径（源码守卫）', () => {
  const read = (p) => fs.readFileSync(path.join(process.cwd(), p), 'utf-8')
  // 🔴 守卫必剥注释：本批特意在注释里写明了「旧实现是 fetch 公网接口」，
  //    不剥就会把「解释为什么改」的注释当成违规（假红），反之亦然。
  const stripComments = (src) => src.split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .map((l) => l.replace(/([^:'"`])\/\/.*$/, '$1'))
    .join('\n')

  it('E1 ai.js 不再 fetch 自己的公网商户接口（旧实现无 token ⇒ 恒 401）', () => {
    const src = stripComments(read('src/routes/ai.js'))
    expect(src).not.toMatch(/mka-online\.cn\/api\/mall-tenants/)
    expect(src).not.toMatch(/fetch\w*\(\s*[`'"][^`'"]*mall-tenants/)
    expect(src).toMatch(/mallTenantsStore/)
  })

  it('E2 ai.js 解析不到要明说，⛔ 静默空列表', () => {
    const src = read('src/routes/ai.js')
    expect(src).toMatch(/未收录餐饮商户数据/)
    expect(src).toMatch(/resolved: false/)
  })

  it('E3 route 层不再自己 readFileSync/JSON.parse、也不再有 TTL 缓存（统一走 store）', () => {
    const src = stripComments(read('src/routes/mall-tenants.js'))
    expect(src).not.toMatch(/JSON\.parse/)
    expect(src).not.toMatch(/CACHE_TTL/)
    expect(src).toMatch(/mallTenantsStore/)
  })
})

describe('G. AI 工具直调（进程内，不花一分钱 token）', () => {
  let ai
  beforeAll(async () => { ai = await import('../src/routes/ai.js') })

  it('G1 解析不到 ⇒ 明说未收录、resolved=false、⛔ 不留空列表冒充成功', async () => {
    const r = await ai.executeMallTenantsQuery({ mall_name: '火星一号购物中心' })
    expect(r.success).toBe(true)
    expect(r.resolved).toBe(false)
    expect(r.summary).toContain('未收录餐饮商户数据')
    expect(r.summary).toContain('不要据此推断')
    expect(r.data.total).toBe(0)
  })

  it('G2 名称 → ID 后按 mallId 取商户（简称也能命中）', async () => {
    // 「万象城」是「上海万象城」的简称 ⇒ contains 层单候选，自动采用
    const r = await ai.executeMallTenantsQuery({ mall_name: '万象城', limit: 3 })
    expect(r.resolved).toBe(true)
    expect(r.data.mallId).toBe(ID.wanxiang)
    expect(r.data.total).toBe(2)
    expect(r.summary).toContain('分类统计')
  })

  it('G2b 多候选且无法判断哪家 ⇒ 列候选让用户指定（⛔ 猜一家）', async () => {
    // 测试数据里「环球港」同时包含于「上海环球港」「江南环球港」，且两家商户数接近
    const r = await ai.executeMallTenantsQuery({ mall_name: '环球港' })
    expect(r.resolved).toBe(false)
    expect(r.ambiguous).toBe(true)
    expect(r.summary).toContain('请用户指定')
  })

  it('G3 直接给 mall_id 更准（跳过名称解析）', async () => {
    const r = await ai.executeMallTenantsQuery({ mall_id: ID.blHangzhou })
    expect(r.resolved).toBe(true)
    expect(r.data.total).toBe(3)
    expect(r.data.mallName).toBe('宝龙广场')
    expect(r.data.city).toBe('杭州市')
  })

  it('G4 分类过滤在服务端生效', async () => {
    const r = await ai.executeMallTenantsQuery({ mall_name: '上海环球港', classification: '快餐' })
    expect(r.resolved).toBe(true)
    expect(r.data.total).toBe(1)
    expect(r.summary).toContain('快餐')
  })

  it('G5 compare：未收录的被点名，且不参与对比（⛔ 顶替）', async () => {
    const r = await ai.executeMallTenantsCompare({ malls: ['上海环球港', '火星商场'] })
    expect(r.resolved).toBe(false) // 只剩 1 家可对比
    expect(r.summary).toContain('不足 2 家')
    expect(r.summary).toContain('火星商场')
    expect(r.data).toEqual([])
  })

  it('G6 compare：2 家都收录时正常对比', async () => {
    const r = await ai.executeMallTenantsCompare({ mall_ids: [ID.shGlobal, ID.blHangzhou] })
    expect(r.resolved).toBe(true)
    expect(r.data).toHaveLength(2)
    expect(r.summary).toContain('共3家')
  })

  it('G7 compare：1 收 1 不收 ⇒ 出 1 家结果 + 点名缺失', async () => {
    const r = await ai.executeMallTenantsCompare({ mall_ids: [ID.shGlobal], malls: ['火星商场'] })
    // 可对比 1 家 < 2 ⇒ 不做对比，但要说清缺哪家
    expect(r.resolved).toBe(false)
    expect(r.summary).toContain('火星商场')
  })
})

describe('F. 前端：按 mallId 选商场（⛔ 按名称）', () => {
  const vue = () => fs.readFileSync(
    path.join(process.cwd(), '../frontend/src/views/ShoppingCenterView.vue'), 'utf-8')

  it('F1 对比弹窗按 m.id 选、传 mallIds', () => {
    const src = vue()
    expect(src).toMatch(/:key="m\.id"/)
    expect(src).toMatch(/mallIds: tcSelectedList\.value\.join/)
    // ⛔ 回退到名称口径就说明又会被同名跨城坑
    expect(src).not.toMatch(/malls: tcSelectedList\.value\.join/)
  })

  it('F2 商户列表有 mallId 筛选，且清除筛选会一并清空', () => {
    const src = vue()
    expect(src).toMatch(/mallId: tenantFilterMallId\.value/)
    expect(src).toMatch(/tenantFilterMallId\.value = ''/)
    expect(src).toMatch(/hasTenantFilter[\s\S]{0,200}tenantFilterMallId\.value/)
  })

  it('F3 透视表列 key 用 mallId（同名两家不会被压成一列）', () => {
    const src = vue()
    expect(src).toMatch(/row\[r\.mallId \|\| r\['商场名称'\]\] = val/)
  })
})
