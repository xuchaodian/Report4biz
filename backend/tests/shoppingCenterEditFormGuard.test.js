/**
 * 购物中心编辑表单 —— 7 个新字段（v1.13.481）回归守卫
 *
 * 背景：479 只把 202612 期的 7 个新字段做进了「导入 / 列表列 / 详情抽屉」，
 * 编辑弹窗还是老 12 列。表现是管理员打开「编辑」看不到商圈/开业/面积/楼层/三期评论，
 * 改完也保存不掉（PUT 支持这 7 个字段，但前端 `{...form}` 里根本没有它们）。
 *
 * 这条守卫钉三件事：
 *   A. form 初值里必须有 7 个字段，且数值列缺值 = **null**（⛔ 0：0 会被读成「评论为零/面积为零」）
 *   B. handleEdit 必须把它们从 row 搬进 form（数值列走 ??，⛔ 用 `||` 会把 0 吃掉）
 *   C. 模板里三个历史评论字段各自有 form-item（共享一个 label 会让 3 个输入框只有 1 个可访问名）
 *
 * 另：`syncFiltersToStore` 筛出 0 条时必须传空数组 —— MapView 语义是
 *   「null = 未筛选 ⇒ 显示全部；[] = 0 条」，传 null 会让「筛不到」变成「全亮」。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')
const VIEW = 'frontend/src/views/ShoppingCenterView.vue'
const STORE = 'frontend/src/stores/shoppingCenterStore.js'

const NEW_FIELDS = ['trade_area', 'open_time', 'area_wan', 'floor',
  'comments_202606', 'comments_202512', 'comments_202506']

describe('shoppingCenterEditFormGuard：编辑弹窗 7 新字段', () => {
  const src = read(VIEW)
  // 只取 <script setup> 段，避免模板里的字符串误命中
  const scriptStart = src.indexOf('<script setup>')
  const script = src.slice(scriptStart, src.indexOf('</script>', scriptStart))
  const template = src.slice(0, scriptStart)

  it('A form 初值含 7 个新字段，数值列默认 null（⛔ 0）', () => {
    const i = script.indexOf('const form = reactive({')
    expect(i).toBeGreaterThan(-1)
    const block = script.slice(i, script.indexOf('})', i))
    for (const f of NEW_FIELDS) {
      expect(block).toContain(f + ':')
    }
    expect(block).toMatch(/area_wan:\s*null/)
    expect(block).toMatch(/comments_202606:\s*null/)
    expect(block).toMatch(/comments_202512:\s*null/)
    expect(block).toMatch(/comments_202506:\s*null/)
  })

  it('B handleEdit 从 row 取 7 个字段，数值列走 ??（⛔ || 会吃掉 0）', () => {
    const i = script.indexOf('const handleEdit = (row) =>')
    const j = script.indexOf('const handleSave', i)
    expect(i).toBeGreaterThan(-1)
    const body = script.slice(i, j)
    expect(body).toMatch(/trade_area:\s*row\.trade_area/)
    expect(body).toMatch(/open_time:\s*row\.open_time/)
    expect(body).toMatch(/floor:\s*row\.floor/)
    expect(body).toMatch(/area_wan:\s*row\.area_wan\s*\?\?/)
    expect(body).toMatch(/comments_202606:\s*row\.comments_202606\s*\?\?/)
    expect(body).toMatch(/comments_202512:\s*row\.comments_202512\s*\?\?/)
    expect(body).toMatch(/comments_202506:\s*row\.comments_202506\s*\?\?/)
    // 新增弹窗也要把这 7 个字段重置干净，否则「上一次编辑的商圈/面积」会串到新建里
    const add = script.slice(script.indexOf('const showAddDialog'), i)
    for (const f of NEW_FIELDS) expect(add).toContain(f + ':')
  })

  it('C 模板里 7 个字段各有控件；三期评论是「一个 form-item 包三格 + 每格 aria-label」', () => {
    for (const f of ['trade_area', 'open_time', 'area_wan', 'floor']) {
      expect(template).toMatch(new RegExp(`prop="${f}"`))
    }
    // 三期评论 ⛔ 不能用 3 个 span=8 的 el-form-item：标签列仍占 80px + 首列多一个 gutter 缩进，
    //   标签左缘与其它字段对不齐（v1.13.481 首版截图实测）。改成一个 form-item 内三格。
    expect(template).toMatch(/class="sc-trend-row"/)
    expect(template.match(/class="sc-trend-cell"/g) || []).toHaveLength(3)
    // 每格必须有独立 aria-label（一个 label 罩三个输入 = 两个输入没有可访问名）
    for (const label of ['2026年6月评论数', '2025年12月评论数', '2025年6月评论数']) {
      expect(template).toContain(`aria-label="${label}"`)
    }
    for (const f of NEW_FIELDS.filter(x => x.startsWith('comments_'))) {
      expect(template).toContain(`v-model="form.${f}"`)
    }
  })

  it('D 保存后必须刷新服务端分页表格（480 起表格不在 store 里）', () => {
    const i = script.indexOf('const handleSave = async () =>')
    const j = script.indexOf('const handleDelete', i)
    const body = script.slice(i, j)
    expect(body).toMatch(/loadShoppingCenterTable\(\)/)
    expect(body).toMatch(/fetchShoppingCenters\(true\)/)
  })

  it('E 筛出 0 条时 visibleIds 传空数组，⛔ 传 null（null = 显示全部）', () => {
    const i = script.indexOf('const syncFiltersToStore')
    const body = script.slice(i, script.indexOf('const rowGrowth', i))
    expect(body).toMatch(/setVisibleIds\(filteredIds\)/)
    expect(body).not.toMatch(/filteredIds\.length\s*>\s*0/)
  })

  it('F light 列注释与后端一致（17 列，含渲染依赖 icon_color/rank_info 与增量/面积三列）', () => {
    const store = read(STORE)
    expect(store).toContain('fields=light')
    expect(store).toMatch(/17 列/)
    expect(store).toContain('icon_color')
  })
})
