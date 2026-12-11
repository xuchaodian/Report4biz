import express from 'express'
import NodeCache from 'node-cache'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'
import { CITY_TO_PROVINCE } from '../data/city-provinces.js'
import { getCityDataArray } from '../utils/cityData.js'
import { resolveCompBrands, competitorWhereLiteral, scopeCacheKey } from '../utils/competitorScope.js'
import { ABNORMAL_STORE_STATUS as ABNORMAL_STATUS, ABNORMAL_STATUS_SQL, OPEN_ONLY_SQL } from '../utils/storeStatus.js'

const router = express.Router()

// M6：大屏聚合结果短 TTL 缓存。key 含「数据版本指纹」，任何写入都会改变指纹 →
// 命中旧 key 自然失效（无需在写路径手动清缓存）。60s 兜底过期。
// 🔴 useClones:false —— node-cache 默认每次 get/set 深拷贝整个值（见 purchase.js 头部的
//   2026-12-11 事故注记）；大屏 payload 是只读聚合结果，拷贝纯属浪费，且会随体量放大成阻塞。
const dashboardCache = new NodeCache({ stdTTL: 60, checkperiod: 30, useClones: false })

/**
 * 数据版本指纹：所有参与大屏聚合的表「行数 + 最新 updated_at」拼接，
 * 外加配额池 remaining_quota。任一行增删/更新都会改变指纹。
 * 注意 purchases 无 updated_at 列 → 只用 COUNT(*)。
 */
