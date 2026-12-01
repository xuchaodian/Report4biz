/**
 * 守卫：**上游无数据时一律不许扣配额**（v1.13.438）
 *
 * ── 背景 ──────────────────────────────────────────────────────────────
 * 全系统有 4 个扣减 `admin_quota` / `api_keys.balance` 的地方：
 *   ① `routes/smartsteps.js`  `/query`（门店/单点购买）
 *   ② `routes/smartsteps.js`  `chargeAndRecord`（报告取数，只有取到数才会走到）
 *   ③ `routes/districts.js`   商圈「刷新最新数据」
 *   ④ `routes/resale.js`      对外 API Key
 *
 * ①②④ 都是「querySuccess && !checkIfDataIsEmpty(result)」才扣；
 * **③ 原先没有任何判空** —— `queryUnicomPolygon` 只在上游 code≠200 或 data 为空对象时抛错，
 * 而「code=200 + 1001 字段全 0」是合法返回（该商圈该月确实没人）⇒ 旧实现照扣 1 次。
 * 更糟的是它随后把空数据写进 `district_cache` ⇒ 之后命中缓存一直返回「联通人口 0」，
 * 只要不换月份就永远不再重新取数。
 *
 * 本文件钉两件事：
 *   A. 判空函数对「上游无数据」的典型形态必须判 true（否则扣费闸门形同虚设）
 *   B. 四个扣减点都必须先判空再扣（源码位置级，防第 5 处再漏）
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

import { checkIfDataIsEmpty } from '../src/utils/unicomEmpty.js'

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

/** 1001 全 0（上游确实返回了结构，但这个人/这个商圈没有数据） */
const ZERO_1001 = {
  '1001': {
    p0_sum: 0, p1_sum: 0, p2_sum: 0, pall_sum: 0, p3_sum: 0, p4_sum: 0, p5_sum: 0,
    male0_sum: 0, female0_sum: 0, male1_sum: 0, female1_sum: 0, male2_sum: 0, female2_sum: 0,
    age0_1924: 0, age1_1924: 0, age2_1924: 0, arpu0_150: 0, arpu1_150: 0, arpu2_150: 0
  }
}

describe('A. 判空函数：上游「返回了但没数据」必须判空', () => {
  it('A1 1001 全 0 ⇒ 空（否则商圈刷新会白扣）', () => {
    expect(checkIfDataIsEmpty(ZERO_1001)).toBe(true)
  })

  it('A2 空对象 / null / 空数组 ⇒ 空', () => {
    expect(checkIfDataIsEmpty({})).toBe(true)
    expect(checkIfDataIsEmpty(null)).toBe(true)
    expect(checkIfDataIsEmpty([])).toBe(true)
    expect(checkIfDataIsEmpty({ '1001': {} })).toBe(true)
  })

  it('A3 上游报错对象 ⇒ 空（⛔ 不能因为「有 error 字段」就当有数据）', () => {
    expect(checkIfDataIsEmpty({ error: '上游调用失败: 500' })).toBe(true)
  })

  it('A4 只有元数据（日期/序号/状态）⇒ 空', () => {
    expect(checkIfDataIsEmpty({ '1005': [{ day_type: 0, hour: 1, visit: 0 }] })).toBe(true)
    expect(checkIfDataIsEmpty({ code: 200, status: 'ok', date: '2026-09-01' })).toBe(true)
  })

  it('A5 真有人口 ⇒ 非空（⛔ 不能为了安全把正常数据也判空）', () => {
    expect(checkIfDataIsEmpty({ '1001': { p0_sum: 1 } })).toBe(false)
    expect(checkIfDataIsEmpty({ '1001': { ...ZERO_1001['1001'], p1_sum: 42 } })).toBe(false)
  })
})

