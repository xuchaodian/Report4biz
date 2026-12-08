/**
 * 「门店对比」按分析半径筛店 —— v1.13.468 源码守卫
 *
 * 需求（徐工）：
 *   ① 去掉「半径X公里门店对比」弹窗里那句「（用于计算圆内门店与竞品数量）」；
 *   ② 设置分析半径后，门店列表框**只显示购买过该半径的门店**。
 * 拍板口径（三问）：
 *   · 半径控件改成**下拉**，选项只列「库里真有数据」的档位（320 档不是 500 的整数倍，
 *     原来的 min=0.5/step=0.5 数字框根本选不到它）；
 *   · 被筛掉的店要给数字（「已隐藏 N 家」），否则用户以为门店丢了；
 *   · 切换半径时把不符合的**已选门店移除并提示** —— 已选门店无条件置顶显示，
 *     不清就会出现「已选 3 家、2 家整列无数据」，用户会以为自己选错了店。
 *
 * ⚠️ 本文件是「正则扫源码」型守卫，按既有铁律必须配切片断言（见 MEMORY §6.42 附近）：
 *   断言尽量落在**函数体内**，不落在「全文任意位置出现过某词」上，否则注释一改就假红/假绿。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const FILE = path.join(REPO, 'frontend/src/views/DataView.vue')

const RAW = fs.readFileSync(FILE, 'utf8')
/** 剥注释（行注释 + 块注释）—— 说明文字里出现的同名词不能参与断言 */
const strip = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
const SRC = strip(RAW)

/** 切出从 from 开始、到 to 结束（含）的那一段；找不到直接失败，避免"切不到=空串=断言真空" */
function block(from, to) {
  const i = SRC.indexOf(from)
  expect(i, `找不到锚点：${from}`).toBeGreaterThan(-1)
  const j = SRC.indexOf(to, i)
  expect(j, `找不到结束锚点：${to}（起始：${from}）`).toBeGreaterThan(i)
  return SRC.slice(i, j + to.length)
}

const TEMPLATE = SRC.slice(0, SRC.indexOf('<script'))
const SCRIPT = SRC.slice(SRC.indexOf('<script'))

describe('门店对比：弹窗文案与半径控件', () => {
  it('① 那句「用于计算圆内门店与竞品数量」必须已移除', () => {
    expect(SRC).not.toContain('用于计算圆内门店与竞品数量')
    expect(SRC).not.toContain('用于计算圈内门店与竞品数量')
  })

  it('② 分析半径改成下拉，且选项来自 storeCompareRadiusOptions', () => {
    const sel = block('<el-select v-model="storeCompareRadius"', '</el-select>')
    expect(sel, '下拉里没有遍历选项').toContain('v-for="r in storeCompareRadiusOptions"')
    expect(sel, '选项必须显示成公里').toContain('formatKm(r * 1000)')
  })

  it('②b 不再用数字输入框绑 storeCompareRadius（否则 320 档永远选不到）', () => {
    expect(SRC).not.toMatch(/el-input-number[^>]*v-model="storeCompareRadius"/)
  })

  it('③ 无数据时给空状态，不能只留一个空列表框', () => {
    expect(TEMPLATE).toContain('当前账号还没有联通人口购买记录')
    expect(TEMPLATE).toMatch(/v-if="!storeCompareRadiusOptions\.length"/)
  })
})

describe('门店对比：列表只保留「买过该半径」的门店', () => {
  it('④ 筛选函数里必须调用 storeHasRadius（关键词之外的第二道过滤）', () => {
    const fn = block('const storeCompareFiltered = computed(', '\n})')
    expect(fn, '筛选没做半径判断 ⇒ 会列出注定"无数据"的店').toContain('storeHasRadius(s, radiusM)')
    // 判据要在 push 之前——放在 push 之后等于白写
    expect(fn.indexOf('storeHasRadius(s, radiusM)')).toBeLessThan(fn.indexOf('result.push(s)'))
  })

  it('⑤ 被隐藏的数量要单独算出来并在模板上显示', () => {
    expect(SCRIPT).toContain('const storeCompareHiddenCount = computed(')
    expect(TEMPLATE).toContain('storeCompareHiddenCount')
    expect(TEMPLATE).toContain('已隐藏')
  })

  it('⑥ storeHasRadius 用 ±1 米（浮点误差），⛔ 不许改成 ±500 容差', () => {
    const fn = block('function storeHasRadius(', '\n}')
    // 320 * 1000 会得到 320.00000000000006 ⇒ 允许 1 米误差吃掉浮点尾巴
    expect(fn, '缺少 ±1 米的浮点容错').toMatch(/<=\s*1\b/)
    // 「开始分析」那套 ±500 是"容忍相邻档"，用在这里会把 0.5 档的店放进来再用 1 公里的数据
    expect(fn, '⛔ 用了 500 米容差，会把相邻档的门店也列出来').not.toMatch(/\b500\b/)
  })

  it('⑦ 半径选项只取「确实有门店买过」的档位（依赖后端 radii）', () => {
    const opts = block('const storeCompareRadiusOptions = computed(', '\n})')
    expect(opts, '选项没读后端的 radii').toContain('info.radii')
    expect(opts, '选项没做升序').toMatch(/\.sort\(/)
    expect(opts, '选项没换算成公里').toMatch(/\/\s*1000/)
  })
})

describe('门店对比：切换半径要清掉不合规的已选门店', () => {
  it('⑧ 有 prune 函数，并且真的会提示移除了哪几家', () => {
    const fn = block('function pruneStoreCompareSelected(', '\n}')
    expect(fn, '没有移除逻辑').toMatch(/storeCompareSelected\.value\s*=\s*storeCompareSelected\.value\.filter/)
    expect(fn, '静默移除会让用户不知道自己的选择没了').toContain('ElMessage.info')
  })

  it('⑨ watch(storeCompareRadius) 必须调 prune（否则已选里留着注定无数据的店）', () => {
    const w = block('watch(storeCompareRadius,', '\n})')
    expect(w).toContain('pruneStoreCompareSelected')
  })

  it('⑨b watch 只在「选择门店」这一步、弹窗打开时才清（避免对着没显示的界面弹 Toast）', () => {
    const w = block('watch(storeCompareRadius,', '\n})')
    expect(w).toContain('storeCompareVisible.value')
    expect(w).toContain('storeCompareStep.value')
  })

  it('⑩ 默认半径不再是写死的 2 公里，而是「就近可用档位」', () => {
    const dlg = block('const showStoreCompareDialog = (', '\n}')
    expect(dlg, '默认值仍写死 2 公里 ⇒ 库里没这档时下拉是空的').not.toMatch(/storeCompareRadius\.value\s*=\s*2\b/)
    expect(dlg).toMatch(/storeCompareRadius\.value\s*=\s*pickCompareRadius\(/)
  })
})

describe('门店对比：半径显示的取整规则', () => {
  it('⑪ formatKm 不能用「按 100 米取整」——320 会被显示成 0.3 公里', () => {
    const fn = block('function formatKm(', '\n}')
    expect(fn, '仍是旧的 round(n/100)/10 实现').not.toMatch(/Math\.round\(n\s*\/\s*100\)/)
    expect(fn, '改成保留两位小数').toContain('toFixed(2)')
  })

  it('⑫ 米数换算必须取整（0.32*1000 有浮点尾巴，直接进匹配会偏）', () => {
    const fn = block('const startStoreCompare = async (', '\n}\n')
    expect(fn, '没铺到取整').toMatch(/radiusM\s*=\s*Math\.round\(/)
  })
})
