/**
 * 销售预测：半径竞品/自有门店计数 —— **唯一实现**（v1.13.436）
 *
 * ── 为什么要有这个模块 ────────────────────────────────────────────────
 * 销售预测的 500m 竞品数（特征 `comp500`）原先直接 `SELECT ... FROM competitors`
 * 按 user_id 全量取，**完全绕过了品牌竞品映射**（344~435 已把其余读点全部收窄）。
 * 后果：一个账号同时有滨寿司与食其家时，滨寿司门店的 comp500 里混进了食其家的竞品，
 * 于是「竞争越密、坪效越低」这条关系被噪声稀释 —— 训练与推理两头都偏。
 *
 * 铁律（与 competitorScope.js 同一治理思路）：
 *   · ⛔ 本文件不自己解析映射，一律 `resolveCompBrands(db, userId, myBrand)`；
 *   · 未配置 / 品牌不属于该账号 ⇒ null ⇒ 不拼 WHERE ⇒ 老行为**逐字节不变**；
 *   · 已配置但空集 ⇒ `AND 1 = 0` ⇒ 真 0 家（⛔ 不得被当成「无竞品」去走绿灯逻辑）；
 *   · **训练与推理必须同口径**：训练用「该门店自己的品牌」，推理用「候选店品牌」。
 *     这正是本模块被抽出来的原因 —— 两处各写一份必然分叉（432 的教训）。
 *
 * ── admin 口径说明 ───────────────────────────────────────────────────
 * `isAdmin` 时竞品取**全库**（不加 user_id），但映射仍按**本账号**（admin 自己）解析。
 * 因为 `resolveCompBrands` 内部有「品牌必须属于该账号 markers」的 owns 闸门：
 *   · admin 自己门店里有这个品牌 + 配了映射 ⇒ 收窄（合理，品牌白名单是全局有效的）；
 *   · 品牌属于别的用户（admin 门店里没有）⇒ null ⇒ 全量（保守，⛔ 不误杀别人家的竞品）。
 */
import { normalizeBrand } from './storeDedup.js'
import { resolveCompBrands, competitorWhere, scopeCacheKey } from './competitorScope.js'

const EARTH_R = 6371000

/** 以圆心预建距离函数（cos 只算一次，批量过滤时省三角函数） */
function makeDist(lat, lng) {
  const cos0 = Math.cos(lat * Math.PI / 180)
  return (la, lo) => {
    const dLat = (la - lat) * Math.PI / 180
    const dLng = (lo - lng) * Math.PI / 180
    const a = Math.sin(dLat / 2) ** 2 + cos0 * Math.cos(la * Math.PI / 180) * Math.sin(dLng / 2) ** 2
    return 2 * EARTH_R * Math.asin(Math.sqrt(a))
  }
}

/**
 * 解析「这家门店」生效的竞品口径。
 * @returns {{compBrands: null|string[], scoped: boolean}}
 *   scoped=true  ⇒ 已按映射收窄（compBrands 可能为空数组 = 明确 0 家）
 *   scoped=false ⇒ 全量（未配置 / 无品牌 / 品牌不属于该账号）
 */
export function compScopeForStore(db, userId, myBrand) {
  const brand = String(myBrand ?? '').trim()
  if (!brand) return { compBrands: null, scoped: false }
  try {
    const compBrands = resolveCompBrands(db, Number(userId), brand)
    return { compBrands, scoped: Array.isArray(compBrands) }
  } catch (e) {
    // 映射表缺表/脏数据 ⇒ 退回全量（宁可算多，不可算错）
    console.error('[forecastNearby] 竞品口径解析失败，退回全量:', e.message)
    return { compBrands: null, scoped: false }
  }
}

