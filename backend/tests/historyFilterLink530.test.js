/**
 * 购买履历 城市 / 区县 筛选联动 + 手输守卫（v1.13.530）
 *
 * 业主 2026-12-27 反馈：
 *   ① 购买履历里「区县」筛选未与「城市」联动（选了城市，区县下拉仍是全库所有区县）；
 *   ② 城市、区县筛选希望也能手动输入（例如只打「上海」「闵行」）。
 *
 * 被测保证：
 *   A. 两个下拉均可 filterable + allow-create（可手输），change 分别走联动/普通 handler
 *   B. districtOptions 随 filterCity 收窄（按同一匹配口径过滤行）
 *   C. 匹配口径：命中已有候选名称 ⇒ 精确；否则包含（大小写不敏感）——与购物中心 v1.13.485 同套路
 *   D. 换城市后原区县若在新城市下无匹配行则清空；旧 `!==` 精确比较已移除
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const FILE = 'frontend/src/views/MyAccountView.vue'
const SRC = fs.readFileSync(path.join(REPO_ROOT, FILE), 'utf8')
const template = SRC.slice(0, SRC.indexOf('<script setup>'))
const script = SRC.slice(SRC.indexOf('<script setup>'), SRC.indexOf('</script>'))

describe('A. 购买履历城市/区县下拉可手输', () => {
  it('A1 城市下拉带 filterable + allow-create + default-first-option + clearable，change 走联动 handler', () => {
    const block = template.slice(template.indexOf('v-model="filterCity"'), template.indexOf('v-model="filterDistrict"'))
    expect(block).toContain('filterable')
    expect(block).toContain('allow-create')
    expect(block).toContain('default-first-option')
    expect(block).toContain('clearable')
    expect(block).toContain('@change="handleCityFilterChange"')
    expect(block).toContain('placeholder="城市（可输入）"')
  })

  it('A2 区县下拉带 filterable + allow-create + default-first-option + clearable，change 走 handleFilterChange', () => {
    const start = template.indexOf('v-model="filterDistrict"')
    const block = template.slice(start, template.indexOf('v-model="filterRadius"'))
    expect(block).toContain('filterable')
    expect(block).toContain('allow-create')
    expect(block).toContain('default-first-option')
    expect(block).toContain('clearable')
    expect(block).toContain('@change="handleFilterChange"')
    expect(block).toContain('placeholder="区县（可输入）"')
    // 选项仍来自 districtOptions（联动后的候选）
    expect(block).toContain('v-for="d in districtOptions"')
  })
})

describe('B. 区县选项随城市联动', () => {
  it('B1 districtOptions 按 filterCity 过滤行后再取 district 去重', () => {
    const i = script.indexOf('const districtOptions = computed')
    const block = script.slice(i, script.indexOf('const radiusOptions = computed', i))
    expect(block).toMatch(/filterCity\.value/)
    expect(block).toMatch(/historyList\.value\.filter\(/)
    expect(block).toMatch(/matchOptionFilter\(h\.city,\s*filterCity\.value,\s*cityOptions\.value\)/)
    expect(block).toMatch(/new Set\(rows\.map\(h => h\.district\)/)
  })

  it('B2 换城市 handler 存在，且原区县无匹配行时清空 filterDistrict', () => {
    const i = script.indexOf('const handleCityFilterChange')
    expect(i).toBeGreaterThan(-1)
    const block = script.slice(i, i + 600)
    expect(block).toMatch(/const stillValid = historyList\.value\.some/)
    expect(block).toMatch(/matchOptionFilter\(h\.city,\s*filterCity\.value/)
    expect(block).toMatch(/matchOptionFilter\(h\.district,\s*d,\s*districtOptions\.value\)/)
    expect(block).toMatch(/if \(!stillValid\) filterDistrict\.value = ''/)
    expect(block).toContain('handleFilterChange()')
  })
})

describe('C. 匹配口径：已有名称精确，否则包含；旧精确比较已移除', () => {
  it('C1 matchOptionFilter 实现包含精确优先 + includes 兜底', () => {
    const i = script.indexOf('const matchOptionFilter')
    expect(i).toBeGreaterThan(-1)
    const block = script.slice(i, script.indexOf('const districtOptions = computed', i))
    expect(block).toMatch(/const q = String\(query \?\? ''\)\.trim\(\)/)
    expect(block).toMatch(/const v = String\(value \?\? ''\)\.trim\(\)/)
    expect(block).toMatch(/exact = \(options \|\| \[\]\)\.some\(o => String\(o\)\.trim\(\) === q\)/)
    expect(block).toMatch(/return exact \? v === q : v\.toLowerCase\(\)\.includes\(q\.toLowerCase\(\)\)/)
  })

  it('C2 filteredHistoryList 的城市/区县改用 matchOptionFilter，不再用 `!==` 精确比较', () => {
    expect(script).toContain('matchOptionFilter(h.city, filterCity.value, cityOptions.value)')
    expect(script).toContain('matchOptionFilter(h.district, filterDistrict.value, districtOptions.value)')
    expect(script).not.toMatch(/h\.city !== filterCity\.value/)
    expect(script).not.toMatch(/h\.district !== filterDistrict\.value/)
  })

  it('C3 区县 candidates 去重逻辑仍在，城市候选保留全部历史城市', () => {
    expect(script).toMatch(/const cityOptions = computed\(\(\) => \[\.\.\.new Set\(historyList\.value\.map\(h => h\.city\)\.filter\(Boolean\)\)\]\)/)
  })
})
