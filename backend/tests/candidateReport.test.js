/**
 * 立项报告数据层守卫 —— v1.13.337（P1-5）
 *
 * 这份报告会**发给业主/老板看**，所以「不许编」比「好看」重要得多。
 * 本文件钉三件事：
 *   A. 几何判定正确（点位在不在商圈面里、不在时取最近的那个并给出距离）
 *   B. 缺数据要如实说缺（⛔ 不补 0 冒充有数据）
 *   C. 🔴 **报告里不许出现预测类表述**（`store_sales` 至今无真实数据，任何"预计营业额"都是编的）
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  pointInRing, pointInGeometry, distanceToRingM,
  pickDistrictForPoint, scoreToStars, buildReportModel, fmtM, radiusText
} from '../../frontend/src/utils/candidateReport.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/** 377：PDF 导出（A4 版式 / 分页 / 切页）已抽到 frontend/src/utils/exportPaperPdf.js ——
 *  立项报告与初步分析共用同一份。版式断言一律打在这个文件上。 */
const PDF_UTIL = read('frontend/src/utils/exportPaperPdf.js')

/** 🔴 v1.13.392：纸面从 CandidateReport.vue 抽成 components/ReportPaper.vue
 *  （应用内弹窗与免登录分享页共用）⇒ 纸内样式断言改读 PAPER，弹窗/取数/导出断言仍读 COMP。 */
const PAPER = read('frontend/src/components/ReportPaper.vue')

/** 正方形面：lng 121.50~121.52，lat 31.29~31.31 */
const square = {
  type: 'Polygon',
  coordinates: [[[121.50, 31.29], [121.52, 31.29], [121.52, 31.31], [121.50, 31.31], [121.50, 31.29]]]
}
/** 带洞的面：中间挖掉 121.505~121.515 / 31.295~31.305 */
const withHole = {
  type: 'Polygon',
  coordinates: [
    [[121.50, 31.29], [121.52, 31.29], [121.52, 31.31], [121.50, 31.31], [121.50, 31.29]],
    [[121.505, 31.295], [121.515, 31.295], [121.515, 31.305], [121.505, 31.305], [121.505, 31.295]]
  ]
}

const district = (name, geom, extra = {}) => ({
  name, geometry: geom, score: 74, population: 196440, work: 88000, visit: 12000,
  crowd: '商务主导', level: '核心级', resident: '', competitorCount: 3, myStoreCount: 1,
  income: { low: 10, midLow: 20, wellOff: 30, mid: 25, affluent: 10, rich: 5 },
  ...extra
})

describe('A. 点在面内的判定（含洞）', () => {
  it('环内 / 环外', () => {
    expect(pointInRing(121.51, 31.30, square.coordinates[0])).toBe(true)
    expect(pointInRing(121.60, 31.30, square.coordinates[0])).toBe(false)
  })

  it('Polygon 内含洞：洞里不算在面内', () => {
    expect(pointInGeometry(withHole, 121.51, 31.30)).toBe(false)
    expect(pointInGeometry(withHole, 121.502, 31.292)).toBe(true)
  })

  it('MultiPolygon：任一面命中即可', () => {
    const multi = { type: 'MultiPolygon', coordinates: [square.coordinates, [[[122.0, 31.0], [122.01, 31.0], [122.01, 31.01], [122.0, 31.01], [122.0, 31.0]]]] }
    expect(pointInGeometry(multi, 121.51, 31.30)).toBe(true)
    expect(pointInGeometry(multi, 122.005, 31.005)).toBe(true)
    expect(pointInGeometry(multi, 121.9, 31.3)).toBe(false)
  })

  it('点到环的距离是米级量级（0.01 度经度 ≈ 950m @31°N）', () => {
    const d = distanceToRingM(121.53, 31.30, square.coordinates[0])
    expect(d).toBeGreaterThan(800)
    expect(d).toBeLessThan(1100)
  })
})

describe('B. 取商圈：包含优先，否则取最近并给距离', () => {
  it('点在面内 ⇒ contained=true、distance=0', () => {
    const r = pickDistrictForPoint([district('五角场', square)], 31.30, 121.51)
    expect(r.contained).toBe(true)
    expect(r.distanceM).toBe(0)
    expect(r.district.name).toBe('五角场')
  })

  it('不在任何面内 ⇒ 取最近的一个，且 contained=false（⛔ 不许伪装成就落在这个商圈里）', () => {
    const far = district('人民广场', { type: 'Polygon', coordinates: [[[121.46, 31.22], [121.48, 31.22], [121.48, 31.24], [121.46, 31.24], [121.46, 31.22]]] })
    const r = pickDistrictForPoint([district('五角场', square), far], 31.40, 121.60)
    expect(r.contained).toBe(false)
    expect(r.distanceM).toBeGreaterThan(0)
    expect(r.district).toBeTruthy()
  })

  it('无商圈数据 ⇒ district=null（报告要如实说"未匹配"）', () => {
    expect(pickDistrictForPoint([], 31.3, 121.5).district).toBeNull()
    expect(pickDistrictForPoint(null, 31.3, 121.5).district).toBeNull()
  })

  it('评分转星级：74 → 3.5 星；100 → 5；脏值 → 0', () => {
    expect(scoreToStars(74)).toBe(3.5)
    expect(scoreToStars(100)).toBe(5)
    expect(scoreToStars(0)).toBe(0)
    expect(scoreToStars(null)).toBe(0)
  })

  it('米数显示：<1000 用 m，≥1000 用 km', () => {
    expect(fmtM(320)).toBe('320 m')
    expect(fmtM(1500)).toBe('1.5 km')
    expect(fmtM(null)).toBe('未知')
  })
})

