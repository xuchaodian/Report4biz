/**
 * 「AI 选址建议」本地缓存守卫 —— v1.13.451
 *
 * 立项背景（徐工 2026-12-03）：同一笔订单的 AI 建议重复点击会重复计费
 * （实测约 ¥0.014/次，服务端无缓存）。方案 A＝本地缓存复用，不动后端。
 *
 * 本文件钉死三条**会出事故**的判据：
 *   A. 同订单 + 同品牌 ⇒ 命中（这是要省的钱）
 *   B. 品牌变了 ⇒ 不命中（业态口径不同，旧结论不可信）
 *   C. 🔴 换账号 ⇒ 不命中（v1.13.198 跨账号串档事故的同构问题：
 *      key 必须按 uid 隔离，⛔ 不许退回 admin/全局档）
 * 外加：空内容不写（否则失败被固化成结论）、过期版本失效、超量淘汰、坏 JSON 不抛错。
 */
import { describe, it, expect, beforeEach } from 'vitest'

/** 最小 localStorage 桩：只实现被测代码用到的三个方法 */
class MemStore {
  constructor() { this.m = new Map() }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null }
  setItem(k, v) { this.m.set(k, String(v)) }
  removeItem(k) { this.m.delete(k) }
  clear() { this.m.clear() }
  get size() { return this.m.size }
}

let mod

beforeEach(async () => {
  globalThis.localStorage = new MemStore()
  globalThis.sessionStorage = new MemStore()
  // 每次重新 import 拿全新的模块实例（模块内无状态，主要为拿到干净的 CACHE_VERSION）
  mod = await import('../../frontend/src/utils/aiAdviceCache.js')
})

function loginAs(uid) {
  globalThis.sessionStorage.setItem('userId', String(uid))
}

describe('aiAdviceCache：命中与失效', () => {
  it('A. 同订单 + 同品牌 ⇒ 命中，且内容/时间原样返回', () => {
    loginAs(26)
    const ok = mod.writeCachedAdvice(1001, { text: '这家店适合做日式快餐', brand: '食其家', category: '日式牛肉饭快餐' })
    expect(ok).toBe(true)
    const hit = mod.readCachedAdvice(1001, '食其家')
    expect(hit).not.toBeNull()
    expect(hit.text).toBe('这家店适合做日式快餐')
    expect(hit.category).toBe('日式牛肉饭快餐')
    expect(typeof hit.ts).toBe('number')
  })

  it('A2. 门店名/品牌大小写与空格差异按归一化无关（brand 只做严格串比，不做猜测）', () => {
    loginAs(26)
    mod.writeCachedAdvice(1001, { text: 'x', brand: '食其家', category: '快餐' })
    // 空品牌 ⇒ 与已存的「食其家」不是同一口径 ⇒ 不命中（保守，宁可再生一次）
    expect(mod.readCachedAdvice(1001, '')).toBeNull()
  })

  it('B. 品牌变了 ⇒ 不命中（业态口径不同，旧结论不可信）', () => {
    loginAs(26)
    mod.writeCachedAdvice(1001, { text: '日式快餐建议', brand: '食其家', category: '日式牛肉饭快餐' })
    expect(mod.readCachedAdvice(1001, '滨寿司')).toBeNull()
  })

  it('🔴 C. 换账号 ⇒ 不命中（缓存按 uid 命名空间隔离）', () => {
    loginAs(26)
    mod.writeCachedAdvice(1001, { text: 'A 账号的私有结论', brand: '食其家', category: '快餐' })
    expect(mod.readCachedAdvice(1001, '食其家')).not.toBeNull()

    // 换标签页/换账号：sessionStorage.userId 变了
    loginAs(99)
    expect(mod.readCachedAdvice(1001, '食其家')).toBeNull()
  })

  it('C2. 取不到 uid ⇒ 落到 anon 档，⛔ 不落进任何真实账号', () => {
    loginAs(26)
    mod.writeCachedAdvice(1001, { text: 'x', brand: '食其家', category: '快餐' })
    globalThis.sessionStorage.clear()
    expect(mod.readCachedAdvice(1001, '食其家')).toBeNull()
    // 写进 anon 档，也不该被真实账号读到
    mod.writeCachedAdvice(2002, { text: 'anon', brand: '食其家', category: '快餐' })
    loginAs(26)
    expect(mod.readCachedAdvice(2002, '食其家')).toBeNull()
  })

  it('不同订单 id 互不影响（1 公里那单不能顶替 3 公里那单）', () => {
    loginAs(26)
    mod.writeCachedAdvice(1001, { text: '半径1km结论', brand: '食其家', category: '快餐' })
    mod.writeCachedAdvice(1002, { text: '半径3km结论', brand: '食其家', category: '快餐' })
    expect(mod.readCachedAdvice(1001, '食其家').text).toBe('半径1km结论')
    expect(mod.readCachedAdvice(1002, '食其家').text).toBe('半径3km结论')
  })
})

