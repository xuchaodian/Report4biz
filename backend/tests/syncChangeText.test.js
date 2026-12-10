/**
 * 同步预览「更新」行差异文案 —— 逻辑单测 + 源码守卫（v1.13.472）
 *
 * 修的是一个「看起来页面没坏」的显示缺陷：
 *   竞品换期重传后，源行 id 全变，子公司镜像被后端改挂到新源行（v1.13.471），
 *   这类行 `changes: []` + `pointerOnly: true`。旧前端 `changes.map(...).join('；')`
 *   对空数组返回空串 ⇒ 「说明」列一片空白，用户看到「更新」却没有任何差异说明。
 *
 * 钉住的点：
 *   ① util 永不返回空串（pointerOnly / 普通无变化 / 畸形输入三种兜底）
 *   ② 正常差异的拼接口径不变（`字段: 旧 → 新`，多字段用「；」，空值写「空」）
 *   ③ DataSyncView 只保留一个出口 `changeText(row)`，⛔ 不许再自己 `.join('；')`
 *   ④ 后端两条 `items.updated` 路径都必须显式给 `pointerOnly`（否则前端判据落空）
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  syncChangeText, formatChangeValue, POINTER_ONLY_TEXT, NO_CHANGE_TEXT
} from '../../frontend/src/utils/syncChangeText.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const VIEW_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/DataSyncView.vue'), 'utf8')
const CORE_SRC = fs.readFileSync(path.resolve(ROOT, 'src/utils/syncCore.js'), 'utf8')

/** 剥 JS/HTML 注释（注释里写 join('；') 不该骗过断言） */
function stripComments(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const CLEAN_VIEW = stripComments(VIEW_SRC)
const SCRIPT = CLEAN_VIEW.slice(CLEAN_VIEW.indexOf('<script setup>'), CLEAN_VIEW.indexOf('</script>'))
const TEMPLATE = CLEAN_VIEW.slice(0, CLEAN_VIEW.indexOf('<script setup>'))

const countOf = (text, needle) => text.split(needle).length - 1

describe('syncChangeText：正常差异', () => {
  it('单字段按「字段: 旧 → 新」拼接', () => {
    const row = { changes: [{ field: 'latitude', from: 23.1596, to: 23.1796 }] }
    expect(syncChangeText(row)).toBe('latitude: 23.1596 → 23.1796')
  })

  it('多字段用「；」分隔', () => {
    const row = {
      changes: [
        { field: 'latitude', from: 1, to: 2 },
        { field: 'status', from: '营业中', to: '店铺已关' }
      ]
    }
    expect(syncChangeText(row)).toBe('latitude: 1 → 2；status: 营业中 → 店铺已关')
  })

  it('null / undefined / 空串一律渲染「空」', () => {
    const row = { changes: [{ field: 'district', from: null, to: '嘉定区' }] }
    expect(syncChangeText(row)).toBe('district: 空 → 嘉定区')
    expect(formatChangeValue(undefined)).toBe('空')
    expect(formatChangeValue('')).toBe('空')
    expect(formatChangeValue(0)).toBe('0')
  })

  it('有 changes 时优先用 changes，不落 pointerOnly 文案', () => {
    // 理论上不会同时出现；万一后端某天给了 pointerOnly 又带差异，以差异为准（信息更多）
    const row = { pointerOnly: true, changes: [{ field: 'name', from: 'A', to: 'B' }] }
    expect(syncChangeText(row)).toBe('name: A → B')
  })
})

describe('syncChangeText：空差异的三种兜底（核心修复点）', () => {
  it('pointerOnly ⇒ 「仅重新挂接」，不是空串', () => {
    const text = syncChangeText({ pointerOnly: true, changes: [] })
    expect(text).toBe(POINTER_ONLY_TEXT)
    expect(text).not.toBe('')
    expect(text).toContain('重新挂接')
  })

  it('非 pointerOnly 且无差异 ⇒ 「无字段变化」，不是空串', () => {
    expect(syncChangeText({ pointerOnly: false, changes: [] })).toBe(NO_CHANGE_TEXT)
    expect(syncChangeText({ changes: [] })).toBe(NO_CHANGE_TEXT)
  })

  it('changes 缺失 / 不是数组 / row 为空 ⇒ 仍然非空', () => {
    for (const bad of [undefined, null, {}, { changes: null }, { changes: 'x' }, { changes: {} }]) {
      const text = syncChangeText(bad)
      expect(typeof text).toBe('string')
      expect(text.length).toBeGreaterThan(0)
    }
  })

  it('缺陷复现：旧实现（join）对这些行返回空串，新实现不为空', () => {
    const legacy = (row) => (row.changes || []).map(c => `${c.field}: ${c.from} → ${c.to}`).join('；')
    const row = { pointerOnly: true, changes: [] }
    expect(legacy(row)).toBe('')          // ← 旧缺陷
    expect(syncChangeText(row)).not.toBe('') // ← 已修
  })
})

describe('DataSyncView · 单一出口守卫', () => {
  it('模板仍通过 changeText(row) 渲染 updated 行', () => {
    expect(countOf(TEMPLATE, 'changeText(row)')).toBe(1)
  })

  it('脚本里不再自己拼 changes（⛔ 回退成 .join(\'；\')）', () => {
    expect(countOf(SCRIPT, "changes || []")).toBe(0)
    expect(countOf(SCRIPT, "join('；')")).toBe(0)
  })

  it('已改为薄封装到 utils/syncChangeText（⛔ 保留旧 fmt 造成两处口径）', () => {
    expect(countOf(SCRIPT, 'syncChangeText(row)')).toBeGreaterThanOrEqual(1)
    expect(SCRIPT).toContain("from '@/utils/syncChangeText'")
    expect(countOf(SCRIPT, 'const fmt =')).toBe(0)
  })
})

describe('syncChangeText · 快照「明细变了但行数没变」', () => {
  it('detailChanged 且 changes 为空 ⇒ 说明明细换了，⛔ 不说「无字段变化」', () => {
    const row = { kind: 'competitor_snapshots', detailChanged: true, changes: [], detailRows: 4021 }
    const text = syncChangeText(row)
    expect(text).toBe('明细已更新（本辖区 4021 行，门店有增减）')
    expect(text).not.toBe(NO_CHANGE_TEXT)
  })

  it('detailRows 缺失时也不出现 undefined', () => {
    const text = syncChangeText({ kind: 'competitor_snapshots', detailChanged: true, changes: [] })
    expect(text).toContain('本辖区 0 行')
    expect(text).not.toContain('undefined')
  })

  it('快照行但没有 detailChanged ⇒ 走通用兜底', () => {
    expect(syncChangeText({ kind: 'competitor_snapshots', changes: [] })).toBe(NO_CHANGE_TEXT)
  })
})

describe('syncCore · updated 两路径都带 pointerOnly', () => {
  /** 收集全部 `items.updated.push({` 的位置（切片自检用，⛔ 不要用全局真值匹配代替） */
  const marks = (() => {
    const out = []
    let i = CORE_SRC.indexOf('items.updated.push({')
    while (i !== -1) {
      out.push(i)
      i = CORE_SRC.indexOf('items.updated.push({', i + 1)
    }
    return out
  })()

  it('每处 items.updated.push 的 item 都显式给判据（pointerOnly 或 detailChanged）', () => {
    // 3 处：竞品/门店的「重挂认领」、指针命中的普通更新、快照的期次更新
    expect(marks.length).toBe(3)
    for (const at of marks) {
      const slice = CORE_SRC.slice(at, at + 400)
      expect(slice.includes('pointerOnly') || slice.includes('detailChanged')).toBe(true)
    }
  })

  it('竞品/门店两条 updated 路径必须带 pointerOnly', () => {
    expect(CORE_SRC.slice(marks[0], marks[0] + 400)).toContain('pointerOnly')
    expect(CORE_SRC.slice(marks[1], marks[1] + 400)).toContain('pointerOnly')
  })

  it('重挂路径的 pointerOnly 由 changes 长度决定（空差异 = 纯指针）', () => {
    expect(CORE_SRC).toContain('pointerOnly: changes.length === 0')
  })

  it('快照路径给出 detailChanged（前端据此区分「明细替换」与「无变化」）', () => {
    expect(CORE_SRC.slice(marks[2], marks[2] + 400)).toContain('detailChanged')
  })
})
