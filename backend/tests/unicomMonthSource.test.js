/**
 * 联通账期（cityMonth）唯一来源 —— v1.13.457
 *
 * ── 这批修的是什么（业主 2026-12-05 报「11 月会不会出现在系统里」引出的）──
 * 前端买数据时会调 `getCityMonth` 拿实测月（只有 2026-09/2026-10），但**后端**有两处
 * 各自写「当前月 − 1」：
 *   · `districts.js::getLatestCityMonth()` → 商圈洞察「刷新最新数据」
 *   · `smartsteps.js::latestMonthLocal()`  → 智能选址不选账期时的精算兜底
 * 2026-12 起两者恒为 202611（上游无此月）⇒ 刷新永远「暂无数据」、精算整轮跑空。
 *
 * 本文件两段：
 *   ① A 段 —— 行为测试（真跑 util，fetch 全 mock）：空值补最新、列表内放行、
 *      列表外拒绝、探测失败 fail-open、6h 缓存只探一次；
 *   ② B 段 —— 源码守卫：三处调用点不许再出现日历推算，且校验位置必须在
 *      「缓存 / 配额 / 粗排 / 精算」之前（否则会白跑一趟上游）。
 *
 * 🔴 fetch 一律 mock：`getCityMonth` 虽然免费，但**测试不该碰外网**（CI 会挂）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8')

// 🔴 必须在 import util 之前给 Key：config.js 只在 process.env 没有该键时才去读 .env
//    （本地开发库没有 .env，不设的话 util 会走「未配置」短路，行为用例全测不到）
process.env.SMARTSTEPS_API_KEY = 'test-key-' + 'k'.repeat(58)

const monthUtil = await import('../src/utils/unicomMonth.js')

const MONTHS_RAW = ['2026-09', '2026-10']

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body)
  }
}

/** 正常上游：token 200 + 月份 200 */
function mockOkFetch() {
  const fn = vi.fn(async (url) => {
    if (String(url).includes('getAuthorization')) return jsonResponse({ code: 200, data: 'tok-xxx' })
    if (String(url).includes('getCityMonth')) return jsonResponse({ code: 200, data: MONTHS_RAW })
    throw new Error('unexpected url: ' + url)
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

beforeEach(() => {
  monthUtil.__resetUnicomMonthCache()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// ── A. util 行为 ──────────────────────────────────────────────────────────
describe('A. 月份归一化与日历兜底', () => {
  it('A1 `2026-10` / `202610` 都归一成 202610，非法返回 null', () => {
    expect(monthUtil.normalizeCityMonth('2026-10')).toBe('202610')
    expect(monthUtil.normalizeCityMonth('202610')).toBe('202610')
    expect(monthUtil.normalizeCityMonth('2026-1')).toBe('202601')
    expect(monthUtil.normalizeCityMonth('2026-13')).toBeNull()
    expect(monthUtil.normalizeCityMonth('2026-00')).toBeNull()
    expect(monthUtil.normalizeCityMonth('')).toBeNull()
    expect(monthUtil.normalizeCityMonth(null)).toBeNull()
  })

  it('A2 标签 `202610` → 「2026年10月」', () => {
    expect(monthUtil.cityMonthLabel('202610')).toBe('2026年10月')
    expect(monthUtil.cityMonthLabel('bad')).toBe('')
  })

  it('A3 日历兜底 = 当前月 − 2（跨年也对，且⛔ 不是 −1）', () => {
    expect(monthUtil.calendarFallbackMonth(new Date('2026-12-05T10:00:00'))).toBe('202610')
    expect(monthUtil.calendarFallbackMonth(new Date('2026-02-15T10:00:00'))).toBe('202512')
    expect(monthUtil.calendarFallbackMonth(new Date('2026-01-15T10:00:00'))).toBe('202511')
  })
})

describe('B. 探测 + 缓存（getCityMonth）', () => {
  it('B1 探测成功 ⇒ 最新在前，且 `cached=false`', async () => {
    mockOkFetch()
    const r = await monthUtil.fetchCityMonths()
    expect(r.ok).toBe(true)
    expect(r.months.map((m) => m.value)).toEqual(['202610', '202609'])
    expect(r.months[0].label).toBe('2026年10月')
    expect(r.cached).toBe(false)
  })

  it('B2 6 小时内只探一次（第二次 cached=true，且不再打外网）', async () => {
    const spy = mockOkFetch()
    await monthUtil.fetchCityMonths()
    const callsAfterFirst = spy.mock.calls.length
    const r = await monthUtil.fetchCityMonths()
    expect(r.cached).toBe(true)
    expect(spy.mock.calls.length).toBe(callsAfterFirst)
  })

  it('B3 force=true 必须绕过缓存重探', async () => {
    const spy = mockOkFetch()
    await monthUtil.fetchCityMonths()
    const before = spy.mock.calls.length
    await monthUtil.fetchCityMonths({ force: true })
    expect(spy.mock.calls.length).toBeGreaterThan(before)
  })

  it('B4 resolveLatestCityMonth 取最新月；上游失败回落「当前月 − 2」', async () => {
    mockOkFetch()
    expect(await monthUtil.resolveLatestCityMonth()).toBe('202610')

    monthUtil.__resetUnicomMonthCache()
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ message: 'boom' }, 500)))
    expect(await monthUtil.resolveLatestCityMonth()).toBe(monthUtil.calendarFallbackMonth())
  })
})

describe('C. checkCityMonth 四态', () => {
  it('C1 传空 ⇒ 补最新实测月（「默认最新可用」才不是空话）', async () => {
    mockOkFetch()
    const r = await monthUtil.checkCityMonth('')
    expect(r.ok).toBe(true)
    expect(r.month).toBe('202610')
    expect(r.probe).toBe('ok')
  })

  it('C2 传列表内的月 ⇒ 原样放行', async () => {
    mockOkFetch()
    const r = await monthUtil.checkCityMonth('202609')
    expect(r.ok).toBe(true)
    expect(r.month).toBe('202609')
  })

  it('C3 传上游没出数的 202611 ⇒ 拒绝，并列出可选月', async () => {
    mockOkFetch()
    const r = await monthUtil.checkCityMonth('202611')
    expect(r.ok).toBe(false)
    expect(r.message).toContain('2026年10月')
    expect(r.message).toContain('2026年9月')
    expect(r.months.map((m) => m.value)).toEqual(['202610', '202609'])
  })

  it('C4 探测失败 ⇒ fail-open 放行（⛔ 不能因免费探测挂了挡死付费功能）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ message: 'down' }, 500)))
    const r = await monthUtil.checkCityMonth('202611')
    expect(r.ok).toBe(true)
    expect(r.month).toBe('202611')
    expect(r.probe).toBe('failed')

    const r2 = await monthUtil.checkCityMonth('')
    expect(r2.ok).toBe(true)
    expect(r2.month).toBe(monthUtil.calendarFallbackMonth())
  })
})