describe('aiAdviceCache：写入边界', () => {
  it('空内容 / 纯空白 ⇒ 不写（否则「AI 未返回内容」被固化成结论）', () => {
    loginAs(26)
    expect(mod.writeCachedAdvice(1, { text: '', brand: 'x', category: 'y' })).toBe(false)
    expect(mod.writeCachedAdvice(2, { text: '   ', brand: 'x', category: 'y' })).toBe(false)
    expect(mod.readCachedAdvice(1, 'x')).toBeNull()
    expect(mod.readCachedAdvice(2, 'x')).toBeNull()
  })

  it('缺 purchaseId ⇒ 不读也不写（⛔ 不许退化成「按门店名」共享）', () => {
    loginAs(26)
    expect(mod.writeCachedAdvice(null, { text: 'x', brand: 'x', category: 'y' })).toBe(false)
    expect(mod.readCachedAdvice(undefined, 'x')).toBeNull()
    expect(mod.readCachedAdvice('', 'x')).toBeNull()
  })

  it('超过 30 条按写入时间淘汰最旧，且不动最新一条', () => {
    loginAs(26)
    for (let i = 1; i <= 35; i++) {
      mod.writeCachedAdvice(i, { text: 't' + i, brand: 'b', category: 'c' })
    }
    expect(mod.readCachedAdvice(1, 'b')).toBeNull()      // 最旧，已被淘汰
    expect(mod.readCachedAdvice(35, 'b').text).toBe('t35') // 最新，必须还在
  })

  it('版本号不符 ⇒ 不命中（提示词改了旧建议不可比）', () => {
    loginAs(26)
    mod.writeCachedAdvice(1001, { text: 'x', brand: '食其家', category: '快餐' })
    // 手动把条目版本改掉，模拟"上一版缓存"
    const raw = JSON.parse(globalThis.localStorage.getItem('aiAdviceCache_v1_26'))
    raw.items.find(x => String(x.id) === '1001').v = mod.CACHE_VERSION - 1
    globalThis.localStorage.setItem('aiAdviceCache_v1_26', JSON.stringify(raw))
    expect(mod.readCachedAdvice(1001, '食其家')).toBeNull()
  })

  it('坏 JSON / 结构被写坏 ⇒ 不抛错，按空处理', () => {
    loginAs(26)
    globalThis.localStorage.setItem('aiAdviceCache_v1_26', '{oops')
    expect(mod.readCachedAdvice(1001, '食其家')).toBeNull()
    expect(() => mod.writeCachedAdvice(1001, { text: 'ok', brand: '食其家', category: 'c' })).not.toThrow()
    expect(mod.readCachedAdvice(1001, '食其家').text).toBe('ok')
  })

  it('localStorage 写入失败（配额满）⇒ 返回 false，⛔ 不抛错打断主流程', () => {
    loginAs(26)
    globalThis.localStorage = {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError') },
      removeItem: () => {}
    }
    expect(() => mod.writeCachedAdvice(1001, { text: 'x', brand: 'b', category: 'c' })).not.toThrow()
    expect(mod.writeCachedAdvice(1001, { text: 'x', brand: 'b', category: 'c' })).toBe(false)
  })
})