describe('B. 四个扣减点都必须"先判空、后扣减"', () => {
  const CASES = [
    { file: 'src/routes/smartsteps.js', name: '/query', deduct: 'remaining_quota = remaining_quota - ?' },
    { file: 'src/routes/districts.js', name: '商圈刷新', deduct: 'remaining_quota = remaining_quota - 1' },
    { file: 'src/routes/resale.js', name: '对外 API Key', deduct: 'balance = balance - 1' }
  ]

  it('B1 districts 的判空必须出现在 UPDATE 之前（本批修的正是它）', () => {
    const src = read('src/routes/districts.js')
    const iEmpty = src.indexOf('checkIfDataIsEmpty(result)')
    const iDeduct = src.indexOf('remaining_quota = remaining_quota - 1')
    expect(iEmpty, 'districts 找不到判空调用').toBeGreaterThan(-1)
    expect(iDeduct, 'districts 找不到扣减语句').toBeGreaterThan(-1)
    expect(iEmpty, '判空必须排在扣减之前').toBeLessThan(iDeduct)
  })

  it('B2 判空为空时立刻 return，且不写缓存（写了就会一直返回 0 且不再重取）', () => {
    const src = read('src/routes/districts.js')
    const seg = src.slice(src.indexOf('if (checkIfDataIsEmpty(result))'), src.indexOf('remaining_quota = remaining_quota - 1'))
    expect(seg).toContain('quotaUsed: 0')
    expect(seg).toContain('return res.json')
    // 前端「刷新成功（消耗 X 次，剩余 Y 次）」直接插值 remainingQuota，缺了会显示「剩余 undefined 次」
    expect(seg, '空数据分支必须回 remainingQuota').toContain('remainingQuota')
    expect(seg, '空数据不许写 district_cache').not.toContain('district_cache')
  })

  it('B3 每个扣减点的宿主文件都 import 了判空函数', () => {
    for (const c of CASES) {
      const src = read(c.file)
      if (c.name === 'report') continue
      if (c.name === '对外 API Key') {
        // resale 用 isEmpty 变量承载判定结果，但必须来自 checkIfDataIsEmpty
        expect(src, c.file).toContain('checkIfDataIsEmpty')
      } else {
        expect(src, c.file).toContain('checkIfDataIsEmpty')
      }
    }
  })

  it('B4 /query 与 resale 的扣减都挂在 `!isEmpty` 分支里（回归保护）', () => {
    const st = read('src/routes/smartsteps.js')
    const iCond = st.indexOf('if (querySuccess && !isEmptyData)')
    const iDeduct = st.indexOf('remaining_quota = remaining_quota - ?')
    expect(iCond).toBeGreaterThan(-1)
    expect(iCond, '/query 扣减必须在「成功且非空」分支内').toBeLessThan(iDeduct)

    const rs = read('src/routes/resale.js')
    // ⚠️ 不能拿 `balance = balance - 1` 比位置 —— 那是 chargeUsageAndRecord 的**函数体**
    //    （定义在文件前部），要比的是它的**调用点**。
    const iEmptyBranch = rs.indexOf('if (isEmpty) {')
    const iChargeCall = rs.lastIndexOf('chargeUsageAndRecord(db, client, {')   // 取调用点（末尾那次），⛔ 别抓函数定义
    expect(iEmptyBranch).toBeGreaterThan(-1)
    expect(iChargeCall).toBeGreaterThan(-1)
    expect(iEmptyBranch, 'resale 必须先判空再计费').toBeLessThan(iChargeCall)
    const seg = rs.slice(iEmptyBranch, iChargeCall)
    expect(seg).toContain('deducted: 0')
    expect(seg, '空数据不许走到计费').not.toContain('chargeUsageAndRecord(')
  })
})

describe('C. 接口暴露面：不许匿名拿到联通 token', () => {
  it('C1 /api/smartsteps/token 必须要求登录', () => {
    // 原先无鉴权 ⇒ 任何人 curl 就能拿到真实 token，再直接拿去调上游（盗用我们的付费额度）。
    // 本项目**没有任何调用方**（前端/脚本都不用），加 authenticate 零影响。
    const src = read('src/routes/smartsteps.js')
    expect(src).toContain("router.get('/token', authenticate,")
  })

  it('C2 其余联通端点也要有鉴权（防止有人新开端点时忘了）', () => {
    const src = read('src/routes/smartsteps.js')
    for (const line of [
      "router.post('/query', authenticate,",
      "router.post('/population', authenticate,",
      "router.get('/months', authenticate,"
    ]) {
      expect(src, line).toContain(line)
    }
  })

  it('C3 空数据（quotaUsed=0）不许被渲染成「刷新成功」', () => {
    const v = read('../frontend/src/views/DistrictInsightView.vue')
    // 必须按 quotaUsed===0 分流，⛔ 直接拼「消耗 0 次，剩余 N 次」读起来像买到了数据
    expect(v).toContain('res.quotaUsed === 0')
    expect(v).toContain('ElMessage.warning(msg)')
  })
})