// ── D. 源码守卫 ───────────────────────────────────────────────────────────
function slice(src, startMark, endMark) {
  const i = src.indexOf(startMark)
  if (i < 0) return ''
  const j = src.indexOf(endMark, i + startMark.length)
  return src.slice(i, j < 0 ? src.length : j)
}

const SMARTSTEPS = SRC('src/routes/smartsteps.js')
const DISTRICTS = SRC('src/routes/districts.js')
const SITE_SELECT = SRC('src/routes/site-select.js')
const MONTH_UTIL = SRC('src/utils/unicomMonth.js')

describe('D. 三处调用点必须走唯一口径（⛔ 日历推算做主路径）', () => {
  it('D1 districts.js：旧的 getLatestCityMonth 已删除，/refresh 先 await resolveLatestCityMonth 再 resolveBoundary', () => {
    expect(DISTRICTS).not.toContain('function getLatestCityMonth')
    const refresh = slice(DISTRICTS, "router.post('/refresh'", '/** 城市分级')
    expect(refresh.length).toBeGreaterThan(300)
    const iMonth = refresh.indexOf('await resolveLatestCityMonth()')
    const iBound = refresh.indexOf('resolveBoundary(db, city, name, res, cityMonth)')
    expect(iMonth).toBeGreaterThan(-1)
    expect(iBound).toBeGreaterThan(iMonth)
    // ⛔ 不许再出现「当月减一」的写法
    expect(refresh).not.toMatch(/month\s*-=\s*1/)
  })

  it('D2 smartsteps.js：latestMonthLocal 已删除，兜底只留一处 await resolveLatestCityMonth()（v1.13.506 起）', () => {
    expect(SMARTSTEPS).not.toContain('latestMonthLocal')
    // v1.13.506：fetchPointPopulation ② 缓存段改为「跨账号邻近复用 findNearbyReuse」（只认同月，
    //   账期由调用方/路由 checkCityMonth 传入）；原先缓存分支里的 `cacheMonth || await resolveLatestCityMonth()`
    //   随 anyRow 一起删除 ⇒ 全文件只剩 ③ 直取上游前的一处兜底。⛔ 不许再长出第二套「最新月」推算。
    expect(SMARTSTEPS.match(/await resolveLatestCityMonth\(\)/g)?.length).toBe(1)
  })

  it('D3 smartsteps /query：账期闸在 findCache 之前（且早于配额）', () => {
    const q = slice(SMARTSTEPS, "router.post('/query'", "router.post('/convert'")
    expect(q.length).toBeGreaterThan(500)
    const iCheck = q.indexOf('await checkCityMonth(cityMonth)')
    const iCache = q.indexOf('const ownCache = findCacheRow(')
    const iQuota = q.indexOf('checkQuota(db, req.user?.id')
    expect(iCheck).toBeGreaterThan(-1)
    expect(iCache).toBeGreaterThan(iCheck)
    expect(iQuota).toBeGreaterThan(iCheck)
  })

  it('D4 /query 取数、写缓存、写履历必须用同一个 effectiveMonth（口径不能分叉）', () => {
    const q = slice(SMARTSTEPS, "router.post('/query'", "router.post('/convert'")
    // v1.13.526：历史月会覆盖 effectiveMonth（let），但仍必须源自 monthCheck.month 且全局同一变量
    expect(q).toMatch(/(const|let) effectiveMonth = monthCheck\.month/)
    expect(q).toContain('cityMonth: effectiveMonth')
    // v1.13.529：服务码按「历史月裁剪后的集合 / 实时月原请求」传参，但月份仍统一 effectiveMonth
    expect(q).toMatch(/findCacheRow\(db, centerLng, centerLat, radius, effectiveMonth,\s*historyMonth \? historyServices : services, me\)/)
    expect(q).toMatch(/saveToCache\(db, centerLng, centerLat, radius, effectiveMonth,\s*historyMonth \? historyServices : services, result, me, purchaseId\)/)
    // 落库那一列也必须是 effectiveMonth（`cityMonth || ''` 是旧写法）
    expect(q).not.toContain("cityMonth || ''")
  })

  it('D5 smartsteps /population 与 site-select /rank 也过同一道闸', () => {
    const pop = slice(SMARTSTEPS, "router.post('/population'", 'export default router')
    expect(pop).toContain('await checkCityMonth(body.cityMonth)')
    const popCheck = pop.indexOf('await checkCityMonth(body.cityMonth)')
    expect(pop.indexOf('fetchPointPopulation(')).toBeGreaterThan(popCheck)

    const rank = slice(SITE_SELECT, "router.post('/rank'", "export default router")
    expect(rank.length).toBeGreaterThan(500)
    const iCheck = rank.indexOf('await checkCityMonth(p.cityMonth)')
    const iCoarse = rank.indexOf('runCoarse(db, user, p)')
    expect(iCheck).toBeGreaterThan(-1)
    expect(iCoarse).toBeGreaterThan(iCheck)
    // 空账期必须被补成实测最新月，否则「默认最新可用」是假文案
    expect(rank).toContain('p.cityMonth = monthCheck.month')
  })

  it('D6 util 自身：6h 缓存、兜底 −2、⛔ 不碰库/配额', () => {
    expect(MONTH_UTIL).toMatch(/MONTH_TTL_MS\s*=\s*6\s*\*\s*60\s*\*\s*60\s*\*\s*1000/)
    expect(MONTH_UTIL).toMatch(/month\s*=\s*now\.getMonth\(\)\s*\+\s*1\s*-\s*2/)
    // 反向断言：这个模块只该做「问月份」，任何计费/落库语义都不许进来
    expect(MONTH_UTIL).not.toContain('getDb')
    expect(MONTH_UTIL).not.toContain('checkQuota')
    expect(MONTH_UTIL).not.toContain('admin_quota')
    expect(MONTH_UTIL).not.toContain('getData')
  })
})