describe('C. 报告模型：只陈述有出处的事实', () => {
  const cand = {
    name: '五角场万达 3F 中庭', brand: '食其家', city: '上海', district: '杨浦区',
    address: '邯郸路 600 号', latitude: 31.30, longitude: 121.51, radius: 1000,
    area: 120, rent: 45000, stage: '已勘踏'
  }

  it('有商圈时：商圈名/评分/竞争齐全，但人口**未取联通就为空**', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit)
    expect(m.district.name).toBe('五角场')
    expect(m.district.contained).toBe(true)
    // 🔴 v1.13.340：人口只认联通配额数据 —— 商圈面上的 population 不许回落到报告
    expect(m.population.hasPop).toBe(false)
    expect(m.population.population).toBeNull()
    const labels = m.facts.map((f) => f.label)
    // v1.13.421：无已购档时也写具体半径（回退候选评估半径 1km），⛔ 不再含糊地只说「半径内」
    expect(labels).toContain('半径 1km 内人口')
    expect(m.facts.find((f) => f.label === '半径 1km 内人口').value).toBe('未获取')
    expect(labels).toContain('商圈评分')
    expect(labels).toContain('租金水平')
    // 租金单价 = 45000 / 120 = 375.0
    expect(m.facts.find((f) => f.label === '租金水平').value).toBe('375.0 元/㎡/月')
  })

  it('同商圈已有自家门店 ⇒ 必须出一条自我蚕食风险', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit)
    expect(m.risks.join('|')).toMatch(/自我蚕食/)
  })

  it('🔴 无商圈时如实说"未匹配"，并明确人口/竞争不可用（⛔ 不补 0 冒充）', () => {
    const m = buildReportModel(cand, { district: null, contained: false, distanceM: null })
    expect(m.district).toBeNull()
    expect(m.facts.find((f) => f.label === '所在商圈').value).toBe('未匹配到商圈')
    expect(m.risks.join('|')).toMatch(/未匹配到商圈面/)
    expect(m.provenance.sample).toContain('无人口样本')
  })

  it('缺面积/租金 ⇒ 进风险清单，且不编租金单价', () => {
    const bare = { ...cand, area: null, rent: null }
    const m = buildReportModel(bare, { district: null })
    expect(m.facts.some((f) => f.label === '租金水平')).toBe(false)
    expect(m.risks.join('|')).toMatch(/面积未填写/)
    expect(m.risks.join('|')).toMatch(/月租金未填写/)
    expect(m.completeness).toContain('面积')
  })

  it('🔴🔴 报告里不许出现预测/营业额类表述（store_sales 无真实数据，任何预测都是编的）', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const text = JSON.stringify(buildReportModel(cand, hit))
    for (const bad of ['预计', '预测销售', '预计营业额', '日销', '月销', '翻台', '坪效预估']) {
      expect(text, `报告模型里出现了「${bad}」——无销售数据支撑，⛔ 不许写`).not.toContain(bad)
    }
  })

  it('🔴 期次不许编：没刷新过就是"未标注"，且不出现具体年月', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit)
    expect(m.provenance.period).toContain('未标注')
    expect(m.provenance.period).not.toMatch(/\d{4}\s*年\s*\d{1,2}\s*月/)
  })

  it('评分口径必须写明"是商圈面评分、非点位自身评分"', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit)
    // v1.13.421 改名：「商圈竞争评分」→「商圈评分」（它是商圈面综合分，不是"竞争"这一项的分）
    const scoreFact = m.facts.find((f) => f.label === '商圈评分')
    expect(scoreFact.note).toContain('非该点位自身评分')
  })

  // ── v1.13.346：竞品口径注记（三态）────────────────────────────
  //   「N 家竞品」是对外文档里最容易被引用的一句，必须说清数了哪些品牌。
  //   旧文案写死「计数含同业态全品牌」⇒ 一旦按品牌映射收窄，这句就成了假话。
  const hitFor = () => pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)

  it('C-新1 未指定自有品牌 ⇒ 注记必须写「未指定自有品牌」，且不再声称"全品牌"以外的口径', () => {
    // v1.13.421：口径注记挂在「半径内竞品」那条 fact 与其风险句上 ⇒ 需要一个竞品数才会出
    const m = buildReportModel({ ...cand, brand: '' }, hitFor(), { competitorInRadius: 1 })
    const t = m.risks.join('|')
    expect(t).toContain('未指定自有品牌')
    expect(t).not.toContain('已按品牌映射收窄')
  })

  it('C-新2 有品牌但后端没返回/未配置映射 ⇒ 注记写「未配置竞品映射」，仍是全量', () => {
    for (const bs of [null, { configured: false, brands: null }]) {
      const m = buildReportModel(cand, hitFor(), { brandScope: bs, competitorInRadius: 1 })
      expect(m.risks.join('|')).toContain('未配置竞品映射')
    }
  })

  it('C-新3 已配置映射且有集合 ⇒ 注记必须列出竞品品牌，⛔ 不许再说"含同业态全品牌"', () => {
    const m = buildReportModel(cand, hitFor(), {
      brandScope: { configured: true, brands: ['老乡鸡', '大米先生'] },
      competitorInRadius: 1
    })
    const t = m.risks.join('|')
    expect(t).toContain('已按品牌映射收窄')
    expect(t).toContain('老乡鸡')
    expect(t).toContain('大米先生')
    // 🔴 这是本批修复的核心：收窄后还写"含同业态全品牌"＝对客户撒谎
    expect(t).not.toContain('同业态全品牌')
  })

  it('C-新4 已配置但集合为空 ⇒ 注记说"集合为空"，⛔ 不许退化成全量口吻', () => {
    const m = buildReportModel(cand, hitFor(), {
      brandScope: { configured: true, brands: [] },
      competitorInRadius: 1
    })
    const t = m.risks.join('|')
    expect(t).toContain('已按品牌映射收窄')
    expect(t).toContain('集合为空')
    expect(t).not.toContain('全量统计')
  })

  it('C-新5 竞品数为 0 时，facts 里的注记同样要带口径（不能只在有竞品时才说清）', () => {
    const hit = pickDistrictForPoint(
      [district('五角场', square, { competitorCount: 0 })], cand.latitude, cand.longitude
    )
    // v1.13.421：竞品数改成「半径 X 内」实测（与商圈面无关）⇒ 由 competitorInRadius 传入
    const m = buildReportModel(cand, hit, {
      brandScope: { configured: true, brands: ['老乡鸡'] },
      competitorInRadius: 0
    })
    const f = m.facts.find((x) => x.label === '半径 1km 内竞品')
    expect(f).toBeTruthy()
    expect(f.note).toContain('已按品牌映射收窄')
  })
})

