/**
 * 用户管理页布局守卫（v1.13.461）
 *
 * 两条都是「改回去也不会报错、但用户立刻能感觉到」的布局约束：
 *  ① 配额卡片等宽
 *     旧结构把三个操作按钮塞进 `.quota-cards` 当最后一个子项 ⇒ 卡片只能按内容宽度，
 *     总宽 1224 / 可用 1234（余 10px），想加宽就会顶掉按钮。
 *     现在 `.quota-row` 下并列两块：`.quota-cards`（flex:1 吃满剩余）+ `.header-tools`（固定宽）。
 *     🔴 谁把 `header-tools` 挪回 `.quota-cards` 里，卡片就又开始按内容宽 —— 必须红。
 *
 *  ② 用户列表表头固定
 *     Element Plus 的 el-table **只有拿到 height / max-height 才会**让表体内部滚动、
 *     表头留在原地；不给就整页滚，表头跟着滚走。
 *     🔴 谁把 `:max-height` 删了、或把它改成写死的 calc(100vh - N)，
 *        **几何上不会报错**，只是「提示条出现/卡片换行」时高度对不上 ⇒ 必须红。
 *
 * 另外钉住三条容易踩的实现细节：
 *  · 高度必须实测（clientHeight − 表格在上方内容里的偏移），且要加 scrollTop 换算；
 *  · 三个「会改变上方高度」的来源必须 watch（页签切换 / 两条提示条计数）；
 *  · ⛔ 不能用 ResizeObserver 观察后代 —— 设了 max-height 会改自身高度，自反馈死循环。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/UsersView.vue'), 'utf8')

/** 剥掉 HTML 注释与 JS/SCSS 注释 —— 否则「注释里写了这几个字」就能骗过断言 */
function stripComments(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const CLEAN = stripComments(SRC)
/** 模板段（第一个 <template> 到 <script setup> 之前） */
const TPL = CLEAN.slice(CLEAN.indexOf('<template>'), CLEAN.indexOf('<script setup>'))
/** script 段 */
const SCRIPT = CLEAN.slice(CLEAN.indexOf('<script setup>'), CLEAN.indexOf('</script>'))
/** style 段 */
const STYLE = CLEAN.slice(CLEAN.indexOf('<style'), CLEAN.indexOf('</style>'))

/** 取某个选择器之后的一段（SCSS 嵌套下无法简单按 } 截断，故按长度取样断言） */
function after(text, marker, len = 600) {
  const i = text.indexOf(marker)
  return i < 0 ? '' : text.slice(i, i + len)
}

describe('① 配额卡片等宽（按钮组必须与卡片并列，不得塞进 .quota-cards）', () => {
  it('模板里有独立的 .quota-row 包裹层', () => {
    expect(TPL).toContain('class="quota-row"')
  })

  it('🔴 .header-tools 在 .quota-cards 之外（consumed 卡关闭后必须先关掉 .quota-cards）', () => {
    const start = TPL.indexOf('class="quota-card consumed"')
    const end = TPL.indexOf('class="header-tools"')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const between = TPL.slice(start, end)
    // consumed 卡自身 </div> + .quota-cards 的 </div> ⇒ 至少两个闭合标签
    expect(between.match(/<\/div>/g) || []).toHaveLength(2)
  })

  it('.quota-cards 吃掉按钮以外的全部宽度（flex: 1 1 auto）', () => {
    expect(after(STYLE, '.quota-cards {', 300)).toMatch(/flex:\s*1\s+1\s+auto/)
  })

  it('.quota-card 等宽均分（flex: 1 1 0）且不许压到内容以下（min-width: max-content）', () => {
    const seg = after(STYLE, '.quota-card {', 500)
    expect(seg).toMatch(/flex:\s*1\s+1\s+0/)
    expect(seg).toMatch(/min-width:\s*max-content/)
  })

  it('五张卡片 class 齐全（少一张就不会等分，宽度立刻回到按内容）', () => {
    for (const k of ['total', 'remaining', 'api', 'pool', 'consumed']) {
      expect(TPL).toContain(`class="quota-card ${k}"`)
    }
  })

  it('.header-tools 不许被压缩（flex-shrink: 0），否则窄屏会把按钮文字挤换行', () => {
    expect(after(STYLE, '.header-tools {', 320)).toMatch(/flex-shrink:\s*0/)
  })
})

describe('② 用户列表表头固定（el-table 必须拿到 max-height）', () => {

  it('🔴 el-table 绑定 :max-height（EP 不给高度就不会内部滚动，表头跟着整页滚走）', () => {
    expect(TPL).toMatch(/<el-table[\s\S]{0,200}?:max-height="tableMaxHeight"/)
  })

  it('高度必须实测：可视高度 − 表格距内容顶部的偏移（⛔ 写死 calc(100vh - N)）', () => {
    const fn = after(SCRIPT, 'function recalcTableHeight()', 700)
    expect(fn).toContain('clientHeight')
    expect(fn).toContain('offsetTop')
    // + view.scrollTop：用户已滚动时也不会把偏移算成负数
    expect(fn).toMatch(/viewRect\.top\s*\+\s*view\.scrollTop/)
    // ⛔ 不允许把高度写死成 vh 表达式
    expect(fn).not.toContain('100vh')
  })

  it('屏幕很矮时留 320 下限（宁可整页滚，不把表格压成一条缝）', () => {
    expect(after(SCRIPT, 'function recalcTableHeight()', 700)).toMatch(/Math\.max\(320/)
  })

  it('🔴 三个「会改上方高度」的来源都要重算：页签切换 / 两条提示条计数', () => {
    const w = SCRIPT.match(/watch\(\s*\[([^\]]*)\][^)]*\)/)
    expect(w, '必须存在 watch([...], recalc)').not.toBeNull()
    for (const dep of ['activeTab', 'vipPendingCount', 'quotaPendingCount']) {
      expect(w[1]).toContain(dep)
    }
  })

  it('首帧后量一次 + 跟随窗口缩放，且卸载时移除监听（防泄漏）', () => {
    expect(SCRIPT).toMatch(/addEventListener\('resize',\s*recalcTableHeight\)/)
    expect(SCRIPT).toMatch(/removeEventListener\('resize',\s*recalcTableHeight\)/)
    expect(SCRIPT).toMatch(/await nextTick\(\)\s*\n\s*recalcTableHeight\(\)/)
  })

  it('⛔ 不许用 ResizeObserver 观察后代（设 max-height 会改自身高度 ⇒ 自反馈死循环）', () => {
    expect(SCRIPT).not.toContain('ResizeObserver')
  })
})

