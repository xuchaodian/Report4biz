/**
 * 「我的门店」编号列排序守卫 —— v1.13.535
 *
 * 需求（业主）：列表的「编号」字段增加排序功能。
 *
 * 这里钉住三类容易改坏的点：
 *   · 排序必须落在**筛选后的整张表**、且在分页之前 —— :data 是分页切片，
 *     用 el-table 默认前端排序会变成「只排当前 20 行」；
 *   · 空编号恒排最后（降序也不翻到最前），与 UsersView 公司列同约定；
 *   · 点表头换序后回到第 1 页（否则停在第 N 页，看到的不再是排头）。
 *
 * ⚠️ `utils/storeFields.js` 必须保持**无浏览器依赖**（⛔ 不 import vue/axios）：
 *    本测试在 Node 里直接 import 它。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  STORE_LIST_FIELDS,
  compareStoreCode,
  sortStoresByCode
} from '../../frontend/src/utils/storeFields.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const DATA_VIEW = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/DataView.vue'), 'utf8')

const rows = (codes) => codes.map((c, i) => ({ id: i + 1, store_code: c }))
const codesOf = (list) => list.map((r) => r.store_code)

describe('A. compareStoreCode 编号比较器', () => {
  it('A1 字母前缀按字典序（BJ < SH）', () => {
    expect(compareStoreCode('BJ001', 'SH001')).toBeLessThan(0)
    expect(compareStoreCode('SH001', 'BJ001')).toBeGreaterThan(0)
  })

  it('A2 数字段按数值（SH2 < SH10，而不是字符串序 SH10 < SH2）', () => {
    expect(compareStoreCode('SH2', 'SH10')).toBeLessThan(0)
    expect(compareStoreCode('SH010', 'SH2')).toBeGreaterThan(0)
  })

  it('A3 空编号恒排最后（升序比较时任何非空都 < 空）', () => {
    expect(compareStoreCode('', 'A1')).toBeGreaterThan(0)
    expect(compareStoreCode('A1', '')).toBeLessThan(0)
    expect(compareStoreCode('  ', 'A1')).toBeGreaterThan(0)
    expect(compareStoreCode(null, undefined)).toBe(0)
  })

  it('A4 支持直接传门店对象（取 store_code）', () => {
    expect(compareStoreCode({ store_code: 'A1' }, { store_code: 'A2' })).toBeLessThan(0)
  })

  it('A5 相同编号返回 0', () => {
    expect(compareStoreCode('SH001', 'SH001')).toBe(0)
  })
})

describe('B. sortStoresByCode 列表排序', () => {
  it('B1 升序：按编号自然序', () => {
    const sorted = sortStoresByCode(rows(['SH10', 'BJ2', 'SH2', 'BJ1']), 'ascending')
    expect(codesOf(sorted)).toEqual(['BJ1', 'BJ2', 'SH2', 'SH10'])
  })

  it('B2 降序：正好反向', () => {
    const sorted = sortStoresByCode(rows(['SH10', 'BJ2', 'SH2', 'BJ1']), 'descending')
    expect(codesOf(sorted)).toEqual(['SH10', 'SH2', 'BJ2', 'BJ1'])
  })

  it('B3 🔴 空编号升序/降序都恒排最后（不抢第一屏）', () => {
    const input = rows(['SH10', '', 'BJ2', '   ', 'BJ1', null])
    expect(codesOf(sortStoresByCode(input, 'ascending')).slice(-3)).toEqual(['', '   ', null])
    expect(codesOf(sortStoresByCode(input, 'descending')).slice(-3)).toEqual(['', '   ', null])
    expect(codesOf(sortStoresByCode(input, 'descending')).slice(0, 3)).toEqual(['SH10', 'BJ2', 'BJ1'])
  })

  it('B4 order 为空/非排序方向 ⇒ 原样返回（恢复默认顺序）', () => {
    const input = rows(['SH10', 'BJ2', 'SH2'])
    expect(sortStoresByCode(input, '')).toBe(input)
    expect(sortStoresByCode(input, null)).toBe(input)
    expect(sortStoresByCode(input, 'bogus')).toBe(input)
  })

  it('B5 不原地改输入数组（computed 依赖的原数组不能被 sort 变异）', () => {
    const input = rows(['SH10', 'BJ2', 'SH2'])
    const before = codesOf(input)
    sortStoresByCode(input, 'ascending')
    expect(codesOf(input)).toEqual(before)
  })

  it('B6 同编号稳定：保持原先后顺序', () => {
    const input = [
      { id: 1, store_code: 'SH1' },
      { id: 2, store_code: 'SH1' },
      { id: 3, store_code: 'BJ1' }
    ]
    const sorted = sortStoresByCode(input, 'ascending')
    expect(sorted.map((r) => r.id)).toEqual([3, 1, 2])
  })
})

describe('C. 页面接入（源码守卫）', () => {
  it('C1 store_code 字段声明 sortable: true，其余字段未误开', () => {
    const code = STORE_LIST_FIELDS.find((f) => f.key === 'store_code')
    expect(code.sortable).toBe(true)
    expect(STORE_LIST_FIELDS.filter((f) => f.sortable).map((f) => f.key)).toEqual(['store_code'])
  })

  it('C2 动态列绑 :sortable="f.sortable ? \'custom\' : false"，表格监听 @sort-change', () => {
    expect(DATA_VIEW).toContain(`:sortable="f.sortable ? 'custom' : false"`)
    expect(DATA_VIEW).toContain('@sort-change="handleSortChange"')
  })

  it('C3 🔴 排序在分页之前（paginatedMarkers 取 sortedMarkers，不是 filteredMarkers）', () => {
    expect(DATA_VIEW).toMatch(/const paginatedMarkers = computed\(\(\) => \{[\s\S]{0,160}?sortedMarkers\.value\.slice\(start, end\)/)
    expect(DATA_VIEW).toMatch(/const sortedMarkers = computed\(\(\) => \{[\s\S]{0,200}?sortStoresByCode\(filteredMarkers\.value, sortOrder\.value\)/)
  })

  it('C4 🔴 换序后回第 1 页', () => {
    expect(DATA_VIEW).toMatch(/const handleSortChange = \(\{ prop, order \}\) => \{[\s\S]{0,400}?currentPage\.value = 1/)
  })

  it('C5 只认 store_code 列，非该列事件防御性忽略', () => {
    expect(DATA_VIEW).toContain(`if (prop && prop !== 'store_code') return`)
  })
})