describe('D. 源码约束（报告组件不许自己另算一套）', () => {
  const COMP = read('frontend/src/components/CandidateReport.vue')
  const STRIPPED = COMP.replace(/<!--[\s\S]*?-->/g, '')

  it('组件只消费 utils/candidateReport.js，⛔ 不内联结论文案', () => {
    expect(COMP).toContain("from '@/utils/candidateReport.js'")
    expect(STRIPPED).not.toContain('自我蚕食')   // 这类判断只在 util 里
  })

  it('🔴 AI 建议默认关闭（wantAi 初值 false）—— 不勾就不花钱', () => {
    expect(STRIPPED).toMatch(/const wantAi = ref\(false\)/)
  })

  it('AI 建议必须过 VIP 门禁（⛔ 不就地写 role 判等）', () => {
    expect(COMP).toContain('userStore.isVipActive')
    expect(STRIPPED).not.toMatch(/role\s*===\s*['"]vip['"]/)
  })

  it('🔴 地图截图的返回类型要兼容（captureMapOnlyCanvas 返回 dataURL 字符串，不是 canvas）', () => {
    // 踩过：当成 canvas 用 res.toDataURL ⇒ undefined ⇒ 被 if 静默跳过 ⇒ 报告地图空白且无报错
    expect(COMP).toContain('captureMapOnlyCanvas')
    expect(COMP).toMatch(/typeof res === 'string'/)
    expect(COMP).toContain("typeof res.toDataURL === 'function'")
  })

  it('🔴 PDF 必须严格 A4 纵向（⛔ 不许回到按内容高度自定义纸张）', () => {
    expect(PDF_UTIL).toContain('A4_H = 297')
    expect(PDF_UTIL).toMatch(/format: \[A4_W, A4_H\]/)
    // 旧写法：按内容高度出纸 ⇒ 一张超长页
    expect(PDF_UTIL).not.toMatch(/format: \[imgWidth, imgHeight/)
    expect(PDF_UTIL).toMatch(/availH \/ rawH/)
  })

  it('🔴 缩放不下就分页，⛔ 不许一路缩到 4~5pt（业主 2026-11-09 定「含 AI 出两页」）', () => {
    // 可读阈值必须存在且为 0.72（低于此正文字号 ≈4~5pt）
    expect(PDF_UTIL).toMatch(/MIN_READABLE = 0\.72/)
    expect(PDF_UTIL).toContain('MIN_READABLE')
    // 必须真的有分页：addPage + 切点找空白行
    expect(PDF_UTIL).toContain('pdf.addPage')
    expect(PDF_UTIL).toContain('findCutY')
    // 分页必须走「均分缩放」，⛔ 不是把一张缩到很小的图查成 N 页
    expect(PDF_UTIL).toMatch(/\(rawH \/ pages\) \/ availH/)
    // 页数要有兜底上限（防止异常高度出几十页）
    expect(PDF_UTIL).toContain('MAX_PAGES')
  })

  it('🔴 地图图必须固定 height 才能用 object-fit（否则高度被压、宽度不变 ⇒ 圆变椭圆）', () => {
    // 2026-11-09 真机：半径 1km 的正圆在报告里显示成横向椭圆
    const m = PAPER.match(/\.rp-map img \{[^}]*\}/)
    expect(m).toBeTruthy()
    const rule = m[0]
    expect(rule).toContain('object-fit: cover')
    // 固定高度（不是 height:auto + max-height 那种假裁切）
    expect(rule).toMatch(/height:\s*\d+px/)
    expect(rule).not.toMatch(/height:\s*auto/)
    expect(rule).not.toContain('max-height')
  })


  // 🔴 v1.13.377：切页与导出逻辑抽到 utils/exportPaperPdf.js（初步分析报告共用同一份），
  //    所以下面两条断言的对象从组件改成那个 util —— 意图一字未变。

  it('🔴 切点候选必须是区块级（⛔ 不许把标题留在上页、正文翻到下页）', () => {
    expect(PDF_UTIL, '找不到共用导出 util').toBeTruthy()
    const fn = PDF_UTIL.slice(PDF_UTIL.indexOf('function collectCutCandidates'), PDF_UTIL.indexOf('function pickCutY'))
    expect(fn).toBeTruthy()
    const sel = fn.match(/querySelectorAll\('([^']+)'\)/)
    expect(sel).toBeTruthy()
    expect(sel[1]).toContain('.rp-sec')
    expect(sel[1]).toContain('.rp-table tr')
    expect(sel[1]).not.toContain('.rp-ai-body')
    // 调色板：DOM 边界优先于像素扫描
    expect(PDF_UTIL).toContain('pickCutY')
    expect(PDF_UTIL).toMatch(/cuts\.filter/)
    // 组件必须真的在用这个 util（抽了不用＝两份实现）
    expect(COMP).toMatch(/exportPaperPdf\(/)
    // 🔴 v1.13.392：纸面搬进 ReportPaper 后，传给导出函数的是**组件实例**的根 DOM
    //    （`paperRef.value` 是组件实例，html2canvas 只认 Element ⇒ 必须取 `$el`）。
    //    ⛔ 不许再回到「把实例直接丢进去」的写法 —— 那会在导出时静默报错。
    expect(COMP).toContain('paperRef.value?.$el')
  })

  it('导出走 html2canvas + jsPDF 动态 import（不把 pdf 库拖进首屏）', () => {
    expect(PDF_UTIL).toContain("await import('html2canvas')")
    expect(PDF_UTIL).toContain("await import('jspdf')")
    // ⛔ 组件里不许再静态 import 这两个库
    expect(COMP).not.toContain("from 'html2canvas'")
    expect(COMP).not.toContain("from 'jspdf'")
  })
})

/**
 * G. 🔴🔴 报告人口必须来自**联通按次配额**（v1.13.340，业主 2026-11-09 定）
 *
 * 原来人口取的是商圈边界面的属性（`居住/工作/到访` 三列）。业主否掉了：
 * 「人口数据不要用商圈边界面数据，原则上用收费的联通人口配额」。
 * 这里钉三件事：
 *   ① 没取到联通数据 ⇒ hasPop=false，**⛔ 不回落到商圈面的 population**
 *   ② 取到了 ⇒ 只用联通的值（哪怕商圈面另有数值）
 *   ③ 打开报告**不许**自动扣配额（只有用户点按钮才能 POST /smartsteps/population）
 */
describe('G. 人口只认联通配额，且与「我的门店」打通（点位+半径口径）', () => {
  const cand = {
    name: '五角场万达 3F 中庭', brand: '食其家', city: '上海', district: '杨浦区',
    address: '邯郸路 600 号', latitude: 31.30, longitude: 121.51, radius: 1000,
    area: 120, rent: 45000
  }
  const pop = {
    visit: 39073425, live: 399275, work: 335771, total: 410000,
    male: { live: 195000, work: 170000 }, female: { live: 204275, work: 165771 },
    ages: { live: [{ label: '19-24岁', value: 90000 }, { label: '25-29岁', value: 70000 }, { label: '30-34岁', value: 50000 }], work: [] },
    arpu: { live: [['50元以下', 5000], ['50-100元', 15000], ['100-150元', 9000], ['150-200元', 3000], ['200-250元', 1000], ['250元以上', 500]].map(([label, value]) => ({ label, value })), work: [] }
  }

  it('🔴 没取联通数据时，不许拿商圈面的 population 顶上去', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit)
    expect(m.population.hasPop).toBe(false)
    expect(m.population.population).toBeNull()
    expect(m.population.work).toBeNull()
    expect(m.population.visit).toBeNull()
    expect(JSON.stringify(m)).not.toContain('196440')
    expect(m.facts.find((f) => f.label === '半径 1km 内人口').value).toBe('未获取')
    expect(m.risks.join('|')).toMatch(/尚未获取联通人口数据/)
  })

  it('★ 取到联通数据 ⇒ 三项 + 期次 + **半径口径标签**', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit, { population: pop, popMonth: '202510', popRadius: 1000 })
    expect(m.population.hasPop).toBe(true)
    expect(m.population.population).toBe(399275)
    expect(m.population.popRadius).toBe(1000)
    expect(JSON.stringify(m)).not.toContain('196440')   // 商圈面那条仍未出现
    expect(m.provenance.period).toContain('202510')

    // 🔴 标签必须写清「半径」，⛔ 不许写「商圈居住人口」（那是另一套口径）
    const labels = m.facts.map((f) => f.label)
    // v1.13.421：居住/工作/到访合成**一行**（业主 2026-11-26），label 只剩一条
    const popFact = m.facts.find((f) => f.label === '半径 1km 内人口')
    expect(popFact, '缺「半径 1km 内人口」这一行').toBeTruthy()
    expect(popFact.value).toContain('居住')
    expect(popFact.value).toContain('工作')
    expect(popFact.value).toContain('到访')
    expect(popFact.value).toContain('人次')
    expect(labels).not.toContain('商圈居住人口')
    // 🔴 到访是**人次**这条不变量必须写在 note 里（合并版式不能把量纲说明弄丢）
    expect(popFact.note).toMatch(/人次|人数/)
  })

  it('半径文案：1km / 3km / 500m', () => {
    expect(radiusText(1000)).toBe('1km')
    expect(radiusText(3000)).toBe('3km')
    expect(radiusText(1500)).toBe('1.5km')
    expect(radiusText(500)).toBe('500m')
    expect(radiusText(null)).toBe('')
  })

  it('口径页脚必须把「人口=半径」与「评分=商圈面」分开写', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit, { population: pop, popMonth: '202510', popRadius: 3000 })
    expect(m.provenance.source).toContain('点位半径 3km')
    expect(m.provenance.source).toContain('商圈面基线')
    expect(m.provenance.sample).toMatch(/圆口径/)
    expect(m.provenance.sample).toMatch(/非商圈面口径/)
  })
})