describe('③ 长文本列单行省略（邮箱 / 公司用 EP 原生 show-overflow-tooltip）', () => {
  /** 按 prop 取某一列的标签（不依赖属性顺序） */
  const col = (prop) => (TPL.match(/<el-table-column[^>]*>/g) || []).find((t) => t.includes(`prop="${prop}"`))

  it('两列都存在（⛔ 改名/删除后下面的断言会误绿）', () => {
    expect(col('email'), '找不到 prop="email" 的 el-table-column').toBeTruthy()
    expect(col('company'), '找不到 prop="company" 的 el-table-column').toBeTruthy()
  })

  it('🔴 邮箱列必须带 show-overflow-tooltip（否则长邮箱折两行、行高参差）', () => {
    expect(col('email')).toContain('show-overflow-tooltip')
  })

  it('🔴 公司列同样要带（真实公司名「泉膳（中国）投资有限公司」在 150px 下会折两行）', () => {
    expect(col('company')).toContain('show-overflow-tooltip')
  })

  it('⛔ 公司列的排序能力不许被省略属性顶掉（sortable + sort-method 必须还在）', () => {
    expect(col('company')).toContain('sortable')
    expect(col('company')).toContain(':sort-method="sortByCompany"')
  })

  it('两列仍用 min-width（⛔ 改成固定 width：窄屏不参与分配，还会挤别的列）', () => {
    // v1.13.510：公司列 150→230（长公司名可直读），邮箱 200→170（仍单行省略 + 悬停看全）
    for (const [prop, w] of [['email', '170'], ['company', '230']]) {
      const t = col(prop)
      expect(t).toContain(`min-width="${w}"`)
      // 注意 min-width 含 "width=" 子串 ⇒ 必须带前置空白才算固定宽
      expect(t).not.toMatch(/(?:^|\s)width="/)
    }
  })

  it('⛔ 不许手写 .cell 的 nowrap/ellipsis 覆盖（会串到全表，含带 el-tag 的用户名/角色列）', () => {
    expect(STYLE).not.toMatch(/\.cell\b/)
  })
})