// ── E. 探测健壮性（v1.13.509）─────────────────────────────────────────────
// 背景：508 生产探针 10.6s = 联通 getToken/getCityMonth 建连 10s 硬超时（undici connect timeout）
//   + 失败不缓存 ⇒ 每个请求各等 10s。修法：单跳 3s 短超时 + 失败负缓存 30s + 过期旧列表兜底。
describe('E. 探测健壮性（v1.13.509）：3s 短超时 + 30s 负缓存 + 过期旧值兜底', () => {
  const failFetch = () => vi.fn(async () => { throw new TypeError('fetch failed') })

  it('E1 探测走 3s 短超时（⛔ 不再是 15s / undici 10s 建连）', async () => {
    const spyT = vi.spyOn(AbortSignal, 'timeout')
    mockOkFetch()
    await monthUtil.fetchCityMonths()
    expect(spyT).toHaveBeenCalled()
    expect(spyT.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(spyT.mock.calls.every(([ms]) => ms === 3000)).toBe(true)
    spyT.mockRestore()
  })

  it('E2 探测失败后 30s 内负缓存：后续请求⛔不再打外网（也不让每个请求各等一次）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const spy = failFetch()
    vi.stubGlobal('fetch', spy)
    const r1 = await monthUtil.fetchCityMonths()
    expect(r1.ok).toBe(false)
    expect(spy).toHaveBeenCalledTimes(1)
    const r2 = await monthUtil.fetchCityMonths()
    expect(r2.ok).toBe(false)
    expect(spy).toHaveBeenCalledTimes(1) // 负缓存命中，没再试
    const c = await monthUtil.checkCityMonth('202610')
    expect(c.ok).toBe(true) // fail-open 保持不变
    expect(c.probe).toBe('failed')
    expect(c.month).toBe('202610')
    expect(spy).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('E3 负缓存 30s 到期后自动重试；成功即清除失败标记', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let t = 1_000_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => t)
    let calls = 0
    const spy = vi.fn(async (url) => {
      calls += 1
      if (calls === 1) throw new TypeError('fetch failed')
      if (String(url).includes('getAuthorization')) return jsonResponse({ code: 200, data: 'tok' })
      return jsonResponse({ code: 200, data: MONTHS_RAW })
    })
    vi.stubGlobal('fetch', spy)
    expect((await monthUtil.fetchCityMonths()).ok).toBe(false)
    t += 29_000
    expect((await monthUtil.fetchCityMonths()).ok).toBe(false)
    expect(spy).toHaveBeenCalledTimes(1) // 29s 还在负缓存里
    t += 2_000 // 31s
    const r = await monthUtil.fetchCityMonths()
    expect(r.ok).toBe(true)
    expect(r.cached).toBe(false)
    expect(spy).toHaveBeenCalledTimes(3) // 重试：getAuthorization + getCityMonth
    const r2 = await monthUtil.fetchCityMonths()
    expect(r2.cached).toBe(true) // 已回正常 6h 缓存
    nowSpy.mockRestore()
    warn.mockRestore()
  })

  it('E4 stale-on-error：缓存过期后探测失败 ⇒ 用旧月份列表继续校验；⛔ 不放行上游没有的月', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let t = 1_000_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => t)
    mockOkFetch()
    await monthUtil.fetchCityMonths() // 填缓存 202610/202609
    t += 7 * 60 * 60 * 1000 // 超过 6h ⇒ 缓存过期
    const spy = failFetch()
    vi.stubGlobal('fetch', spy)
    const r = await monthUtil.fetchCityMonths()
    expect(r.ok).toBe(true)
    expect(r.stale).toBe(true)
    expect(r.months.map((m) => m.value)).toEqual(['202610', '202609'])
    expect(spy).toHaveBeenCalledTimes(1)
    // 旧列表继续当校验器：有 ⇒ 放行（probe:failed 如实标）
    const c1 = await monthUtil.checkCityMonth('202609')
    expect(c1.ok).toBe(true)
    expect(c1.probe).toBe('failed')
    // ⛔ 不许因为兜底就放行旧列表里没有的月
    const c2 = await monthUtil.checkCityMonth('202611')
    expect(c2.ok).toBe(false)
    expect(c2.message).toContain('2026年10月')
    expect(spy).toHaveBeenCalledTimes(1) // 30s 负缓存内不重试
    nowSpy.mockRestore()
    warn.mockRestore()
  })

  it('E5 force=true 可绕过负缓存（排查用）；成功后恢复探活', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const spy = vi.fn(async (url) => {
      if (spy.mock.calls.length === 1) throw new TypeError('fetch failed')
      if (String(url).includes('getAuthorization')) return jsonResponse({ code: 200, data: 'tok' })
      return jsonResponse({ code: 200, data: MONTHS_RAW })
    })
    vi.stubGlobal('fetch', spy)
    expect((await monthUtil.fetchCityMonths()).ok).toBe(false)
    const r = await monthUtil.fetchCityMonths({ force: true })
    expect(r.ok).toBe(true)
    expect(r.cached).toBe(false)
    warn.mockRestore()
  })

  it('E6 源码守卫：3s 短超时替代 15s、30s 负缓存、stale 兜底都在', () => {
    expect(MONTH_UTIL).not.toContain('DEFAULT_HTTP_TIMEOUT_MS')
    expect(MONTH_UTIL).toMatch(/MONTH_PROBE_TIMEOUT_MS\s*=\s*3000/)
    expect(MONTH_UTIL).toMatch(/MONTH_FAIL_BACKOFF_MS\s*=\s*30\s*\*\s*1000/)
    expect((MONTH_UTIL.match(/MONTH_PROBE_TIMEOUT_MS/g) || []).length).toBeGreaterThanOrEqual(4)
    expect(MONTH_UTIL).toContain('stale: true')
    expect(MONTH_UTIL).toContain('now - monthFailAt < MONTH_FAIL_BACKOFF_MS')
  })
})