/**
 * 半径内的竞品数与自有门店数。
 *
 * ── v1.13.451 自有门店（`my`）也收窄到**同品牌** ──────────────────────────
 * 业主口径（2026-12-03）：「不同业态的自有品牌完全不涉及互相蚕食，比如日式牛肉饭快餐
 *   与寿司即使开在隔壁也不会蚕食」。这与 storeDedup.js 的既有铁律同源 ——
 *   **去重与蚕食都只在同一品牌内判定**（跨品牌同址既不算重复，也不算蚕食）。
 *   原实现按 user_id 全量取 markers ⇒ 滨寿司店的 my500 里混进食其家门店，
 *   等于给「自家门店密度 → 坪效」这条关系灌反向噪声（同行道竞品已经按映射收窄了，
 *   自有侧却还在全量，两边口径不对称）。
 *
 * 🔴 另修一处既有偏差：`my` **原先把自己算成 1 家**（0m ≤ R 恒成立）。
 *   训练集里每家店都自带 +1 常数，虽然线性模型能吸收，但「本店周边同品牌门店数」
 *   的业务语义应该是**别家**；参照店影响模拟里更是直接错位。
 *   ⇒ 训练/参照店调用时传 `opts.excludeStoreId` 排除自身；候选点位（不在 markers 里）
 *     不传，口径保持「该点位周边已有几家同品牌店」。
 *
 * @param {string} [myBrand] 该门店的自有品牌（训练=样本店品牌，推理=候选店品牌）
 * @param {{excludeStoreId?: number}} [opts] excludeStoreId=自身 markers.id（训练/参照店必须传）
 * @returns {{comp:number, my:number, scoped:boolean, compBrands:null|string[], myScoped:boolean}}
 *   myScoped=true ⇒ my 已按同品牌收窄；false ⇒ 未传品牌，退回老行为（全量自有门店）
 */
export function countNearby(db, lat, lng, radius, userId, isAdmin, myBrand, opts = {}) {
  const { compBrands, scoped } = compScopeForStore(db, userId, myBrand)
  // 自有品牌归一化键：空 ⇒ 无法判同品牌 ⇒ 保持全量（宁可算多，不可算错）
  const myBrandKey = normalizeBrand(myBrand)
  const excludeStoreId = opts && opts.excludeStoreId != null ? Number(opts.excludeStoreId) : null
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) {
    return { comp: 0, my: 0, scoped, compBrands, myScoped: !!myBrandKey }
  }
  const dist = makeDist(Number(lat), Number(lng))
  const R = Number(radius)
  try {
    // 🔴 竞品：口径走 competitorWhere()，⛔ 不在这里手写 `AND brand IN (...)`
    const w = competitorWhere(compBrands)
    const params = []
    let compSql = `SELECT latitude, longitude FROM competitors
      WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        AND (status IS NULL OR status NOT IN ('店铺已关','尚未营业'))`
    if (!isAdmin) { compSql += ' AND user_id = ?'; params.push(Number(userId)) }
    compSql += w.sql
    params.push(...w.params)
    const comps = db.prepare(compSql).all(...params)

    // 自有门店：按 user_id 取该账号的门店（admin 取全库），再在 JS 侧做
    // ① 同品牌收窄 ② 排除自身 —— 两者都是「语义过滤」，SQL 里做不了（品牌要归一化）。
    // 🔴 品牌列必须一起 SELECT：收窄判据是 normalizeBrand 之后的字符串，不是 SQL 的 =。
    const myRows = db.prepare(
      isAdmin
        ? `SELECT id, brand, latitude, longitude FROM markers WHERE merged_into IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL`
        : `SELECT id, brand, latitude, longitude FROM markers WHERE user_id = ? AND merged_into IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL`
    ).all(...(isAdmin ? [] : [Number(userId)]))
    const my = myRows.filter(x => {
      if (excludeStoreId != null && Number(x.id) === excludeStoreId) return false
      if (myBrandKey && normalizeBrand(x.brand) !== myBrandKey) return false
      return dist(x.latitude, x.longitude) <= R
    })

    return {
      comp: comps.filter(x => dist(x.latitude, x.longitude) <= R).length,
      my: my.length,
      scoped,
      compBrands,
      myScoped: !!myBrandKey
    }
  } catch (e) {
    console.error('[forecastNearby] 半径统计失败:', e.message)
    return { comp: 0, my: 0, scoped, compBrands, myScoped: !!myBrandKey }
  }
}

/**
 * 训练集「口径指纹」—— 进 L3 模型缓存 key。
 *
 * 🔴 不加指纹的后果：L3_CACHE 的 key 只有 `u{uid}_n{样本数}_g{门店数}_d{特征数}`。
 *   用户回头改了某个品牌的竞品映射，样本数与特征数都没变 ⇒ **旧模型继续被复用**，
 *   训练集已经按新口径重建、但推理用的还是旧权重，两边口径悄悄分叉（且无任何报错）。
 *
 * 串接而非 hash：品牌数很少（<10），key 长几百字符无所谓；零碰撞风险，出问题能一眼看懂。
 *
 * @param {string[]} brands 训练集里出现过的自有品牌
 */
export function fingerprintBrandScopes(db, userId, brands) {
  const list = Array.from(new Set((brands || []).map(b => String(b ?? '').trim()).filter(Boolean)))
    .map(b => normalizeBrand(b))
    .sort()
  return list.map(b => `${b}=${scopeCacheKey(compScopeForStore(db, userId, b).compBrands)}`).join('|')
}