describe('H. 打通「我的门店」已购数据（后端取数优先级）', () => {
  const SS = read('backend/src/routes/smartsteps.js')
  // v1.13.369：取数主流程从 /population 的 handler 抽成 fetchPointPopulation（报告与智能选址共用）。
  // 断言锚点随之改为「函数体」；不变量（复用优先于闸门 / 不要求同月 / 写两处 / 无数据不扣费）一字未改。
  const FN_START = SS.indexOf('export async function fetchPointPopulation')
  const FN_END = SS.indexOf("router.post('/population'", FN_START)
  const fetchBody = FN_START >= 0 ? SS.slice(FN_START, FN_END > FN_START ? FN_END : undefined) : ''

  it('🔴 顺序必须是 purchases → cache → 配额闸门（复用优先，⛔ 先拦配额）', () => {
    expect(FN_START).toBeGreaterThan(-1)
    const body = fetchBody
    const iP = body.indexOf('FROM purchases')
    const iC = body.indexOf('smartsteps_cache')
    const iG = body.indexOf('checkQuota(')
    expect(iP).toBeGreaterThan(-1)
    expect(iC).toBeGreaterThan(iP)
    // 🔴 闸门必须在**两个复用都试过之后**才出现 —— 提前一步就会把"能免费复用"的用户挡在门外
    expect(iG).toBeGreaterThan(iP)
    expect(iG).toBeGreaterThan(iC)
  })

  it('🔴 坐标容差 10m（业主 2026-11-09 定），SQL 只做矩形粗筛 + haversine 精判', () => {
    // 批次 373：容差常量与 `radiusIncludes` 抽到了零依赖的 utils/reuseKey.js
    // （智能选址的「已购点并入」要用同一份判据，且本模块在测试里会被整模块 mock）。
    // 断言改成「唯一定义 + 本模块引用它」，⛔ 不是放宽约束。
    const KEY = read('backend/src/utils/reuseKey.js')
    expect(KEY).toContain('REUSE_TOL_M = 10')
    expect(SS).toContain("from '../utils/reuseKey.js'")
    expect(SS).toContain('distMeters(')
    // 粗筛框必须存在（否则全表拉 transactions 太慢）
    expect(SS).toMatch(/center_lat BETWEEN \? AND \?/)
  })

  it('半径档位：后端单一来源；🔴 前端⛔ 不许再自己写死三档（v1.13.413）', () => {
    // 🔴 v1.13.379：档位收归 siteSelectConfig 单一来源（初步分析的「升级取数」要按同一组档位映射），
    //    路由改 import，⛔ 不许再写一份字面量 —— 两处各写一份，联通开新档时会「买得到 / 买不到」不一致。
    const CFG = read('backend/src/utils/siteSelectConfig.js')
    expect(CFG).toMatch(/UNICOM_REPORT_RADII = Object\.freeze\(\[1000, 3000, 5000\]\)/)
    expect(SS).toContain('UNICOM_REPORT_RADII')
    expect(SS).not.toMatch(/const REPORT_RADII = \[/)
    // 🔴 v1.13.413：立项报告的档位改为「用户实际买过的半径」。
    //    `REPORT_RADII` 只是 `/population`（智能选址等链路）自己的入参校验，⛔ 不再是报告的档位来源。
    //    ⇒ 前端那份字面量必须消失，否则会出现「报告只能选 1/3/5km、用户买的 1.5km 选不出来」。
    const comp = read('frontend/src/components/CandidateReport.vue')
    expect(comp, '前端又写死三档了').not.toMatch(/RADIUS_OPTIONS\s*=\s*\[/)
    expect(comp, '前端又长出「把半径归到最近一档」的逻辑').not.toContain('nearestRadius')
    expect(comp, '报告的档位必须来自已购接口').toContain('/api/candidates/purchased-population')
  })

  it('purchases.radius 存的是 JSON 字符串，必须解析后比对（⛔ 用 LIKE 会误命中）', () => {
    expect(SS).toContain('radiusIncludes')
    expect(SS).toContain('JSON.parse')
  })

  /**
   * 取 `needle` 之后那个 `if (...) { … }` 的大括号块（配平）。
   * v1.13.381 引入：缓存命中也要计费后，函数里出现**两处** `if (probeOnly)`，
   * 用 indexOf 切到 `// ── ③` 的老写法会把缓存分支后续的闸门也算进来（守卫假红）。
   */
  function ifBlockAt(text, needle) {
    const i = text.indexOf(needle)
    if (i < 0) return ''
    let depth = 0
    for (let k = text.indexOf('{', i); k < text.length; k++) {
      if (text[k] === '{') depth++
      else if (text[k] === '}') { depth--; if (depth === 0) return text.slice(i, k + 1) }
    }
    return ''
  }
  const stripLineComments = (s) => s.replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('🔴 probeOnly 必须只查复用 —— ⛔ 不碰闸门、不调上游', () => {
    // ① 缓存分支里的探测：只报「有数据可查」，⛔ 不许回 population
    const cacheProbe = stripLineComments(ifBlockAt(SS, 'if (probeOnly) {'))
    // v1.13.463：缓存分支拆成「自己的行（own-cache，0 扣费）」与「别人的行（cache，照扣）」
    // 两段探测，都是同一个承诺：只报有数据、不回数字。
    expect(cacheProbe).toMatch(/source: '(cache|own-cache)'/)
    expect(cacheProbe, '缓存探测回了数据就等于白拿').toContain('population: null')
    expect(cacheProbe).not.toContain('checkQuota')
    expect(cacheProbe).not.toContain('getData')

    // ② 外层（①② 都没命中）的探测返回：仍必须是 source:'none' 且不带数据
    const outer = stripLineComments(ifBlockAt(SS, 'if (probeOnly) {\n    return {\n      ok: true'))
      || stripLineComments(SS.slice(SS.lastIndexOf('if (probeOnly)'), SS.indexOf('// ── ③')))
    expect(outer).toContain("source: 'none'")
    expect(outer).toContain('population: null')
    expect(outer).not.toContain('checkQuota')
  })

  it('🔴 同账号复用不要求同月份（过期就重新收费＝坑用户），但必须回传期次；跨账号邻近复用（506）按同月', () => {
    const body = fetchBody
    expect(body).toContain('dataMonth: row.city_month')
    // v1.13.506：② 缓存段的「精确同坐标任意归属（anyRow）」改成「跨账号邻近复用 findNearbyReuse」——
    //   只匹配同月（cityMonth: targetMonth），回传的期次 = 这次命中的月份 targetMonth（来自 opts.cityMonth /
    //   路由 checkCityMonth 解析后的 month），⛔ 不许拿 new Date() 之类的「当前月」冒充缓存期次。
    expect(body).toContain('cityMonth: targetMonth')
    expect(body).toMatch(/dataMonth:\s*targetMonth/)
    expect(body).not.toContain('cacheMonth')
    expect(body).not.toMatch(/new Date\(\)[\s\S]{0,120}dataMonth/)
    // 查已购时（① 同账号路径）不许出现 city_month = ? 这种同月限制
    const purchaseQuery = body.slice(body.indexOf('FROM purchases') - 400, body.indexOf('FROM purchases'))
    expect(purchaseQuery).not.toMatch(/city_month\s*=\s*\?/)
  })

  it('取到数据必须同时写 purchases 与 cache（否则下次不能复用）', () => {
    const body = fetchBody
    // v1.13.381：扣费 + 落库抽成 chargeAndRecord（缓存命中与真调上游共用），
    // INSERT 语句因此移到函数外 —— 断言改成「全文件有 INSERT + 主流程真的调它」。
    expect(SS).toContain('INSERT INTO purchases')
    expect(body).toContain('chargeAndRecord(')
    expect(body).toContain('saveToCache')
  })

  it('上游成功但无数据 ⇒ 不扣费（与 /query 的空数据返还同口径）', () => {
    const body = fetchBody
    expect(body).toMatch(/联通未返回可用人口数据（本次未消耗配额）/)
  })
})

/**
 * I. 前端交互 —— 🔴 v1.13.413 起这一组整体换口径：
 *   报告**不再自己取数**（旧实现 `POST /api/smartsteps/population` 能自己花钱、
 *   且半径写死 1/3/5km）。现在只 `GET /api/candidates/purchased-population`（只读、0 消耗）。
 *   ⚠️ 换口径时**只删不适用的断言**，同时把新不变量补上（341 的教训）：
 *      「不可能花钱」这件事必须由**源码**层钉死，不能只靠"用户不会点"。
 */
describe('I. 前端交互（只读已购档 / 不可能花钱 / VIP 拦截）', () => {
  const COMP = read('frontend/src/components/CandidateReport.vue')
  /**
   * 🔴 「不许出现 X」这类断言必须打**剥掉注释后的源码**。
   *    v1.13.413 的注释里会写「旧实现 POST 了 /api/smartsteps/population」「不再有 watch(popRadius)」——
   *    那是说明文字，不是回退。拿原文断言会把**写清缘由的注释**判成违规，
   *    结果只能逼着后人把原因删掉（本文件前面 341 的教训同款）。
   */
  const stripComments = (s) => s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  const CODE = stripComments(COMP)

  it('🔴🔴 报告侧⛔ 不许出现任何取数/计费入口（这是「买过才能用」的硬护栏）', () => {
    for (const bad of ['/api/smartsteps/population', 'probeOnly', 'fetchPointPopulation', 'chargeAndRecord', 'checkQuota']) {
      expect(CODE, `报告页出现了 ${bad} ⇒ 报告可以自己花钱`).not.toContain(bad)
    }
    // 也不许再出现"获取人口数据"这种会诱导用户点付费的动作
    expect(CODE, '又长出「获取人口数据」按钮了').not.toContain('获取人口数据')
  })

  it('🔴 打开报告只拉「已购档」，且只发一次 GET', () => {
    const i = CODE.indexOf('async function onOpened')
    expect(i).toBeGreaterThan(-1)
    const body = CODE.slice(i, CODE.indexOf('async function renderMap', i))
    expect(body, 'onOpened 必须拉已购档').toContain('loadTiers')
    expect(body).not.toContain('fetchPopulation')

    const t = CODE.indexOf('async function loadTiers')
    expect(t).toBeGreaterThan(-1)
    const tBody = CODE.slice(t, CODE.indexOf('function pickNearestTier', t))
    // 必须只读、且是**一次**请求（多档要一次拿全，⛔ 按档循环发请求）
    expect(tBody).toContain("axios.get('/api/candidates/purchased-population'")
    expect(tBody).not.toContain('axios.post')
    expect((tBody.match(/axios\.get\(/g) || []).length).toBe(1)
  })

  it('🔴 人口数据必须派生自「当前选中档」，⛔ 退化成手工清空的 ref', () => {
    // 旧实现靠 `watch(popRadius)` 手工清空人口数据；现在 popData 是 computed（换档自动跟着变）。
    // 退回去就会重新出现「1km 的数字挂在 3km 标签下」这类 bug。
    expect(CODE).toMatch(/const popData = computed\(/)
    expect(CODE).toMatch(/const curTier = computed\(/)
    /**
     * ⚠️ v1.13.420 起允许出现 `watch(popRadius)`，但它**只能干一件事：重画位置示意图**。
     *   本批业主授权：「重画也按当前档只画圈」⇒ 切档必须重画地图，这需要一个 watch。
     *   🔴 判据不是"有没有 watch"，而是**它写不写人口数据**：
     *      里面出现 `popData.value = … / popMonth.value = … / tiers.value = …` ⇒ 就是手工清空回退。
     */
    const i = CODE.indexOf('watch(popRadius')
    if (i >= 0) {
      const end = CODE.indexOf('\n})', i)          // 行首的 `})` 才是这个 watch 的收尾（体内有 `})` 别用）
      const body = CODE.slice(i, end > i ? end : i + 800)
      expect(body, 'watch(popRadius) 里不许手工改人口数据').not.toMatch(/(popData|popMonth|curTier|tiers)\.value\s*=/)
      expect(body, 'watch(popRadius) 只该用来重画位置示意图').toContain('renderMap')
    }
  })

  it('⭐ 没有已购人口 ⇒ 不出纸、不给 PDF / 分享（护栏在模板上，不只靠入口拦截）', () => {
    expect(CODE).toContain(':disabled="!hasTiers || !model"')   // 分享
    expect(CODE).toContain(':disabled="!hasTiers"')             // 下载 PDF
    expect(COMP, '缺空态：没买过时用户不知道下一步该去哪').toContain('去「初步分析」购买联通人口')
    // 导出函数里也要兜一层（按钮 disabled 挡不住脚本/键盘触发）
    const e = CODE.indexOf('async function exportPdf')
    expect(CODE.slice(e, e + 400)).toContain('if (!hasTiers.value)')
  })

  it('配额引导文案不在报告里就地写联系方式（⛔ 硬编码手机号/邮箱）', () => {
    expect(CODE).not.toMatch(/138\s*1779\s*1741/)
    expect(CODE).not.toContain('jyo@youshi-tech.com')
  })

  it('AI 勾选必须拦住非 VIP 并给出申请路径（⛔ 不能只把 checkbox 禁用）', () => {
    expect(CODE).toContain('onWantAiChange')
    expect(CODE).toContain('VIP 专属')
    expect(CODE).toContain('/account')
    expect(CODE).not.toMatch(/:disabled="!isVip\s*\|\|/)
  })
})


/**
 * J. 341 收尾：改写 G/H/I 组时曾把 340 的两条守卫一起删掉 ⇒ 这里补回并钉死。
 *    ⚠️ 教训：换端点/换取数口径时，**只删「已不适用的」断言**，别把同文件里 unrelated 的守卫一起替换掉。
 */
describe('J. 341 收尾：守卫不许在改写中丢失', () => {
  const DS = read('backend/src/routes/districts.js')
  const COMP2 = read('frontend/src/components/CandidateReport.vue')

  it('🔴 商圈定位必须先归一化字段名（340 修的真 bug：换版城市刷新必 404）', () => {
    const i = DS.indexOf('function resolveBoundary')
    expect(i).toBeGreaterThan(-1)
    const body = DS.slice(i, i + 900)
    expect(body).toContain('normalizeDistrictProps')
    expect(body).not.toContain("(ft.properties || {})['名称']")
  })

  it('🔴 refresh 两条返回分支都要带完整 1001 人口', () => {
    const i = DS.indexOf("router.post('/refresh'")
    expect(i).toBeGreaterThan(-1)
    // v1.13.439：原先切固定 4000 字符窗口，本次在 refresh 里插了「写 purchases」的说明与语句
    //   ⇒ 第二个分支被挤出窗口（假红）。改为按**路由边界**切片，不会再因新增代码而失效。
    const j = DS.indexOf('router.', i + 10)
    const body = DS.slice(i, j > i ? j : i + 8000)
    expect((body.match(/population: parsePopulation1001\(/g) || []).length).toBeGreaterThanOrEqual(2)
  })

  it('⭐ radiusText 只有一份：组件必须 import，⛔ 不许本地再写一份（派生函数单一来源）', () => {
    expect(COMP2).toContain('buildReportModel, fmtM, radiusText')
    expect(COMP2).not.toMatch(/const radiusText\s*=/)
  })

  /**
   * 🔴 v1.13.413：G/J 两条老断言（「换半径要自动免费重探」+「探测要用序号防竞态」）
   *    随「报告不再取数」一起失效 —— 没有请求了，就没有竞态要防。
   *    ⚠️ 但它们守的**意图**（切档不许把上一档的数字留在页面上）仍然成立，
   *    只是实现从「重探 + 竞态序号」改成了「computed 派生」⇒ 断言改成钉这个。
   */
  it('🔴 换档不许残留上一档的数字（v1.13.413 起靠 computed，不再靠重探）', () => {
    expect(COMP2, '换档的数据来源必须是「当前选中档」的派生').toMatch(/const curTier = computed\(/)
    // 下拉必须绑已购档（`tiers`），⛔ 绑一个写死的档位数组
    expect(COMP2).toContain('v-for="t in tiers"')
    // 旧实现的两个标志物都不许回来：回来就意味着又走回"前端自己取数"的老路
    expect(COMP2).not.toContain('probePopulation')
    expect(COMP2).not.toContain('onRadiusChange')
  })
})


/**
 * K. v1.13.342：人口与商圈面**解耦**
 *
 * 337 首版把人口三项放在 `districtBlock` 里，而 `districtBlock` 只在匹配到商圈面时创建。
 * ⇒ 该城市没有商圈面数据（上海商圈面仅覆盖约 24% 陆域）时，即使花配额买到联通人口，
 *   报告纸面也**看不到人口**。340 换了数据源、341 换了半径口径，都没拆这个容器。
 * 这里钉死：人口是「点位 + 半径」口径，**与商圈面无关**，必须独立成块。
 */
describe('K. 人口与商圈面解耦（v1.13.342）', () => {
  const cand = {
    name: '五角场万达 3F 中庭', brand: '食其家', city: '上海', district: '杨浦区',
    address: '邯郸路 600 号', latitude: 31.30, longitude: 121.51, radius: 1000,
    area: 120, rent: 45000
  }
  const pop = {
    visit: 39073425, live: 399275, work: 335771, total: 410000,
    male: { live: 195000, work: 170000 }, female: { live: 204275, work: 165771 },
    ages: { live: [{ label: '19-24岁', value: 90000 }], work: [] },
    arpu: { live: [{ label: '50元以下', value: 5000 }], work: [] }
  }
  const noHit = { district: null, contained: false, distanceM: null }

  it('🔴🔴 无商圈面 + 有联通数据 ⇒ 人口照常出（本批次要修的真 bug）', () => {
    const m = buildReportModel(cand, noHit, { population: pop, popMonth: '202510', popRadius: 1000 })
    expect(m.district).toBeNull()
    expect(m.population.hasPop).toBe(true)
    expect(m.population.population).toBe(399275)
    expect(m.population.popRadius).toBe(1000)
    const labels = m.facts.map((f) => f.label)
    // v1.13.421：三条合成一行
    expect(labels).toContain('半径 1km 内人口')
    // ⛔ 不许再写「人口不可用」—— 人口明明已经取到了，那句话是撒谎
    expect(m.risks.join('|')).not.toMatch(/人口、竞争两项无数据支撑/)
    expect(m.provenance.source).toContain('点位半径 1km')
  })

  it('🔴 无商圈面 + 没取数 ⇒ 人口如实说「未获取」，但不许说「人口不可用」', () => {
    const m = buildReportModel(cand, noHit)
    expect(m.district).toBeNull()
    expect(m.population.hasPop).toBe(false)
    expect(m.facts.find((f) => f.label === '半径 1km 内人口').value).toBe('未获取')
    expect(m.facts.find((f) => f.label === '所在商圈').note).not.toContain('人口')
  })

  it('⭐ populationBlock 与 districtBlock 互不嵌套（运行时：商圈块里不许留人口字段）', () => {
    const hit = pickDistrictForPoint([district('五角场', square)], cand.latitude, cand.longitude)
    const m = buildReportModel(cand, hit, { population: pop, popRadius: 3000 })
    expect(m.population).toBeTruthy()
    expect(m.district).toBeTruthy()
    for (const k of ['hasPop', 'population', 'work', 'visit', 'popRadius', 'popMonth']) {
      expect(Object.prototype.hasOwnProperty.call(m.district, k), `districtBlock 不该含 ${k}`).toBe(false)
    }
  })

  it('🔴 provenance 不许再从 districtBlock 判人口（源码守卫）', () => {
    const SRC = read('frontend/src/utils/candidateReport.js')
    expect(SRC).not.toContain('districtBlock?.hasPop')
    expect(SRC).toContain('populationBlock.hasPop')
  })

  it('🔴 模板人口区必须是独立 .rp-sec，⛔ 不包在商圈画像块内', () => {
    // 392：纸面已抽到 ReportPaper.vue ⇒ 这段版式断言打在那里
    const tpl = PAPER.slice(0, PAPER.indexOf('<script setup>'))
    expect(tpl).toContain('class="rp-sec rp-pop"')
    expect(tpl).toContain('model.population.hasPop')
    // 商圈画像块里不许再渲染人口三项
    const dStart = tpl.indexOf('v-if="model.district" class="rp-sec"')
    const pStart = tpl.indexOf('<!-- 人口数据')
    expect(dStart).toBeGreaterThan(-1)
    expect(pStart).toBeGreaterThan(dStart)
    const dSec = tpl.slice(dStart, pStart)
    expect(dSec).not.toContain('model.district.hasPop')
    expect(dSec).not.toContain('内居住')
    expect(dSec).not.toContain('rp-pop-empty')
  })
})
