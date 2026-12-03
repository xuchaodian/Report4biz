/**
 * 「我的门店」列表字段设置守卫 —— v1.13.455
 *
 * 需求（业主）：字段是否可以自由编辑（添加/删除/改名）？
 * 本期只做**显示名 / 隐藏 / 排序**，不动表结构、不改导入、不进算法。
 *
 * 这个改动的风险不在"改不了名"，而在**改完之后对不上**：
 *   · 合并算法把某个字段弄丢 / 顺序错乱 ⇒ 用户看到少了一列却不知道哪去了；
 *   · 差异快照写多了 ⇒ 将来默认中文名一改，老用户永远停在旧名；
 *   · 列表还留着静态列 ⇒ 改名/隐藏对它无效（用户以为设置失灵）。
 * 三类都钉在这里。
 *
 * ⚠️ `utils/storeFields.js` 必须保持**无浏览器依赖**（⛔ 不 import vue/axios）：
 *    本测试在 Node 里直接 import 它。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  STORE_LIST_FIELDS,
  STORE_LIST_FIELD_KEYS,
  mergeFieldPrefs,
  buildPrefsPayload,
  moveField
} from '../../frontend/src/utils/storeFields.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const DATA_VIEW = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/DataView.vue'), 'utf8')

describe('A. mergeFieldPrefs 合并', () => {
  it('A1 没有任何偏好 ⇒ 全部字段可见、用默认名、保持默认顺序', () => {
    const m = mergeFieldPrefs([])
    expect(m).toHaveLength(STORE_LIST_FIELDS.length)
    expect(m.every((f) => f.visible)).toBe(true)
    expect(m.map((f) => f.key)).toEqual(STORE_LIST_FIELD_KEYS)
    expect(m.map((f) => f.label)).toEqual(STORE_LIST_FIELDS.map((f) => f.label))
  })

  it('A2 传 null / undefined 也不炸（接口异常时的兜底）', () => {
    expect(mergeFieldPrefs(null)).toHaveLength(STORE_LIST_FIELDS.length)
    expect(mergeFieldPrefs(undefined)).toHaveLength(STORE_LIST_FIELDS.length)
  })

  it('A3 显示名为空字符串 ⇒ 回落默认名（用户清空输入框＝想恢复原名）', () => {
    const m = mergeFieldPrefs([{ key: 'store_status', label: '   ', visible: true, order: 0 }])
    const f = m.find((x) => x.key === 'store_status')
    expect(f.label).toBe('门店状态')
  })

  it('A4 显式 label 生效', () => {
    const m = mergeFieldPrefs([{ key: 'store_status', label: '营业情况', visible: true, order: 7 }])
    expect(m.find((x) => x.key === 'store_status').label).toBe('营业情况')
  })

  it('A5 order 排序生效（区县与城市交换）', () => {
    const m = mergeFieldPrefs([
      { key: 'district', label: '', visible: true, order: 5 },
      { key: 'city', label: '', visible: true, order: 6 }
    ])
    const iDistrict = m.findIndex((f) => f.key === 'district')
    const iCity = m.findIndex((f) => f.key === 'city')
    expect(iDistrict).toBeLessThan(iCity)
  })

  it('A6 visible:false 生效，但**仍出现在返回结果里**（设置弹窗要用完整列表）', () => {
    const m = mergeFieldPrefs([{ key: 'seats', label: '', visible: false, order: 9 }])
    const seats = m.find((f) => f.key === 'seats')
    expect(seats).toBeTruthy()
    expect(seats.visible).toBe(false)
    // 调用方自己 filter ⇒ 列表少这一列，但弹窗里还能勾回来
    expect(m.filter((f) => f.visible).some((f) => f.key === 'seats')).toBe(false)
  })

  it('A7 🔴 门店名称是 locked ⇒ 即使配成隐藏也强制可见（列表要能认店）', () => {
    const m = mergeFieldPrefs([{ key: 'name', label: '', visible: false, order: 2 }])
    expect(m.find((f) => f.key === 'name').visible).toBe(true)
  })

  it('A8 偏好里有默认清单没有的 key ⇒ 忽略（没有渲染方式，渲出来是空白列）', () => {
    const m = mergeFieldPrefs([{ key: 'ghost_field', label: '幽灵', visible: true, order: 0 }])
    expect(m).toHaveLength(STORE_LIST_FIELDS.length)
    expect(m.some((f) => f.key === 'ghost_field')).toBe(false)
  })

  it('A9 字段总数守恒：无论怎么配，返回的都是这 13 个字段（不多不少）', () => {
    const m = mergeFieldPrefs([
      { key: 'seats', label: 'X', visible: false, order: 99 },
      { key: 'nope', label: 'Y', visible: true, order: 0 }
    ])
    expect(m.map((f) => f.key).sort()).toEqual([...STORE_LIST_FIELD_KEYS].sort())
  })
})

describe('B. buildPrefsPayload 差异快照', () => {
  it('B1 全默认 ⇒ 空数组（不把 13 条默认值写进库，默认名将来才能跟着版本走）', () => {
    expect(buildPrefsPayload(mergeFieldPrefs([]))).toEqual([])
  })

  it('B2 只改一个显示名 ⇒ 只出 1 条，且不带其它字段', () => {
    const fields = mergeFieldPrefs([{ key: 'store_status', label: '营业情况', visible: true, order: 7 }])
    const p = buildPrefsPayload(fields)
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ key: 'store_status', label: '营业情况', visible: true })
  })

  it('B3 隐藏一个字段 ⇒ 该条 visible:false，label 留空（＝用默认名）', () => {
    const fields = mergeFieldPrefs([{ key: 'seats', label: '', visible: false, order: 9 }])
    const p = buildPrefsPayload(fields)
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ key: 'seats', label: '', visible: false })
  })

  it('B4 只交换两列顺序 ⇒ 恰好 2 条（不是 13 条）', () => {
    const fields = mergeFieldPrefs([
      { key: 'district', label: '', visible: true, order: 5 },
      { key: 'city', label: '', visible: true, order: 6 }
    ])
    const p = buildPrefsPayload(fields)
    expect(p).toHaveLength(2)
    expect(p.map((x) => x.key).sort()).toEqual(['city', 'district'])
  })

  it('B5 未知 key 不提交', () => {
    const fields = mergeFieldPrefs([]).concat([{ key: 'ghost', label: 'G', visible: true, order: 99 }])
    expect(buildPrefsPayload(fields).some((x) => x.key === 'ghost')).toBe(false)
  })
})

describe('C. moveField 上下移', () => {
  const list = () => mergeFieldPrefs([])

  it('C1 上移交换相邻两项', () => {
    const arr = list()
    const i = arr.findIndex((f) => f.key === 'city')   // 默认第 6 位
    const next = moveField(arr, i, -1)
    expect(next[i - 1].key).toBe('city')
  })

  it('C2 越界不动（第一项上移 / 最后一项下移）', () => {
    const arr = list()
    expect(moveField(arr, 0, -1).map((f) => f.key)).toEqual(arr.map((f) => f.key))
    expect(moveField(arr, arr.length - 1, 1).map((f) => f.key)).toEqual(arr.map((f) => f.key))
  })

  it('C3 🔴 锁定列（门店名称）不参与交换 —— 它动了"认店"那一列就不好找了', () => {
    const arr = list()
    const iName = arr.findIndex((f) => f.key === 'name')
    // 拿它自己下移、或拿它下面那项上移，都应该原样不动
    expect(moveField(arr, iName, 1).map((f) => f.key)).toEqual(arr.map((f) => f.key))
    expect(moveField(arr, iName + 1, -1).map((f) => f.key)).toEqual(arr.map((f) => f.key))
  })

  it('C4 不原地改数组（返回新数组，避免"取消"时污染正在渲染的列）', () => {
    const arr = list()
    const before = arr.map((f) => f.key)
    moveField(arr, 5, -1)
    expect(arr.map((f) => f.key)).toEqual(before)
  })
})

describe('D. 页面接入（源码守卫）', () => {
  it('D1 列表必须是 v-for 动态列，⛔ 不得残留写死的门店列', () => {
    expect(DATA_VIEW).toContain('v-for="f in visibleListFields"')
    // 改造前的静态列如果还在，用户改了设置会"那一列纹丝不动"
    expect(DATA_VIEW).not.toContain('<el-table-column prop="store_code" label="编号"')
    expect(DATA_VIEW).not.toContain('<el-table-column prop="store_status" label="门店状态"')
    expect(DATA_VIEW).not.toContain('<el-table-column prop="store_category" label="门店区分"')
  })

  it('D2 设置弹窗四个部件都在：显示勾选 / 默认名 / 显示名输入 / 顺序', () => {
    expect(DATA_VIEW).toContain('title="字段设置"')
    expect(DATA_VIEW).toContain('v-model="row.visible"')
    expect(DATA_VIEW).toContain('v-model="row.label"')
    expect(DATA_VIEW).toContain('@click="moveDraft($index, -1)"')
    expect(DATA_VIEW).toContain('@click="moveDraft($index, 1)"')
  })

  it('D3 读取失败必须回落默认（⛔ 不能因为字段设置把整张表挡住）', () => {
    expect(DATA_VIEW).toMatch(/catch \(e\) \{[\s\S]{0,200}?fieldPrefs\.value = \[\]/)
  })

  it('D4 保存后要 doLayout（列宽变了，不重算会表头/内容错位）', () => {
    expect(DATA_VIEW).toContain('tableRef.value?.doLayout?.()')
  })
})
