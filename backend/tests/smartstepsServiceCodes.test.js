/**
 * 守卫：联通服务编码只能取自《联通接口调用说明文档 4.1》（v1.13.443）
 *
 * 起因：地图侧栏「联通人口」自由圈选面板的 `ALL_SERVICES` 曾混入 1024 / 1025 ——
 * 文档 §1.5「接口请求服务对应编码」只到 1023，这两个编码**根本不存在**；
 * 同一份清单又漏了 1016（文档 = 兴趣偏好），名称表还把 1011 写成「人口婚姻状态」
 * （文档 §1.6 (11) job = 人口行业，字段 p1~p10 十个行业）。
 *
 * 为什么要钉：`ALL_SERVICES` 是原样发给上游的请求参数。文档的错误示例是参数非法
 * 直接 `code: 500`，一旦上游按整单校验，「全部服务」购买会整体失败；
 * 而且无效编码不会带来任何数据，只是白白多传两个参数。
 *
 * 本文件只钉四件事（都是源码级断言，切片后先自检再断言，避免正则吃掉无关代码）：
 *   1. 三个购买入口的服务清单全部落在 1001~1023 内，不越界、不重复
 *   2. 面板名称表不得出现越界编码（1024 / 1025）
 *   3. 1011 必须是「人口行业」（不是文档里不存在的「人口婚姻状态」）
 *   4. 名称表覆盖 ALL_SERVICES 的每一个码（缺条目会退化成「服务10xx」）
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const PANEL = read('frontend/src/components/SmartstepsPanel.vue')
const STORE_DIALOG = read('frontend/src/components/StoreSmartstepsDialog.vue')
const BATCH_DIALOG = read('frontend/src/components/BatchSmartstepsDialog.vue')

/** 从 `startMarker` 起截到 `endMarker`（含），并做自检：截出来必须非空、要含 1001 */
function sliceBetween(src, startMarker, endMarker, fileLabel) {
  const i = src.indexOf(startMarker)
  expect(i, `${fileLabel} 找不到起点：${startMarker}`).toBeGreaterThan(-1)
  const j = src.indexOf(endMarker, i)
  expect(j, `${fileLabel} 找不到终点：${endMarker}`).toBeGreaterThan(i)
  const cut = src.slice(i, j + endMarker.length)
  // 切片自检：不能把整份文件吃掉，也不能只截到一个空壳
  expect(cut.length, `${fileLabel} 切片长度异常`).toBeLessThan(src.length)
  expect(cut, `${fileLabel} 切片不含 1001，起点可能截错`).toContain('1001')
  return cut
}

const codesIn = (text) => [...text.matchAll(/'(\d{4})'/g)].map((m) => m[1])

/** 文档 §1.5 的全部合法编码：1001 ~ 1023，连续 23 个 */
const DOC_CODES = Array.from({ length: 23 }, (_, i) => String(1001 + i))

describe('服务编码取值范围：只允许文档 §1.5 的 1001~1023', () => {
  const lists = {
    'SmartstepsPanel.ALL_SERVICES': codesIn(
      sliceBetween(PANEL, 'const ALL_SERVICES = [', ']', 'SmartstepsPanel')
    ),
    // v1.13.526：门店弹窗服务清单抽成常量（历史库存月收窄为 ['1001']，默认清单不变）
    'StoreSmartstepsDialog.services': codesIn(
      sliceBetween(STORE_DIALOG, 'const STORE_SERVICE_CODES = [', ']', 'StoreSmartstepsDialog')
    ),
    'BatchSmartstepsDialog.services': codesIn(
      sliceBetween(BATCH_DIALOG, 'services: [', ']', 'BatchSmartstepsDialog')
    )
  }

  it('C1 三个入口都真的取到了清单（防止切片空转成假绿）', () => {
    for (const [name, list] of Object.entries(lists)) {
      expect(list.length, `${name} 解析出 0 个编码`).toBeGreaterThan(10)
    }
  })

  it('C2 没有任何越界编码（1024 / 1025 这类文档里不存在的号）', () => {
    for (const [name, list] of Object.entries(lists)) {
      for (const code of list) {
        expect(DOC_CODES, `${name} 出现越界编码 ${code}`).toContain(code)
      }
      expect(list, `${name} 仍含 1024`).not.toContain('1024')
      expect(list, `${name} 仍含 1025`).not.toContain('1025')
    }
  })

  it('C3 每个入口内部不重复', () => {
    for (const [name, list] of Object.entries(lists)) {
      expect(new Set(list).size, `${name} 有重复编码`).toBe(list.length)
    }
  })

  it('C4 自由圈选＝文档 23 码减去 1016（无渲染器，刻意不采购）', () => {
    const all = lists['SmartstepsPanel.ALL_SERVICES']
    expect(all.length).toBe(22)
    expect(all).not.toContain('1016')
    // 其余 22 个码必须一个不少
    expect([...all].sort()).toEqual(DOC_CODES.filter((c) => c !== '1016'))
  })
})

describe('名称表：按文档 §1.6 取名', () => {
  const mapSlice = sliceBetween(PANEL, 'function getServiceName', 'return names[code]', 'SmartstepsPanel')
  const mapCodes = codesIn(mapSlice)

  it('N1 名称表里没有越界编码', () => {
    expect(mapCodes.length).toBeGreaterThan(10)
    for (const code of mapCodes) expect(DOC_CODES).toContain(code)
    expect(mapSlice).not.toContain("'1024'")
    expect(mapSlice).not.toContain("'1025'")
  })

  it('N2 1011 是「人口行业」，不是文档里不存在的「人口婚姻状态」', () => {
    expect(mapSlice).toMatch(/'1011':\s*'人口行业'/)
    expect(mapSlice).not.toContain('人口婚姻状态')
  })

  it('N3 名称表覆盖 ALL_SERVICES 的每一个码（缺了就显示「服务10xx」）', () => {
    const all = codesIn(sliceBetween(PANEL, 'const ALL_SERVICES = [', ']', 'SmartstepsPanel'))
    const missing = all.filter((c) => !mapCodes.includes(c))
    expect(missing, `这些码没有中文名：${missing.join(',')}`).toEqual([])
  })
})
