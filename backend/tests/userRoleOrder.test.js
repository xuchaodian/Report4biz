/**
 * 用户列表角色排序 / 角色分布汇总 —— v1.13.465
 *
 * 需求原文：
 *   ① 管理员-用户管理-「用户列表」显示顺序，VIP 用户默认显示在最上方；
 *   ② 「用户列表」标题行右侧显示注册用户数（VIP 用户数 / 普通用户数）。
 *
 * 被锁的三件事：
 *   A. 排序优先级 vip → trial → admin → user，**同角色保持入参顺序**（后端 created_at DESC）；
 *   B. 汇总口径 vip 数含 trial（与 UI「VIP 家族」金色标签一致），且 三段和 ≡ total；
 *   C. 纯函数不改入参、不抛异常（`users` 里 role 可能缺失/为 null）。
 */
import { describe, it, expect } from 'vitest'
import {
  ROLE_ORDER,
  roleWeight,
  sortUsersByRole,
  summarizeRoleCounts
} from '../../frontend/src/utils/userRoleOrder.js'

const rows = (list) => list.map((r) => r.username)

describe('① 排序：VIP → 试用 → 管理员 → 普通', () => {
  it('四态混排后顺序正确（VIP 真在最上方，管理员不抢占首位）', () => {
    const input = [
      { username: 'u1', role: 'user' },
      { username: 'a1', role: 'admin' },
      { username: 't1', role: 'trial' },
      { username: 'v1', role: 'vip' },
      { username: 'u2', role: 'user' },
      { username: 'v2', role: 'vip' }
    ]
    expect(rows(sortUsersByRole(input))).toEqual(['v1', 'v2', 't1', 'a1', 'u1', 'u2'])
  })

  it('🔴 同角色内部保持入参顺序（后端已按注册时间倒序，前端不许再乱序）', () => {
    const input = [
      { username: 'v_first', role: 'vip' },
      { username: 'u_first', role: 'user' },
      { username: 'v_second', role: 'vip' }
    ]
    expect(rows(sortUsersByRole(input))).toEqual(['v_first', 'v_second', 'u_first'])
  })

  it('未知 / 缺失角色一律垫底，且彼此仍保持入参顺序', () => {
    const input = [
      { username: 'x1', role: 'guest' },
      { username: 'vip1', role: 'vip' },
      { username: 'x2' },
      { username: 'u1', role: 'user' },
      { username: 'x3', role: null }
    ]
    expect(rows(sortUsersByRole(input))).toEqual(['vip1', 'u1', 'x1', 'x2', 'x3'])
  })

  it('⛔ 不修改入参数组（sort 就地排序会污染 users.value 的来源）', () => {
    const input = [{ username: 'u1', role: 'user' }, { username: 'v1', role: 'vip' }]
    const snapshot = rows(input)
    const out = sortUsersByRole(input)
    expect(rows(input)).toEqual(snapshot)
    expect(out).not.toBe(input)
  })

  it('非数组入参返回空数组（接口异常时不要炸掉整个页面）', () => {
    expect(sortUsersByRole(undefined)).toEqual([])
    expect(sortUsersByRole(null)).toEqual([])
    expect(sortUsersByRole({ users: [] })).toEqual([])
  })

  it('roleWeight 覆盖四态，未知角色权重最大', () => {
    expect(ROLE_ORDER).toEqual(['vip', 'trial', 'admin', 'user'])
    expect(roleWeight('vip')).toBeLessThan(roleWeight('trial'))
    expect(roleWeight('trial')).toBeLessThan(roleWeight('admin'))
    expect(roleWeight('admin')).toBeLessThan(roleWeight('user'))
    expect(roleWeight('user')).toBeLessThan(roleWeight('guest'))
    expect(roleWeight(undefined)).toBe(roleWeight('guest'))
  })
})

describe('② 汇总：VIP(含试用) / 普通 / 管理员，三段和 ≡ 总数', () => {
  it('生产真实分布（vip 6 / user 40 / admin 1 / 共 47）', () => {
    expect(summarizeRoleCounts({ vip: 6, trial: 0, admin: 1, user: 40, total: 47 }))
      .toEqual({ vip: 6, normal: 40, admin: 1, total: 47 })
  })

  it('🔴 试用计入 VIP 一侧（与列表金色标签「VIP家族」同口径）', () => {
    expect(summarizeRoleCounts({ vip: 3, trial: 2, admin: 1, user: 10, total: 16 }))
      .toEqual({ vip: 5, normal: 10, admin: 1, total: 16 })
  })

  it('后端未给 total 时用分项之和兜底', () => {
    expect(summarizeRoleCounts({ vip: 1, admin: 1, user: 2 }))
      .toEqual({ vip: 1, normal: 2, admin: 1, total: 4 })
  })

  it('后端 total 大于分项和 ⇒ 差额（other / 未来新角色）并入普通，绝不出现对不上账', () => {
    const s = summarizeRoleCounts({ vip: 2, admin: 1, user: 5, other: 3, total: 11 })
    expect(s).toEqual({ vip: 2, normal: 8, admin: 1, total: 11 })
    expect(s.vip + s.normal + s.admin).toBe(s.total)
  })

  it('脏值（undefined / null / 负数 / 非数字 / 字符串数字）不外溢成 NaN', () => {
    expect(summarizeRoleCounts({})).toEqual({ vip: 0, normal: 0, admin: 0, total: 0 })
    expect(summarizeRoleCounts(undefined)).toEqual({ vip: 0, normal: 0, admin: 0, total: 0 })
    expect(summarizeRoleCounts({ vip: -5, admin: null, user: '7', total: 'abc' }))
      .toEqual({ vip: 0, normal: 7, admin: 0, total: 7 })
    expect(Number.isNaN(summarizeRoleCounts({ vip: 'x' }).total)).toBe(false)
  })

  it('除零场景：全 0 时 total 为 0（标题行显示「共 0 人」，不显示 NaN）', () => {
    expect(summarizeRoleCounts({ vip: 0, trial: 0, admin: 0, user: 0, total: 0 }).total).toBe(0)
  })
})
