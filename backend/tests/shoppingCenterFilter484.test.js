/**
 * 购物中心列表 v1.13.484 —— 增量/面积筛选、城市区县可输入、商圈两级收窄、表头单行
 *
 * 这一批的坑都是「静默」型的，所以断言围绕**看得见的错**：
 *   A. 增量阈值：0 必须算「已筛」（`!value` 判空会把它吞掉）；负数阈值必须有效
 *      （旧写法 starsMin/commentsMin 用 `> 0` 判「有没有传」，照抄到增量上 ⇒ 输 -100 等于没筛）
 *   B. 无趋势行（任一期缺值）绝不能被当作「增量 0」进入结果集
 *   C. 城市 / 区县改手输 ⇒ 必须 LIKE：「上海」要能命中「上海市」
 *   D. 商圈下拉必须按「城市 + 区县」两级收窄（用户反馈：上海 + 闵行区 时列出全上海商圈）
 *   E. 排序白名单要认 growth1y（近1年增量）
 *   F. 前端守卫：级联清空、表头 nowrap、popup 唯一真源、light 17 列
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const readSrc = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

const tmpDb = path.join(os.tmpdir(), `r4b-sc-484-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let db, server, base, adminToken

const HDR = 'store_code,name,store_category,city,district,trade_area,address,stars,comments,comments_202606,comments_202512,comments_202506,open_time,area_wan,floor,rank_info,latitude,longitude'

// 四家商场，覆盖全部分支：
//   闵行 增长 +100（6月）/ +200（1年）、面积 12.5
//   浦东 持平 0（6月）/ +100（1年）、面积 25
//   杭州 下滑 -350（6月）/ 缺 2025-12 期（1年无趋势）、面积 18
//   苏州 缺 2026-06 期（6月无趋势）/ 缺 1 年、面积缺
const SEED = [
  ['sc_mh', '莘庄龙之梦', '购物中心', '上海市', '闵行区', '莘庄', '沪闵路1号', '4.5', '500', '400', '300', '250', '2016-09-16', '12.5', '-1层至5层', '必逛榜', '31.11', '121.38'],
  ['sc_pd', '陆家嘴中心', '购物中心', '上海市', '浦东新区', '陆家嘴', '世纪大道2号', '4.7', '200', '200', '100', '80', '2017-01-01', '25', '-2层至6层', '', '31.23', '121.47'],
  ['sc_hz', '杭州大厦', '百货商场', '杭州市', '西湖区', '武林', '武林路3号', '4.6', '50', '400', '', '350', '2010-05-01', '18', '', '', '30.27', '120.16'],
  ['sc_sz', '苏州中心', '购物中心', '苏州市', '工业园区', '湖东', '苏绣路4号', '4.4', '120', '', '', '', '', '', '', '', '31.31', '120.67'],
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
  const uid = db.prepare(`INSERT INTO users (username, email, password, role) VALUES ('sc484_admin', 'sc484@test.local', 'x', 'admin')`).run().lastInsertRowid
  adminToken = signToken({ id: uid, username: 'sc484_admin', role: 'admin', token_version: 0 })

  const express = (await import('express')).default
  const router = (await import('../src/routes/shopping-centers.js')).default
  const app = express()
  app.use(express.json())
  app.use('/api/shopping-centers', router)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`

  const up = await upload(csvBody(SEED))
  if (!up.body || up.body.count !== 4) throw new Error('种子数据导入失败：' + JSON.stringify(up.body))
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

describe('A. 增量 / 面积阈值筛选', () => {
  it('A1 growthMin=0 算「已筛」：只留没掉的（含持平），无趋势行必须排除', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&growthMin=0')
    expect(r.status).toBe(200)
    // 莘庄 +100、陆家嘴 0 ⇒ 命中；杭州 -350 ⇒ 排除；苏州（缺 2026-06）⇒ 无数据，排除
    expect(names(r)).toEqual(['莘庄龙之梦', '陆家嘴中心'])
    expect(r.body.total).toBe(2)
  })

  it('A2 负阈值必须有效（⛔ 照抄 `> 0` 判空会把它当成「没筛」）', async () => {
    // 阈值 -100：只在 -350 那一行之外都命中
    const neg = await get('/api/shopping-centers?page=1&pageSize=20&growthMin=-100')
    expect(neg.body.total).toBe(2)
    // 阈值 -1000：四行里有三行有增量数据，全部 ≥ -1000 ⇒ 只剩无趋势的苏州被排除
    const wide = await get('/api/shopping-centers?page=1&pageSize=20&growthMin=-1000')
    expect(wide.body.total).toBe(3)
    expect(names(wide)).toContain('杭州大厦')
    // 反向断言：若负阈值被吞成「不筛」，上面两条都会等于 4
    expect(wide.body.total).not.toBe(4)
  })

  it('A3 growthYearMin 走 2025-12 期（+200 / +100 / 无 / 无）', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&growthYearMin=150')
    expect(names(r)).toEqual(['莘庄龙之梦'])
    const all = await get('/api/shopping-centers?page=1&pageSize=20&growthYearMin=-9999')
    // 杭州 / 苏州 缺 2025-12 期 ⇒ 无趋势，即使阈值极宽也不能被当成 0 收进来
    expect(all.body.total).toBe(2)
  })

  it('A4 areaMin 排除面积缺失行', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&areaMin=20')
    expect(names(r)).toEqual(['陆家嘴中心'])
    const all = await get('/api/shopping-centers?page=1&pageSize=20&areaMin=0')
    expect(all.body.total).toBe(3)  // 苏州 area_wan 为空
  })

  it('A5 阈值留空 / 非数字 = 不筛（不能变成「全部筛掉」）', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&growthMin=&growthYearMin=&areaMin=')
    expect(r.body.total).toBe(4)
    const bad = await get('/api/shopping-centers?page=1&pageSize=20&growthMin=abc')
    expect(bad.body.total).toBe(4)
  })
})

describe('B. 城市 / 区县可手动输入（LIKE 兜住简写）', () => {
  it('B1 city=上海 能命中「上海市」', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('上海'))
    expect(r.body.total).toBe(2)
    expect(names(r)).toEqual(['莘庄龙之梦', '陆家嘴中心'])
  })

  it('B2 district=闵行 能命中「闵行区」', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&district=' + encodeURIComponent('闵行'))
    expect(r.body.total).toBe(1)
    expect(r.body.data[0].name).toBe('莘庄龙之梦')
  })

  it('B3 filterOptions.district 随城市（模糊）收窄', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('上海'))
    expect(r.body.filterOptions.district.sort()).toEqual(['浦东新区', '闵行区'])
    // 若这里还按 `city = '上海'` 等值匹配 ⇒ 拿到全站 2,000+ 区县，断言会炸
    expect(r.body.filterOptions.district.length).toBeLessThan(10)
  })
})

describe('C. 商圈下拉必须按「城市 + 区县」两级收窄（需求 1.3）', () => {
  it('C1 上海 + 闵行区 ⇒ 只列该区县的商圈', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('上海市') + '&district=' + encodeURIComponent('闵行区'))
    expect(r.body.filterOptions.tradeArea).toEqual(['莘庄'])
    // 旧实现的破绽：只按城市收窄 ⇒ 这里会出现「陆家嘴」
    expect(r.body.filterOptions.tradeArea).not.toContain('陆家嘴')
  })

  it('C2 只选城市 ⇒ 该城市全部商圈（不收窄成空）', async () => {
    const r = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('上海市'))
    expect(r.body.filterOptions.tradeArea.sort()).toEqual(['莘庄', '陆家嘴'])
  })

  it('C3 商圈 + 区县同时生效时结果一致（不会互相打架）', async () => {
    const ok = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('上海市') + '&district=' + encodeURIComponent('闵行区') + '&tradeArea=' + encodeURIComponent('莘庄'))
    expect(ok.body.total).toBe(1)
    // 商圈属于浦东、区县选了闵行 ⇒ 恒 0 条，这正是前端「换区县必清商圈」要防的
    const clash = await get('/api/shopping-centers?page=1&pageSize=20&city=' + encodeURIComponent('上海市') + '&district=' + encodeURIComponent('闵行区') + '&tradeArea=' + encodeURIComponent('陆家嘴'))
    expect(clash.body.total).toBe(0)
  })
})

describe('D. 排序白名单', () => {
  it('D1 sortBy=growth1y 可用，无趋势行恒在末位', async () => {
    for (const dir of ['desc', 'asc']) {
      const r = await get(`/api/shopping-centers?page=1&pageSize=20&sortBy=growth1y&sortOrder=${dir}`)
      expect(r.status).toBe(200)
      expect(r.body.sortBy).toBe('growth1y')
      const last = r.body.data[r.body.data.length - 1]
      expect(['苏州中心', '杭州大厦']).toContain(last.name)  // 两者都缺 2025-12 期
    }
    const desc = await get('/api/shopping-centers?page=1&pageSize=20&sortBy=growth1y&sortOrder=desc')
    expect(desc.body.data[0].name).toBe('莘庄龙之梦')  // +200
  })
})

describe('E. 前端守卫', () => {
  const VIEW = readSrc('frontend/src/views/ShoppingCenterView.vue')
  const template = VIEW.slice(0, VIEW.indexOf('<script setup>'))
  const script = VIEW.slice(VIEW.indexOf('<script setup>'), VIEW.indexOf('</script>'))

  it('E1 城市 / 区县用 filterable + allow-create，且 change 走级联 handler', () => {
    expect(template).toMatch(/v-model="filterCity"[\s\S]{0,400}?allow-create/)
    expect(template).toMatch(/v-model="filterDistrict"[\s\S]{0,400}?allow-create/)
    expect(template).toContain('@change="handleCityChange"')
    expect(template).toContain('@change="handleDistrictChange"')
  })

  it('E2 换城市清区县+商圈、换区县清商圈（⛔ 靠 watch：同一 tick 里 handler 先于 watch 跑）', () => {
    const i = script.indexOf('const handleCityChange')
    const body = script.slice(i, script.indexOf('const categoryList', i))
    expect(body).toMatch(/filterDistrict\.value = ''/)
    expect(body).toMatch(/filterTradeArea\.value = ''/)
    // watch(filterCity 的老实现在 E2 里必须已经消失，否则两套清空逻辑会打架
    expect(script).not.toMatch(/watch\(filterCity/)
  })

  it('E3 增量 / 面积三个筛选都发到接口，且用 ?? 而不是 ||（0 是合法阈值）', () => {
    expect(script).toMatch(/growthMin: filterGrowthMin\.value \?\? ''/)
    expect(script).toMatch(/growthYearMin: filterGrowthYearMin\.value \?\? ''/)
    expect(script).toMatch(/areaMin: filterAreaMin\.value \?\? ''/)
    expect(script).not.toMatch(/growthMin: filterGrowthMin\.value \|\| ''/)
  })

  it('E3b 三档数值筛选用常显 #prefix，⛔ 只靠 placeholder（填值后语义就丢了）', () => {
    for (const cap of ['近6月≥', '近1年≥', '面积≥']) {
      expect(template).toContain(`<span class="filt-prefix">${cap}</span>`)
    }
    // 面积还带单位后缀，避免「20 是 20 万㎡ 还是 20 ㎡」的歧义
    expect(template).toContain('<span class="filt-prefix">万㎡</span>')
    // 样式在 </script> 之后的 <style> 里，必须查整份 .vue（`template` 变量只到 script 开头）
    expect(VIEW).toMatch(/\.filt-prefix\s*\{[\s\S]{0,120}white-space:\s*nowrap/)
  })

  it('E4 表格有「近1年增量」列且可排序；表头强制单行', () => {
    expect(template).toMatch(/prop="growth1y" label="近1年增量"[\s\S]{0,60}sortable="custom"/)
    expect(template).toMatch(/prop="growth" label="近6月增量"[\s\S]{0,60}sortable="custom"/)
    expect(VIEW).toMatch(/el-table__header th \.cell\)\s*\{[\s\S]{0,40}white-space:\s*nowrap/)
  })

  it('E5 filteredList 与后端判据等价：城市/区县走 includes（485 起加「恰好等于 ⇒ 精确」）、三档阈值走 gteFilter', () => {
    const i = script.indexOf('const filteredList')
    const body = script.slice(i, script.indexOf('const scTableData', i))
    // 484 的判据是纯 includes；485 在其前面加了一层「store 里存在同值 ⇒ 精确」，等价于后端 textFilterClause
    expect(body).toMatch(/exactCity = !!city && store\.shoppingCenters\.some\(i => \(i\.city \|\| ''\) === city\)/)
    expect(body).toMatch(/matchCity = !city \|\| \(exactCity \? \(item\.city \|\| ''\) === city : \(item\.city \|\| ''\)\.includes\(city\)\)/)
    expect(body).toMatch(/matchDistrict = !district \|\| \(exactDistrict \? \(item\.district \|\| ''\) === district : \(item\.district \|\| ''\)\.includes\(district\)\)/)
    expect(body).toMatch(/matchGrowth = gteFilter\(filterGrowthMin\.value, rowGrowth\(item\)\)/)
    expect(body).toMatch(/matchArea = gteFilter\(filterAreaMin\.value, numOrNull\(item\.area_wan\)\)/)
  })

  it('E6 地图 popup 唯一真源：三处都调 buildShoppingCenterPopup，含两档增量', () => {
    const map = readSrc('frontend/src/views/MapView.vue')
    const calls = map.match(/buildShoppingCenterPopup\(/g) || []
    // 3 处调用（聚合 / 加载 / 重载）；定义那行是 `= (store) =>`，不参与计数
    expect(calls.length).toBe(3)
    // 三份手写 popup 必须已删干净（留一份就是「改一处漏两处」的复燃点）
    // ⚠️ 不要用 `min-width:200px` 判：竞品 / 品牌门店的 popup 也是这个样式，会假红
    expect(map).not.toContain('const popupContent = `')
    expect(map).not.toContain('#9370db"><b>购物中心')
    expect(map.match(/🏬/g) || []).toHaveLength(1)
    const i = map.indexOf('const buildShoppingCenterPopup')
    const body = map.slice(i, map.indexOf('// 加载购物中心', i))
    expect(body).toContain("growthLine('近6月增量'")
    expect(body).toContain("growthLine('近1年增量'")
    // 顺序：两档增量必须紧跟在「评论数」之后（需求 2 明确写在评论数下方）
    expect(body.indexOf('评论数')).toBeLessThan(body.indexOf("growthLine('近6月增量'"))
  })

  it('E7 store 的 light 拉取注释与后端一致（20 列）', () => {
    const store = readSrc('frontend/src/stores/shoppingCenterStore.js')
    expect(store).toMatch(/20 列/)
    for (const col of ['area_wan', 'comments_202606', 'comments_202512', 'open_time', 'floor', 'brand']) {
      expect(store).toContain(col)
    }
  })

  it('E8 后端 light 列含 open_time / floor（popup 显示依赖，缺了就静默不显示）', () => {
    const route = readSrc('backend/src/routes/shopping-centers.js')
    const i = route.indexOf("const selectCols = light")
    const body = route.slice(i, i + 700)
    const lightClause = body.slice(0, body.indexOf(": '*'"))
    for (const col of ['open_time', 'floor', 'area_wan']) {
      expect(lightClause).toContain(col)
    }
  })

  it('E9 popup：不显示编号/分类；地址下方按条件显示面积/开业时间/楼层', () => {
    const map = readSrc('frontend/src/views/MapView.vue')
    const i = map.indexOf('const buildShoppingCenterPopup')
    const body = map.slice(i, map.indexOf('// 加载购物中心', i))
    // 编号 / 分类两行必须删掉（注意「分类」也可能出现在注释里，只查 <strong> 标签内的显示）
    expect(body).not.toContain('<strong>编号:</strong>')
    expect(body).not.toContain('<strong>分类:</strong>')
    // 新增三项在地址之后、且都是条件显示（`${store.x ?` 或 hasArea）
    for (const label of ['面积（万m2）', '开业时间', '楼层']) {
      expect(body).toContain(`<strong>${label}:</strong>`)
    }
    expect(body.indexOf('<strong>地址:</strong>')).toBeLessThan(body.indexOf('<strong>面积（万m2）:</strong>'))
    expect(body).toContain('hasArea ?')
    expect(body).toMatch(/store\.open_time \?/)
    expect(body).toMatch(/store\.floor \?/)
    // 面积判空不能用 truthy（0 是合法值）
    expect(body).toContain("areaVal !== null && areaVal !== undefined && areaVal !== ''")
  })

  it('E10 图标按面积分档：唯一真源按 mallSizeScale 缩放，分档 10/2 与 1.4/0.7', () => {
    const map = readSrc('frontend/src/views/MapView.vue')
    // v1.13.498：三处打点收进 createShoppingCenterIcon，里面只剩一处 createSvgIcon('mall')
    // 品牌 logo 图标同样吃这个 scale，⛔ 不能让品牌商场丢掉面积分档
    expect(map.match(/createSvgIcon\([^)]*'mall'[^)]*\)/g)).toHaveLength(1)
    expect(map).toContain("createSvgIcon(color, 'mall', scale)")
    expect(map).toContain('const scale = mallSizeScale(store)')
    expect(map).toContain('createMallBrandIcon(url, color, scale)')
    expect(map).not.toMatch(/createSvgIcon\([^)]*'mall'\s*,\s*1\.0\)/)
    const i = map.indexOf('const mallSizeScale')
    const body = map.slice(i, map.indexOf('// ===== 购物中心 popup', i))
    expect(body).toContain('area >= 10')
    expect(body).toContain('return 1.4')
    expect(body).toContain('area < 2')
    expect(body).toContain('return 0.7')
    expect(body).toContain('Number.isFinite')
    // ⛔ 空串边界：Number('')===0，不先拦会把「面积缺失」误判成 <2 万㎡ 而缩小
    expect(body).toContain("raw === ''")
    expect(body).toContain("raw === null || raw === undefined")
  })
})

// 列表列、地图 popup、筛选判据三处共用的纯函数 —— 单独钉住它的 null 语义，
// 因为「没数据」被算成 0 是这一批最容易静默出错的点（0 会被读成「停滞」）。
describe('F. commentGrowth 工具（三处共用的唯一真源）', () => {
  let mod
  beforeAll(async () => {
    mod = await import(path.join(REPO_ROOT, 'frontend/src/utils/commentGrowth.js'))
  })

  it('F1 任一期缺值 ⇒ null（null / undefined / 空串都不算 0）', () => {
    const { commentGrowth } = mod
    expect(commentGrowth({ comments: 100, comments_202606: null }, '6m')).toBeNull()
    expect(commentGrowth({ comments: 100, comments_202606: '' }, '6m')).toBeNull()
    expect(commentGrowth({ comments: null, comments_202606: 10 }, '6m')).toBeNull()
    expect(commentGrowth({}, '6m')).toBeNull()
    expect(commentGrowth(null, '6m')).toBeNull()
    // 0 是真值：两期都为 0 ⇒ 增量 0（不是「无数据」）
    expect(commentGrowth({ comments: 0, comments_202606: 0 }, '6m')).toBe(0)
  })

  it('F2 6m 走 202606、1y 走 202512（⛔ 两个基期不能串）', () => {
    const { commentGrowth } = mod
    const row = { comments: 500, comments_202606: 400, comments_202512: 100 }
    expect(commentGrowth(row, '6m')).toBe(100)
    expect(commentGrowth(row, '1y')).toBe(400)
    // 默认参数 = 6 个月（模板里两列都是显式传参，但默认值也要对）
    expect(commentGrowth(row)).toBe(100)
  })

  it('F3 文案与配色：null ⇒ "-"/灰，正数带 +，0 与负数不带 +', () => {
    const { formatGrowth, growthColor } = mod
    expect(formatGrowth(null)).toBe('-')
    expect(formatGrowth(1234)).toBe('+1,234')
    expect(formatGrowth(0)).toBe('0')
    expect(formatGrowth(-350)).toBe('-350')
    expect(growthColor(null)).toBe('#909399')
    expect(growthColor(0)).toBe('#909399')
    expect(growthColor(-1)).toBe('#909399')
    expect(growthColor(1)).toBe('#2563eb')
  })

  it('F4 增长率 = 增量÷基期，且基期与增量同期（6m→202606 / 1y→202512）', () => {
    const { commentGrowthPct } = mod
    const row = { comments: 500, comments_202606: 400, comments_202512: 100 }
    expect(commentGrowthPct(row, '6m')).toBeCloseTo(25)      // (500-400)/400 = +25%
    expect(commentGrowthPct(row, '1y')).toBeCloseTo(400)     // (500-100)/100 = +400%
  })

  it('F5 基期缺失 / 为 0 ⇒ null（除零无意义，popup 只显示数值不显示百分比）', () => {
    const { commentGrowthPct } = mod
    expect(commentGrowthPct({ comments: 500, comments_202606: 0 }, '6m')).toBeNull()
    expect(commentGrowthPct({ comments: 500, comments_202606: null }, '6m')).toBeNull()
    expect(commentGrowthPct({ comments: null, comments_202606: 400 }, '6m')).toBeNull()
    expect(commentGrowthPct({}, '6m')).toBeNull()
    // 基期为 0 但增量为 0 也一样 null（0/0）
    expect(commentGrowthPct({ comments: 0, comments_202606: 0 }, '6m')).toBeNull()
  })

  it('F6 增长率文案：正数带 +、1 位小数；null ⇒ "-"', () => {
    const { formatGrowthPct } = mod
    expect(formatGrowthPct(25)).toBe('+25%')
    expect(formatGrowthPct(12.34)).toBe('+12.3%')
    expect(formatGrowthPct(-8.33)).toBe('-8.3%')
    expect(formatGrowthPct(0)).toBe('0%')
    expect(formatGrowthPct(null)).toBe('-')
  })
})
