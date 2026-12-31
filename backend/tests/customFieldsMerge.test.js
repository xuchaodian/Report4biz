/**
 * 自定义字段前端合并 / 显示逻辑测试 —— v1.13.536
 *
 * 锁三件事：
 *   ① `mergeFieldPrefs(prefs, defs)`：自定义字段追加在系统字段之后，deleted 不渲染，
 *      偏好可改它的显示名/显隐/顺序；不传 defs 时与 v1.13.455 逐项一致；
 *   ② `buildPrefsPayload`：加自定义字段后，系统字段不会因为下标后移被误判成"改过顺序"；
 *      自定义字段的隐藏/改名/换序能正确生成差异快照；
 *   ③ 后端系统字段保留名清单（utils/storeSystemFields.js）与前端 importSpecs/storeFields 并集逐项一致。
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  STORE_LIST_FIELDS,
  STORE_LIST_FIELD_KEYS,
  RENDER,
  mergeFieldPrefs,
  buildPrefsPayload,
  parseCustomFields,
  customFieldText
} from '../../frontend/src/utils/storeFields.js'
import { STORE_IMPORT_FIELDS } from '../../frontend/src/utils/importSpecs.js'
import {
  SYSTEM_FIELD_KEYS,
  SYSTEM_FIELD_LABELS,
  SYSTEM_LIST_FIELD_LABELS,
  IMPORT_FIELD_LABELS
} from '../src/utils/storeSystemFields.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const DATA_VIEW = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/DataView.vue'), 'utf8')

const DEF_A = { key: 'cf_aaaaaaaa', label: '商场名', type: 'text', options: [], required: false, note: '', deleted: false }
const DEF_B = { key: 'cf_bbbbbbbb', label: '月均营业额', type: 'number', options: [], required: false, note: '', deleted: false }

describe('A. 系统字段保留名清单（前端真源 ↔ 后端镜像）', () => {
  it('A1 后端 list 标签表 == 前端 STORE_LIST_FIELDS', () => {
    const fe = Object.fromEntries(STORE_LIST_FIELDS.map((f) => [f.key, f.label]))
    expect(SYSTEM_LIST_FIELD_LABELS).toEqual(fe)
  })

  it('A2 后端导入标签表 == 前端 STORE_IMPORT_FIELDS', () => {
    const fe = Object.fromEntries(STORE_IMPORT_FIELDS.map((f) => [f.key, f.label]))
    expect(IMPORT_FIELD_LABELS).toEqual(fe)
  })

  it('A3 并集 key / label 逐项一致（导入 21 + 列表 13，含虚字段 population）', () => {
    const keys = [...new Set([
      ...STORE_LIST_FIELDS.map((f) => f.key),
      ...STORE_IMPORT_FIELDS.map((f) => f.key)
    ])].sort()
    const labels = [...new Set([
      ...STORE_LIST_FIELDS.map((f) => f.label),
      ...STORE_IMPORT_FIELDS.map((f) => f.label)
    ])].sort()
    expect([...SYSTEM_FIELD_KEYS].sort()).toEqual(keys)
    expect([...SYSTEM_FIELD_LABELS].sort()).toEqual(labels)
    expect(keys).toHaveLength(22)
  })
})

describe('B. mergeFieldPrefs(prefs, defs)', () => {
  it('B1 不传 defs ⇒ 与 455 完全一致（13 个系统字段、顺序不变）', () => {
    const m = mergeFieldPrefs([])
    expect(m).toHaveLength(STORE_LIST_FIELDS.length)
    expect(m.map((f) => f.key)).toEqual(STORE_LIST_FIELD_KEYS)
    expect(m.every((f) => f.visible && f.isCustom === false)).toBe(true)
  })

  it('B2 传 defs ⇒ 追加在系统字段之后，render=custom、默认可见、用定义名、数字右对齐', () => {
    const m = mergeFieldPrefs([], [DEF_A, DEF_B])
    expect(m).toHaveLength(STORE_LIST_FIELDS.length + 2)
    expect(m.slice(0, STORE_LIST_FIELDS.length).map((f) => f.key)).toEqual(STORE_LIST_FIELD_KEYS)
    const a = m.find((f) => f.key === DEF_A.key)
    const b = m.find((f) => f.key === DEF_B.key)
    expect(a).toMatchObject({ label: '商场名', defaultLabel: '商场名', render: RENDER.CUSTOM, visible: true, defType: 'text', align: 'left', isCustom: true })
    expect(b).toMatchObject({ label: '月均营业额', defType: 'number', align: 'right' })
    expect(a.defaultIndex).toBe(STORE_LIST_FIELDS.length)
    expect(b.defaultIndex).toBe(STORE_LIST_FIELDS.length + 1)
  })

  it('B3 偏好可改自定义字段：显示名 / 隐藏 / 顺序（order:-1 排到最前）', () => {
    const m = mergeFieldPrefs([
      { key: DEF_A.key, label: '所在商场', visible: false, order: -1 }
    ], [DEF_A, DEF_B])
    const a = m.find((f) => f.key === DEF_A.key)
    expect(a).toMatchObject({ label: '所在商场', visible: false })
    expect(m[0].key).toBe(DEF_A.key)
    // 没配置的 DEF_B 仍可见、排在系统字段之后
    expect(m.find((f) => f.key === DEF_B.key).visible).toBe(true)
  })

  it('B4 deleted:true 的字段不并入（软删后列表立即消失）；其旧偏好也忽略', () => {
    const m = mergeFieldPrefs(
      [{ key: DEF_B.key, label: '旧偏好', visible: true, order: 0 }],
      [DEF_A, { ...DEF_B, deleted: true }]
    )
    expect(m.some((f) => f.key === DEF_B.key)).toBe(false)
    expect(m).toHaveLength(STORE_LIST_FIELDS.length + 1)
  })

  it('B5 偏好里未知 / 幽灵 key（含已删字段的 cf_ key）不影响系统字段', () => {
    const m = mergeFieldPrefs([
      { key: 'cf_deadbeef', label: '幽灵', visible: true, order: 0 },
      { key: 'ghost', label: 'X', visible: false, order: 1 }
    ], [DEF_A])
    expect(m.some((f) => f.key === 'cf_deadbeef' || f.key === 'ghost')).toBe(false)
    expect(m).toHaveLength(STORE_LIST_FIELDS.length + 1)
  })
})

describe('C. buildPrefsPayload（含自定义字段）', () => {
  it('C1 全默认（含 2 个自定义字段）⇒ 空数组（新加字段不会把系统字段误判成改过顺序）', () => {
    expect(buildPrefsPayload(mergeFieldPrefs([], [DEF_A, DEF_B]))).toEqual([])
  })

  it('C2 隐藏一个自定义字段 ⇒ 只出 1 条，label 留空、order 为该列当前下标', () => {
    const fields = mergeFieldPrefs([{ key: DEF_A.key, label: '', visible: false, order: STORE_LIST_FIELDS.length }], [DEF_A, DEF_B])
    const p = buildPrefsPayload(fields)
    expect(p).toHaveLength(1)
    expect(p[0]).toEqual({ key: DEF_A.key, label: '', visible: false, order: STORE_LIST_FIELDS.length })
  })

  it('C3 改自定义字段显示名 ⇒ 只出该字段 1 条，带新显示名', () => {
    const fields = mergeFieldPrefs([{ key: DEF_A.key, label: '所在商场', visible: true, order: STORE_LIST_FIELDS.length }], [DEF_A, DEF_B])
    const p = buildPrefsPayload(fields)
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ key: DEF_A.key, label: '所在商场', visible: true })
  })

  it('C4 交换两个自定义字段顺序 ⇒ 恰好 2 条（不牵扯系统字段）', () => {
    const base = STORE_LIST_FIELDS.length
    const fields = mergeFieldPrefs([
      { key: DEF_A.key, label: '', visible: true, order: base + 1 },
      { key: DEF_B.key, label: '', visible: true, order: base }
    ], [DEF_A, DEF_B])
    const p = buildPrefsPayload(fields)
    expect(p.map((x) => x.key).sort()).toEqual([DEF_A.key, DEF_B.key].sort())
    expect(p).toHaveLength(2)
  })

  it('C5 自定义字段改名 + 系统字段隐藏同时提交 ⇒ 各自一条，互不污染', () => {
    const fields = mergeFieldPrefs([
      { key: 'seats', label: '', visible: false, order: 9 },
      { key: DEF_A.key, label: '商场', visible: true, order: STORE_LIST_FIELDS.length }
    ], [DEF_A, DEF_B])
    const p = buildPrefsPayload(fields)
    expect(p.map((x) => x.key).sort()).toEqual(['seats', DEF_A.key].sort())
  })

  it('C6 未知 key（无 defaultIndex）仍不提交', () => {
    const fields = mergeFieldPrefs([], [DEF_A]).concat([{ key: 'ghost', label: 'G', visible: true, order: 99 }])
    expect(buildPrefsPayload(fields).some((x) => x.key === 'ghost')).toBe(false)
  })
})

describe('D. parseCustomFields / customFieldText', () => {
  it('D1 null / 空串 / 坏 JSON / 数组 JSON ⇒ {}（绝不抛异常）', () => {
    expect(parseCustomFields(null)).toEqual({})
    expect(parseCustomFields({})).toEqual({})
    expect(parseCustomFields({ custom_fields: '' })).toEqual({})
    expect(parseCustomFields({ custom_fields: null })).toEqual({})
    expect(parseCustomFields({ custom_fields: '{bad json' })).toEqual({})
    expect(parseCustomFields({ custom_fields: '[1,2]' })).toEqual({})
  })

  it('D2 字符串 JSON / 对象形态都能取值；0 保留成 "0"，空值 → ""', () => {
    const row = { custom_fields: JSON.stringify({ cf_a: '缤谷广场', cf_n: 0, cf_e: '', cf_null: null }) }
    expect(customFieldText(row, 'cf_a')).toBe('缤谷广场')
    expect(customFieldText(row, 'cf_n')).toBe('0')
    expect(customFieldText(row, 'cf_e')).toBe('')
    expect(customFieldText(row, 'cf_null')).toBe('')
    expect(customFieldText(row, 'cf_missing')).toBe('')
    expect(customFieldText({ custom_fields: { cf_a: '对象形态' } }, 'cf_a')).toBe('对象形态')
    expect(customFieldText(null, 'cf_a')).toBe('')
  })

  it('D3 布尔值渲染成 是/否', () => {
    expect(customFieldText({ custom_fields: { cf_b: true } }, 'cf_b')).toBe('是')
    expect(customFieldText({ custom_fields: { cf_b: false } }, 'cf_b')).toBe('否')
  })
})

describe('E. DataView 接入（源码守卫）', () => {
  it('E1 字段设置是双页签：显示设置 + 自定义字段，含新增/编辑/删除/恢复入口', () => {
    expect(DATA_VIEW).toContain('v-model="fieldTab"')
    expect(DATA_VIEW).toContain('label="显示设置"')
    expect(DATA_VIEW).toContain('label="自定义字段"')
    expect(DATA_VIEW).toContain("@click=\"openDefDialog('create')\"")
    expect(DATA_VIEW).toContain('syncDraftWithDefs')
    expect(DATA_VIEW).toContain('restoreDef')
  })

  it('E2 合并必须把定义传给 mergeFieldPrefs（⛔ 只传 prefs 会丢自定义列）', () => {
    expect(DATA_VIEW).toContain('mergeFieldPrefs(fieldPrefs.value, activeFieldDefs.value)')
    expect(DATA_VIEW).toContain("axios.get('/api/marker-fields/defs'")
    expect(DATA_VIEW).toContain("axios.post('/api/marker-fields/defs'")
  })

  it('E3 列表有自定义列渲染分支，且用 customFieldText（空值统一「-」）', () => {
    expect(DATA_VIEW).toContain("f.render === 'custom'")
    expect(DATA_VIEW).toContain('customFieldText(row, f.key)')
  })

  it('E4 读取字段定义失败要回落空数组（⛔ 不能因为自定义字段把整张表挡住）', () => {
    expect(DATA_VIEW).toMatch(/catch \(e\) \{[\s\S]{0,200}?fieldDefsAll\.value = \[\]/)
  })
})
