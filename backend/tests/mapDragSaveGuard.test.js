/**
 * 地图图标拖拽保存 —— 源码守卫（v1.13.469）
 *
 * 为什么必须用守卫钉住：这次的 bug 是「页面照常渲染、控制台不报错、还弹了个成功提示」，
 * 只有人肉在集团成员账号上拖一次并刷新才能发现。删掉修复代码同样不会报任何错，
 * 于是把「4 个图层 8 个处理器都必须走统一出口」写成断言。
 *
 * 钉住的点：
 *   ① 8 处 `dragend` 全部走 `applyMarkerDrag(`，⛔ 不许回退成 `marker.on('dragend', async (e) => {`
 *   ② `applyMarkerDrag` 里失败分支必须 `marker.setLatLng(` 回滚 + `ElMessage.error(`
 *   ③ ⛔ 任何 `await xStore.updateX(...)` 之后 200 字符内不许直接 `ElMessage.success`
 *   ④ `utils/mapMarkerDrag.js`：只读行跳过确认、`success === false` 判失败、仅成功才推进 row
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(import.meta.dirname, '..')
const MAP_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/MapView.vue'), 'utf8')
const HELPER_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/utils/mapMarkerDrag.js'), 'utf8')

/** 剥 JS/HTML 注释（否则注释里写「ElMessage.success」就能骗过断言） */
function stripComments(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const CLEAN_MAP = stripComments(MAP_SRC)
const CLEAN_HELPER = stripComments(HELPER_SRC)
const SCRIPT = CLEAN_MAP.slice(CLEAN_MAP.indexOf('<script setup>'), CLEAN_MAP.indexOf('</script>'))

function countOf(text, needle) {
  return text.split(needle).length - 1
}

describe('MapView · 8 个拖拽处理器统一出口', () => {
  it('旧模板（async 内联 + 无条件成功）已清零', () => {
    expect(countOf(SCRIPT, "marker.on('dragend', async (e) => {")).toBe(0)
  })

  it('8 处 dragend 全部走 applyMarkerDrag', () => {
    expect(countOf(SCRIPT, "marker.on('dragend', (e) => applyMarkerDrag({")).toBe(8)
    expect(countOf(SCRIPT, 'save: (lat, lng) =>')).toBe(8)
  })

  it('四个图层各自都接到了自己的 store（防漏改某一层）', () => {
    expect(countOf(SCRIPT, 'markerStore.updateMarker(')).toBeGreaterThanOrEqual(2)
    expect(countOf(SCRIPT, 'competitorStore.updateCompetitor(')).toBeGreaterThanOrEqual(2)
    expect(countOf(SCRIPT, 'brandStoreStore.updateBrandStore(')).toBeGreaterThanOrEqual(2)
    expect(countOf(SCRIPT, 'shoppingCenterStore.updateShoppingCenter(')).toBeGreaterThanOrEqual(2)
  })

  it('🔴 失败必回滚 + 必显示后端 message（否则就是本 bug 原样复发）', () => {
    const i = SCRIPT.indexOf('const applyMarkerDrag = async (')
    expect(i).toBeGreaterThan(-1)
    // 只截到函数自身结束（`\n}` 列 0），⛔ 别用固定长度 —— 会把函数后面的代码一起截进来误判
    const end = SCRIPT.indexOf('\n}\n', i)
    const body = SCRIPT.slice(i, end + 2)
    expect(body).toContain("if (res.status === 'ok')")
    expect(body).toContain('marker.setLatLng([Number(row.latitude), Number(row.longitude)])')
    expect(body).toContain('ElMessage.error(res.message || ')
    // 成功只弹在 ok 分支里
    const okBranch = body.slice(body.indexOf("if (res.status === 'ok')"), body.indexOf("if (res.status === 'noop')"))
    expect(okBranch).toContain('ElMessage.success(okText)')
    const errBranch = body.slice(body.indexOf('} else {', body.indexOf("if (res.status === 'locked')")))
    expect(errBranch).not.toContain('ElMessage.success')
  })

  it('⛔ 不存在「updateX 之后 200 字符内直接 success」的写法', () => {
    const re = /update(?:Marker|Competitor|BrandStore|ShoppingCenter)\([^\n]*\n\s*ElMessage\.success/g
    expect(re.test(SCRIPT)).toBe(false)
  })
})

describe('utils/mapMarkerDrag.js · 判据口径', () => {
  it('只读镜像行跳过确认框（免得「先问再拒」）', () => {
    expect(CLEAN_HELPER).toContain('Number(row?.sync_readonly) === 1')
    expect(CLEAN_HELPER).toContain('if (!readonly && typeof confirm === ');
  })

  it('两种失败形态都要判：抛异常 + {success:false}', () => {
    expect(CLEAN_HELPER).toContain('res.success === false')
    expect(CLEAN_HELPER).toContain('catch (e)')
  })

  it('失败分支 ⛔ 不推进基线，成功分支才写 row', () => {
    const errIdx = CLEAN_HELPER.indexOf("return { status: 'error'")
    const okIdx = CLEAN_HELPER.indexOf("return { status: 'ok'")
    expect(errIdx).toBeGreaterThan(-1)
    // 状态返回前不得出现 row.latitude 赋值
    expect(CLEAN_HELPER.slice(0, errIdx)).not.toContain('row.latitude =')
    // ok 之前必须已经推进
    expect(CLEAN_HELPER.slice(0, okIdx)).toContain('row.latitude =')
  })

  it('阈值仍是 1e-4（约 11 米），改成 0 会让手抖都触发写库', () => {
    expect(CLEAN_HELPER).toContain('export const DRAG_EPSILON = 0.0001')
  })
})