function dashboardDataVersion(db) {
  try {
    const r = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM markers) || '|' || COALESCE((SELECT MAX(updated_at) FROM markers), '') || '|' ||
        (SELECT COUNT(*) FROM markers WHERE merged_into IS NOT NULL) || '|' ||
        (SELECT COUNT(*) FROM competitors) || '|' || COALESCE((SELECT MAX(updated_at) FROM competitors), '') || '|' ||
        (SELECT COUNT(*) FROM shopping_centers) || '|' || COALESCE((SELECT MAX(updated_at) FROM shopping_centers), '') || '|' ||
        (SELECT COUNT(*) FROM brand_stores) || '|' || COALESCE((SELECT MAX(updated_at) FROM brand_stores), '') || '|' ||
        (SELECT COUNT(*) FROM purchases) || '|' ||
        COALESCE((SELECT remaining_quota FROM admin_quota WHERE id = 1), 0) AS v
    `).get()
    return r?.v || ''
  } catch (e) {
    return 'noversion' // 指纹失败时退化为不缓存（key 恒定 + TTL 60s）
  }
}

/**
 * 数据大屏聚合接口
 * GET /api/dashboard/summary
 * 返回大屏所需的全部 KPI 与图表数据（一次拉取）
 */
router.get('/summary', authenticate, async (req, res) => {
  try {
    const db = getDb()
    const userId = req.user.id
    // v1.13.105 S-M4：仅按角色判定全平台口径，删除硬编码 userId===1 后门（id=1 的普通用户不再能看全平台统计）
    const isAdmin = req.user.role === 'admin'

    // M6：命中缓存直接返回（key = 用户 + 角色 + 数据版本指纹）
    // v1.13.344：品牌必须进缓存 key，否则 A 会命中 B 的大屏 KPI
    const compBrands = resolveCompBrands(db, userId, req.query.brand)
    const cacheKey = `dash:${userId}:${isAdmin ? 1 : 0}:${scopeCacheKey(compBrands)}:${dashboardDataVersion(db)}`
    const cachedPayload = dashboardCache.get(cacheKey)
    if (cachedPayload) {
      res.setHeader('X-Dashboard-Cache', 'HIT')
      return res.json(cachedPayload)
    }

    // 异常经营状态（停业/歇业/关闭等，大屏聚合排除）：定义在 utils/storeStatus.js，与开店余地共用

    // 竞品有效口径：排除「店铺已关」「尚未营业」（competitors.status 文本列；NULL/未知/暂停营业 保留）
    const COMP_ACTIVE_COND = `(status IS NULL OR status NOT IN ('店铺已关','尚未营业'))${competitorWhereLiteral(compBrands)}`

    // 城市→省份映射
    const toProvince = (city) => {
      const c = String(city || '').replace(/市$/, '')
      return CITY_TO_PROVINCE[c] || c
    }

    // ===== KPI 指标 =====
    // 异常状态 / 仅已开业 两个 SQL 片段同样来自 utils/storeStatus.js（单一真源）
    const markersCount = db.prepare(`SELECT COUNT(*) AS c FROM markers WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND 1=1 ${ABNORMAL_STATUS_SQL} ${OPEN_ONLY_SQL}`).get(userId, isAdmin, ...ABNORMAL_STATUS)?.c || 0
    const competitorsCount = db.prepare(`SELECT COUNT(*) AS c FROM competitors WHERE (user_id = ? OR ? = 1) AND ${COMP_ACTIVE_COND}`).get(userId, isAdmin)?.c || 0
    const centersCount = db.prepare('SELECT COUNT(*) AS c FROM shopping_centers').get()?.c || 0
    const brandStoresCount = db.prepare('SELECT COUNT(*) AS c FROM brand_stores').get()?.c || 0

    // 我的门店覆盖城市数（仅已开业）
    const markerCities = db.prepare(`SELECT COUNT(DISTINCT city) AS c FROM markers WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND city IS NOT NULL AND city != "" ${ABNORMAL_STATUS_SQL} ${OPEN_ONLY_SQL}`).get(userId, isAdmin, ...ABNORMAL_STATUS)?.c || 0
    // 竞品覆盖城市数
    const compCities = db.prepare(`SELECT COUNT(DISTINCT city) AS c FROM competitors WHERE (user_id = ? OR ? = 1) AND city IS NOT NULL AND city != "" AND ${COMP_ACTIVE_COND}`).get(userId, isAdmin)?.c || 0
    // 我的门店覆盖省份数（仅已开业；城市→省份映射后去重）
    const markerProvCount = new Set(
      db.prepare(`SELECT DISTINCT city FROM markers WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND city IS NOT NULL AND city != "" ${ABNORMAL_STATUS_SQL} ${OPEN_ONLY_SQL}`).all(userId, isAdmin, ...ABNORMAL_STATUS)
        .map(r => toProvince(r.city))
    ).size
    // 竞品覆盖省份数
    const compProvCount = new Set(
      db.prepare(`SELECT DISTINCT city FROM competitors WHERE (user_id = ? OR ? = 1) AND city IS NOT NULL AND city != "" AND ${COMP_ACTIVE_COND}`).all(userId, isAdmin)
        .map(r => toProvince(r.city))
    ).size

    // 我的门店类型分布（排除异常状态）
    const markerTypes = db.prepare(`SELECT store_type AS name, COUNT(*) AS value FROM markers WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND 1=1 ${ABNORMAL_STATUS_SQL} GROUP BY store_type ORDER BY value DESC LIMIT 8`).all(userId, isAdmin, ...ABNORMAL_STATUS)

    // 我的门店城市 TOP10（仅已开业门店；城市归一化：去掉"市"后缀，合并 上海/上海市；排除异常状态）
    const cityRows = db.prepare(`SELECT city, COUNT(*) AS c FROM markers WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND city IS NOT NULL AND city != "" AND store_type = '已开业' ${ABNORMAL_STATUS_SQL} GROUP BY city`).all(userId, isAdmin, ...ABNORMAL_STATUS)
    const cityAgg = {}
    cityRows.forEach(r => {
      const key = String(r.city).replace(/市$/, '')
      cityAgg[key] = (cityAgg[key] || 0) + r.c
    })
    const markerCityTop = Object.entries(cityAgg)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 10)

    // 竞品品牌 TOP10
    const compBrandTop = db.prepare(`SELECT brand AS name, COUNT(*) AS value FROM competitors WHERE (user_id = ? OR ? = 1) AND brand IS NOT NULL AND brand != "" AND ${COMP_ACTIVE_COND} GROUP BY brand ORDER BY value DESC LIMIT 10`).all(userId, isAdmin)
    // 竞品品牌数量（DISTINCT brand 计数，KPI）
    const compBrandCount = db.prepare(`SELECT COUNT(DISTINCT brand) AS c FROM competitors WHERE (user_id = ? OR ? = 1) AND brand IS NOT NULL AND brand != "" AND ${COMP_ACTIVE_COND}`).get(userId, isAdmin)?.c || 0

    // 我的门店/竞品 近30天新增（无时间字段则给最近7天趋势占位）
    const trend = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 24 * 3600 * 1000)
      trend.push({ date: `${d.getMonth() + 1}/${d.getDate()}`, my: 0, comp: 0 })
    }

    // ===== 城市级聚合（按 rtrim(city,'市') 归一化合并 南京/南京市 → 南京） =====
    const markerCitiesAgg = db.prepare(`
      SELECT rtrim(city, '市') AS name,
             COUNT(*) AS value,
             ROUND(AVG(latitude), 4) AS lat,
             ROUND(AVG(longitude), 4) AS lng
      FROM markers
      WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND latitude IS NOT NULL AND latitude != 0 AND longitude IS NOT NULL AND longitude != 0
        AND city IS NOT NULL AND city != ''
        AND store_status NOT IN (${ABNORMAL_STATUS.map(() => '?').join(',')})
      GROUP BY rtrim(city, '市') ORDER BY value DESC LIMIT 200
    `).all(userId, isAdmin, ...ABNORMAL_STATUS)
    const compCitiesAgg = db.prepare(`
      SELECT rtrim(city, '市') AS name,
             COUNT(*) AS value,
             ROUND(AVG(latitude), 4) AS lat,
             ROUND(AVG(longitude), 4) AS lng
      FROM competitors
      WHERE (user_id = ? OR ? = 1) AND latitude IS NOT NULL AND latitude != 0 AND longitude IS NOT NULL AND longitude != 0
        AND city IS NOT NULL AND city != ''
        AND ${COMP_ACTIVE_COND}
      GROUP BY rtrim(city, '市') ORDER BY value DESC LIMIT 200
    `).all(userId, isAdmin)

    // ===== 省级聚合（按城市→省份映射汇总 + 省代表坐标） =====
    const aggToProvince = (rows) => {
      const provMap = {}
      rows.forEach(r => {
        const prov = toProvince(r.name)
        if (!provMap[prov]) provMap[prov] = { name: prov, value: 0, latSum: 0, lngSum: 0, cnt: 0 }
        provMap[prov].value += r.value
        provMap[prov].latSum += r.lat * r.value
        provMap[prov].lngSum += r.lng * r.value
        provMap[prov].cnt += r.value
      })
      return Object.values(provMap)
        .map(p => ({ name: p.name, value: p.value, lat: Math.round(p.latSum / p.cnt * 10000) / 10000, lng: Math.round(p.lngSum / p.cnt * 10000) / 10000 }))
        .sort((a, b) => b.value - a.value)
    }
    // 省级聚合源：我的门店仅「已开业」（与城市级默认视图、城市TOP10口径一致）
    const markerOpenCitiesAgg = db.prepare(`
      SELECT rtrim(city, '市') AS name,
             COUNT(*) AS value,
             ROUND(AVG(latitude), 4) AS lat,
             ROUND(AVG(longitude), 4) AS lng
      FROM markers
      WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND latitude IS NOT NULL AND latitude != 0 AND longitude IS NOT NULL AND longitude != 0
        AND city IS NOT NULL AND city != ''
        AND store_type = '已开业'
        AND store_status NOT IN (${ABNORMAL_STATUS.map(() => '?').join(',')})
      GROUP BY rtrim(city, '市') ORDER BY value DESC LIMIT 200
    `).all(userId, isAdmin, ...ABNORMAL_STATUS)
    const markerProvAgg = aggToProvince(markerOpenCitiesAgg)
    const compProvAgg = aggToProvince(compCitiesAgg)

    // ===== 按类型/品牌拆分的城市级聚合（用于地图多色区分） =====
    // 我的门店按 store_type 拆分（已开业/重点候选/一般候选）
    const markerByType = db.prepare(`
      SELECT rtrim(city, '市') AS city, store_type AS group_key, COUNT(*) AS value,
             ROUND(AVG(latitude), 4) AS lat, ROUND(AVG(longitude), 4) AS lng
      FROM markers
      WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND latitude IS NOT NULL AND latitude != 0 AND longitude IS NOT NULL AND longitude != 0
        AND city IS NOT NULL AND city != ''
        AND store_status NOT IN (${ABNORMAL_STATUS.map(() => '?').join(',')})
      GROUP BY rtrim(city, '市'), store_type
    `).all(userId, isAdmin, ...ABNORMAL_STATUS)
    // 竞品按品牌拆分（仅取品牌 TOP10 防止过多）
    const compByBrand = db.prepare(`
      SELECT rtrim(city, '市') AS city, brand AS group_key, COUNT(*) AS value,
             ROUND(AVG(latitude), 4) AS lat, ROUND(AVG(longitude), 4) AS lng
      FROM competitors
      WHERE (user_id = ? OR ? = 1) AND latitude IS NOT NULL AND latitude != 0 AND longitude IS NOT NULL AND longitude != 0
        AND city IS NOT NULL AND city != ''
        AND brand IS NOT NULL AND brand != ''
        AND ${COMP_ACTIVE_COND}
      GROUP BY rtrim(city, '市'), brand
    `).all(userId, isAdmin)

    // ===== 省级拆分聚合（按省份 + 类型/品牌分组） =====
    const aggToProvinceGrouped = (rows) => {
      const keyOf = (r) => r.group_key + '|' + toProvince(r.city || r.name)
      const map = {}
      rows.forEach(r => {
        const k = keyOf(r)
        if (!map[k]) {
          map[k] = { name: toProvince(r.city || r.name), group_key: r.group_key, value: 0, latSum: 0, lngSum: 0, cnt: 0 }
        }
        map[k].value += r.value
        map[k].latSum += r.lat * r.value
        map[k].lngSum += r.lng * r.value
        map[k].cnt += r.value
      })
      return Object.values(map)
        .map(p => ({ name: p.name, group_key: p.group_key, value: p.value, lat: Math.round(p.latSum / p.cnt * 10000) / 10000, lng: Math.round(p.lngSum / p.cnt * 10000) / 10000 }))
        .sort((a, b) => b.value - a.value)
    }
    const markerByTypeProv = aggToProvinceGrouped(markerByType)
    const compByBrandProv = aggToProvinceGrouped(compByBrand)
    // 竞品品牌 TOP10（前端只显示主要品牌颜色）
    const compBrandList = db.prepare(`SELECT brand AS name, COUNT(*) AS value FROM competitors WHERE (user_id = ? OR ? = 1) AND brand IS NOT NULL AND brand != "" AND ${COMP_ACTIVE_COND} GROUP BY brand ORDER BY value DESC LIMIT 10`).all(userId, isAdmin)

    // ===== 用户购买/配额 =====
    const quota = db.prepare('SELECT remaining_quota FROM admin_quota WHERE id = 1').get()
    const myPurchases = db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(quota_used),0) AS used FROM purchases WHERE (user_id = ? OR ? = 1) AND status = "active"').get(userId, isAdmin)

    // ===== 门店健康度（在营 / 闭店 / 闭店率）=====
    // 口径与地图/TOP10 统一：store_type='已开业'，在营=状态非异常，闭店=闭店/停业/歇业等
    const ABNORMAL_STATUS_HEALTH = ['闭店', '停业', '歇业', '关闭', '停业整顿', '结业', '未知', '待开业', '筹备中']
    const healthRow = db.prepare(`
      SELECT
        SUM(CASE WHEN store_status NOT IN (${ABNORMAL_STATUS_HEALTH.map(() => '?').join(',')}) THEN 1 ELSE 0 END) AS operating,
        SUM(CASE WHEN store_status IN (${ABNORMAL_STATUS_HEALTH.map(() => '?').join(',')}) THEN 1 ELSE 0 END) AS closed,
        COUNT(*) AS total
      FROM markers
      WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND store_type = '已开业'
    `).get(...ABNORMAL_STATUS_HEALTH, ...ABNORMAL_STATUS_HEALTH, userId, isAdmin)
    const operating = healthRow?.operating || 0
    const closed = healthRow?.closed || 0
    const health = {
      operating,
      closed,
      other: Math.max(0, (healthRow?.total || 0) - operating - closed),
      closedRate: (operating + closed) > 0 ? Math.round(closed / (operating + closed) * 1000) / 10 : 0
    }
    // 按城市闭店率 TOP10（已开业口径；门店量 ≥3 且闭店 >0，避免样本噪音）
    const cityHealth = db.prepare(`
      SELECT rtrim(city, '市') AS city,
        SUM(CASE WHEN store_status NOT IN (${ABNORMAL_STATUS_HEALTH.map(() => '?').join(',')}) THEN 1 ELSE 0 END) AS operating,
        SUM(CASE WHEN store_status IN (${ABNORMAL_STATUS_HEALTH.map(() => '?').join(',')}) THEN 1 ELSE 0 END) AS closed
      FROM markers
      WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND city IS NOT NULL AND city != '' AND store_type = '已开业'
      GROUP BY rtrim(city, '市')
    `).all(...ABNORMAL_STATUS_HEALTH, ...ABNORMAL_STATUS_HEALTH, userId, isAdmin)
      .map(r => ({ city: r.city, operating: r.operating || 0, closed: r.closed || 0, rate: ((r.operating || 0) + (r.closed || 0)) >= 3 ? Math.round((r.closed || 0) / ((r.operating || 0) + (r.closed || 0)) * 1000) / 10 : 0 }))
      .filter(r => r.closed > 0)
      .sort((a, b) => b.rate - a.rate)
      .slice(0, 10)

    // ===== 对比期环比（上月 vs 上上月，按 created_at 录入门店；避免本月未结束误导） =====
    const _now = new Date()
    const _ym = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const lastMonth = _ym(new Date(_now.getFullYear(), _now.getMonth() - 1, 1))   // 上月（完整月）
    const prevMonth = _ym(new Date(_now.getFullYear(), _now.getMonth() - 2, 1))   // 上上月（完整月）
    const newLastMonth = db.prepare(`SELECT COUNT(*) AS c FROM markers WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND substr(created_at, 1, 7) = ?`).get(userId, isAdmin, lastMonth)?.c || 0
    const newPrevMonth = db.prepare(`SELECT COUNT(*) AS c FROM markers WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND substr(created_at, 1, 7) = ?`).get(userId, isAdmin, prevMonth)?.c || 0
    // 近 12 个月门店数据趋势（created_at 口径，格式统一且覆盖全）
    const months = []
    for (let i = 11; i >= 0; i--) {
      months.push(_ym(new Date(_now.getFullYear(), _now.getMonth() - i, 1)))
    }
    const trendRows = db.prepare(`
      SELECT substr(created_at, 1, 7) AS m, COUNT(*) AS c FROM markers
      WHERE (user_id = ? OR ? = 1) AND merged_into IS NULL AND substr(created_at, 1, 7) >= ?
      GROUP BY substr(created_at, 1, 7)
    `).all(userId, isAdmin, months[0])
    const trendMap = Object.fromEntries(trendRows.map(r => [r.m, r.c]))
    const storeTrend = months.map(m => ({ month: m, count: trendMap[m] || 0 }))
    // 环比变化率。🔴 铁律「缺数据恒 null，绝不填假值」（v1.13.166 定）：
    // newPrevMonth === 0 时对比基准不存在，环比在数学上无定义
    // ⇒ 必须返回 null，由前端 v-if 隐藏；⛔ 不得兜底成 100 / 0 伪装成真实值
    const compareChange = newPrevMonth > 0
      ? Math.round((newLastMonth - newPrevMonth) / newPrevMonth * 1000) / 10
      : null
    const compare = {
      lastMonth,
      prevMonth,
      newLastMonth,
      newPrevMonth,
      change: compareChange,
      storeTrend
    }

    // ===== 城市宏观数据（JSON 文件，模块级缓存 + mtime 感知，不再每请求读盘解析）=====
    const cityData = getCityDataArray()

    const payload = {
      success: true,
      kpi: {
        markers: markersCount,
        competitors: competitorsCount,
        compBrandCount,
        centers: centersCount,
        brandStores: brandStoresCount,
        markerCities,
        compCities,
        markerProvCount,
        compProvCount,
        quotaRemaining: quota?.remaining_quota ?? 0,
        myPurchases: myPurchases?.c ?? 0,
        myQuotaUsed: myPurchases?.used ?? 0
      },
      charts: {
        markerTypes,
        markerCityTop,
        compBrandTop,
        trend
      },
      health,
      cityHealth,
      compare,
      points: {
        markers: markerCitiesAgg,
        competitors: compCitiesAgg,
        markersProv: markerProvAgg,
        competitorsProv: compProvAgg,
        markerByType,
        compByBrand,
        markerByTypeProv,
        compByBrandProv,
        compBrandList
      },
      cityData: cityData.slice(0, 50),
      updatedAt: new Date().toISOString()
    }

    dashboardCache.set(cacheKey, payload)
    res.setHeader('X-Dashboard-Cache', 'MISS')
    res.json(payload)
  } catch (e) {
    console.error('大屏数据聚合失败:', e)
    res.status(500).json({ error: e.message })
  }
})

export default router
