/**
 * 用户列表角色排序 + 标题行计数 —— 源码守卫（v1.13.465）
 *
 * 这两条都是「删掉/改回去不会报任何错、但产品诉求立刻失效」的约束，故用源码断言钉死：
 *
 *  ① 默认顺序 VIP 置顶
 *     🔴 一旦有人把 `users.value = sortUsersByRole(data.users)` 改回 `= data.users`，
 *        列表就退回「纯按注册时间」，VIP 客户被新注册的普通号埋在下面 —— 页面照常渲染，
 *        只有人肉看列表才能发现。
 *
 *  ② 标题行「共 N 人：VIP / 普通 / 管理员」
 *     🔴 数字必须来自后端 roleCounts（全库口径）。若有人图省事改成用 `users.length`
 *        在前端数，**筛选公司后总数会跟着变小**，指标的语义就从「注册用户数」偷偷变成
 *        「当前列表条数」，而且页面不会报错。
 *
 * 另外钉住两个易错细节：
 *  · 同角色内不许二次排序（后端 created_at DESC 已定序，前端再按名字排会打乱「新号在上」）；
 *  · `.table-title` 的 margin-bottom 必须归零，否则与 `.table-toolbar` 的间距叠加成 24px。
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(import.meta.dirname, '..')
const VUE_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/views/UsersView.vue'), 'utf8')
const UTIL_SRC = fs.readFileSync(path.resolve(ROOT, '../frontend/src/utils/userRoleOrder.js'), 'utf8')
const ROUTE_SRC = fs.readFileSync(path.resolve(ROOT, 'src/routes/users.js'), 'utf8')

/** 剥掉 HTML 与 JS/SCSS 注释 —— 否则「注释里写了这几个字」就能骗过断言 */
function stripComments(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const CLEAN = stripComments(VUE_SRC)
const TPL = CLEAN.slice(CLEAN.indexOf('<template>'), CLEAN.indexOf('<script setup>'))
const SCRIPT = CLEAN.slice(CLEAN.indexOf('<script setup>'), CLEAN.indexOf('</script>'))
const STYLE = CLEAN.slice(CLEAN.indexOf('<style'), CLEAN.indexOf('</style>'))

function after(text, marker, len = 600) {
  const i = text.indexOf(marker)
  return i < 0 ? '' : text.slice(i, i + len)
}

describe('① 默认顺序：VIP 置顶（且同角色保持后端顺序）', () => {
  it('fetchUsers 用 sortUsersByRole 包住后端结果', () => {
    expect(SCRIPT).toMatch(/users\.value\s*=\s*sortUsersByRole\(data\.users\)/)
  })

  it('🔴 不许留裸赋值 users.value = data.users（改回去就退回纯时间序）', () => {
    expect(SCRIPT).not.toMatch(/users\.value\s*=\s*data\.users\s*(;|\n)/)
  })

  it('排序函数从 utils 引入（唯一实现，⛔ 不在页面里另写一份）', () => {
    expect(SCRIPT).toMatch(/import\s*\{[^}]*sortUsersByRole[^}]*\}\s*from\s*'@\/utils\/userRoleOrder'/)
    // ⛔ 页面内不得出现第二个排序实现（就地 sort 会污染 users.value 来源数组）
    expect(SCRIPT).not.toMatch(/\.sort\(\s*\(\s*a\s*,\s*b\s*\)\s*=>\s*[^\n]*role/)
  })

  it('utils 里的优先级字面量固定为 vip → trial → admin → user', () => {
    expect(UTIL_SRC).toMatch(/ROLE_ORDER\s*=\s*\[\s*'vip'\s*,\s*'trial'\s*,\s*'admin'\s*,\s*'user'\s*\]/)
  })

  it('⛔ 同角色内不许二次排序（稳定排序靠显式 index，不比 created_at / username）', () => {
    const fn = after(UTIL_SRC, 'export function sortUsersByRole', 700)
    expect(fn).toContain('index')
    expect(fn).not.toContain('created_at')
    expect(fn).not.toContain('username')
  })
})

describe('② 标题行计数：全库口径，不得前端数数组', () => {
  it('标题与计数同处一个 flex 工具栏（右侧对齐的前提）', () => {
    expect(TPL).toMatch(/class="table-toolbar"/)
    const bar = after(TPL, 'class="table-toolbar"', 2000)
    expect(bar).toContain('table-title')
    expect(bar).toContain('table-counts')
  })

  it('四段数字都在：共 N / VIP / 普通 / 管理员', () => {
    for (const key of ['roleSummary.total', 'roleSummary.vip', 'roleSummary.normal', 'roleSummary.admin']) {
      expect(TPL, `标题行缺少 ${key}`).toContain(key)
    }
    // 「共 <b>{{ roleSummary.total }}</b> 人」——中间隔着标签与插值，实测 33 字符，留 60 余量
    expect(TPL).toMatch(/共[\s\S]{0,60}人/)
  })

  it('🔴 数字来自 roleCounts，⛔ 不是 users.length（否则筛选后总数会偷偷变小）', () => {
    const summary = after(SCRIPT, 'const roleSummary = computed', 200)
    expect(summary).toContain('summarizeRoleCounts(roleCounts.value)')
    expect(summary).not.toContain('users.value')
    expect(summary).not.toContain('users.length')
  })

  it('roleCounts 由接口整体覆盖（每次刷新不吃旧值）', () => {
    expect(SCRIPT).toMatch(/if\s*\(data\.roleCounts\)\s*\{?\s*roleCounts\.value\s*=\s*data\.roleCounts/)
  })

  it('计数变化后重算表格 max-height（窄屏会多折一行，偏移量变了）', () => {
    const w = SCRIPT.match(/watch\(\s*\[([^\]]*)\][^)]*\)/)
    expect(w, '必须存在 watch([...], recalc)').not.toBeNull()
    expect(w[1]).toContain('roleCounts')
  })

  it('可访问性：aria-label 绑到同一份文案（读屏能听到口径说明）', () => {
    expect(TPL).toMatch(/:aria-label="roleSummaryLabel"/)
    const label = after(SCRIPT, 'const roleSummaryLabel = computed', 240)
    // WCAG 2.5.3：标签必须包含可见文本
    expect(label).toContain('roleSummaryText.value')
  })

  it('.table-title 的 margin-bottom 归零（否则与 toolbar 的间距叠加成 24px）', () => {
    const title = after(STYLE, '.table-title {', 220)
    expect(title).toMatch(/margin-bottom:\s*0/)
  })
})

describe('③ 后端：roleCounts 是全表计数，不受 company 影响', () => {
  it('接口传出 roleCounts', () => {
    expect(ROUTE_SRC).toMatch(/roleCounts,\s*\/\//)
  })

  it('GROUP BY role 的统计语句不带 WHERE company（筛选只缩窄 users）', () => {
    const stmt = ROUTE_SRC.match(/`SELECT role, COUNT\(\*\) AS c FROM users GROUP BY role`/)
    expect(stmt, '找不到全表角色统计语句').not.toBeNull()
    expect(stmt[0]).not.toContain('company')
  })

  it('total 用独立 COUNT(*) 全表统计（含已停用）', () => {
    expect(ROUTE_SRC).toMatch(/roleCounts\.total\s*=\s*db\.prepare\(`SELECT COUNT\(\*\) AS c FROM users`\)/)
  })
})
