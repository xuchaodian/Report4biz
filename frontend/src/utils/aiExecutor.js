import { authHeaders } from './authHeaders.js'
import { lookupCityCenter } from './cityCenters.js'

/**
 * v1.13.443：AI「打开功能页」白名单。
 * ⚠️ 与 backend/src/ai/tools.js 的 NAVIGATE_FEATURE_PATHS 必须逐项一致 ——
 *    由 backend/tests/aiNavigationGuard.test.js 钉住，⛔ 不要只改其中一边。
 * 🔴 只做路由跳转；admin 权限交给 router.meta.requiresAdmin 守卫，AI 不绕过门禁。
 */
export const NAVIGATE_FEATURE_PATHS = Object.freeze({
  '门店体检': '/store-checkup',
  '候选点位': '/candidates',
  '智能选址': '/site-select',
  '城市洞察': '/market-map',
  '商圈洞察': '/district-insight',
  '销售预测': '/sales-forecast',
  '品牌管理': '/brands',
  '基础数据': '/shapefiles',
  '数据同步': '/data-sync'
})

/**
 * v1.13.449：AI 助手从地图页跳「数据管理」的真实路由。
 * 🔴 compare_stores / store_ranking 原来调的是全库无人注册的 window 导航假钩子 —— 假动作；
 *    现在统一走 MapView 传入的 ctx.router.push(DATA_VIEW_PATH)，
 *    DataView.onMounted 消费 __pendingCompareStores / __pendingStoreRanking 并打开对应弹窗。
 */
const DATA_VIEW_PATH = '/data'

// POI搜索接口（后端代理）
// ⚠️ v1.13.290：`/api/poi/*` 整组已挂 authenticate ⇒ 这里必须带 token，否则 401
async function callPoiApi(endpoint, params) {
  const response = await fetch(`/api/poi/${endpoint}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params)
  })
  return response.json()
}

// 地理编码：将地址转换为坐标（使用高德API）
async function geocodeAddress(address) {
  try {
    const result = await callPoiApi('geocode', { address })
    if (result.success) {
      return {
        lng: result.lng,
        lat: result.lat,
        formatted_address: result.formatted_address
      }
    }
    return null
  } catch (e) {
    console.error('[Geocode] Error:', e)
    return null
  }
}

// 解析location参数：支持坐标格式 "lng,lat" 或 地址字符串
// 返回 { lng, lat } 或 null（需要用户点击地图）
function parseLocation(loc) {
  if (!loc) return null
  
  // 检查是否是坐标格式 "lng,lat"
  if (typeof loc === 'string' && loc.includes(',')) {
    const parts = loc.split(',')
    const lng = parseFloat(parts[0])
    const lat = parseFloat(parts[1])
    if (!isNaN(lng) && !isNaN(lat) && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90) {
      return { lng, lat }
    }
  }
  
  // 如果不是有效坐标格式，返回 null 表示需要用户选择
  return null
}

/**
 * GeoManager AI 执行器中心
 *
 * 负责将 AI 返回的 tool_calls 转换为实际的地图操作。
 *
 * 新增工具时，只需在此文件末尾追加对应的 case 分支即可。
 *
 * @param {string} name - 工具名称
 * @param {object} args - 工具参数
 * @param {object} ctx - 地图上下文（store refs 等）
 * @param {object} ctx.map - Leaflet 地图实例
 * @param {object} ctx.markerStore - 门店 store
 * @param {object} ctx.competitorStore - 竞品 store
 * @param {object} ctx.brandStoreStore - 品牌门店 store
 * @param {object} ctx.shoppingCenterStore - 购物中心 store
 * @param {object} ctx.showCompetitorLayer - 竞品图层可见性 ref
 * @param {object} ctx.showBrandStoreLayer - 品牌门店图层可见性 ref
 * @param {object} ctx.showShoppingCenterLayer - 购物中心图层可见性 ref
 * @param {object} ctx.showBusinessLayer - 我的门店图层可见性 ref
 * @param {object} ctx.showHeatmap - 热力图可见性 ref
 * @param {object} ctx.showCluster - 聚合可见性 ref
 * @param {object} ctx.toggleHeatmap - 热力图切换函数
 * @param {object} ctx.toggleCluster - 聚合切换函数
 * @param {object} ctx.clearDrawings - 清除绘制函数
 * @param {object} ctx.setTool - 激活工具函数
 * @returns {Promise<void>}
 */
export async function executeTool(name, args, ctx) {
  const {
    map,
    markerStore, competitorStore, brandStoreStore, shoppingCenterStore,
    showCompetitorLayer, showBrandStoreLayer, showShoppingCenterLayer, showBusinessLayer,
    showHeatmap, showCluster,
    toggleHeatmap, toggleCluster, clearDrawings, setTool
  } = ctx

  switch (name) {

    // ===== 我的门店 =====
    // v1.13.502：keyword 同时匹配品牌（本机「帮我显示大米先生的门店」按品牌/名称都能命中）
    case 'filter_markers': {
      const filtered = markerStore.markers.filter(m => {
        if (args.city && !m.city?.includes(args.city)) return false
        if (args.district && !m.district?.includes(args.district)) return false
        if (args.store_type && m.store_type !== args.store_type) return false
        if (args.store_category && m.store_category !== args.store_category) return false
        if (args.brand && !m.brand?.includes(args.brand)) return false
        if (args.keyword) {
          const kw = args.keyword.toLowerCase()
          if (
            !m.name?.toLowerCase().includes(kw) &&
            !m.address?.toLowerCase().includes(kw) &&
            !m.brand?.toLowerCase().includes(kw)
          ) return false
        }
        return true
      })
      markerStore.setVisibleIds(filtered.map(m => m.id))
      showBusinessLayer.value = true
      return { success: true, message: `已筛选，显示 ${filtered.length} 家门店` }
    }

    // ===== 竞品门店 =====
    case 'filter_competitors': {
      const filtered = competitorStore.activeCompetitors.filter(m => {
        if (args.city && !m.city?.includes(args.city)) return false
        if (args.district && !m.district?.includes(args.district)) return false
        if (args.brand && !m.brand?.includes(args.brand)) return false
        if (args.keyword) {
          const kw = args.keyword.toLowerCase()
          if (
            !m.name?.toLowerCase().includes(kw) &&
            !m.address?.toLowerCase().includes(kw) &&
            !m.brand?.toLowerCase().includes(kw)
          ) return false
        }
        return true
      })
      competitorStore.setVisibleIds(filtered.map(m => m.id))
      showCompetitorLayer.value = true
      return { success: true, message: `已筛选竞品，显示 ${filtered.length} 家` }
    }

    // ===== 品牌门店 =====
    case 'filter_brand_stores': {
      const filtered = brandStoreStore.brandStores.filter(m => {
        if (args.city && !m.city?.includes(args.city)) return false
        if (args.brand && !m.brand?.includes(args.brand)) return false
        if (args.keyword) {
          const kw = args.keyword.toLowerCase()
          if (
            !m.name?.toLowerCase().includes(kw) &&
            !m.address?.toLowerCase().includes(kw) &&
            !m.brand?.toLowerCase().includes(kw)
          ) return false
        }
        return true
      })
      brandStoreStore.setVisibleIds(filtered.map(m => m.id))
      showBrandStoreLayer.value = true
      return { success: true, message: `已筛选品牌门店，显示 ${filtered.length} 家` }
    }

    // ===== 购物中心 =====
    case 'filter_shopping_centers': {
      const filtered = shoppingCenterStore.shoppingCenters.filter(m => {
        if (args.city && !m.city?.includes(args.city)) return false
        if (args.keyword && !m.name?.toLowerCase().includes(args.keyword.toLowerCase())) return false
        if (args.min_stars && (!m.stars || m.stars < args.min_stars)) return false
        return true
      })
      shoppingCenterStore.setVisibleIds(filtered.map(m => m.id))
      showShoppingCenterLayer.value = true
      return { success: true, message: `已筛选购物中心，显示 ${filtered.length} 家` }
    }

    // ===== 定位城市 =====
    // v1.13.503：主要城市走内置中心坐标（纯本机 setView，不发任何网络请求）；
    //            表外地点（区县/地址）仍回退 nominatim 地理编码。
    case 'locate_city': {
      const center = lookupCityCenter(args.location)
      if (center) {
        map.setView(center, 11)
        return { success: true, message: `已定位到 ${args.location}` }
      }
      let data
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(args.location)}&format=json&limit=1`,
          { headers: { 'Accept-Language': 'zh-CN' } }
        )
        data = await res.json()
      } catch (e) {
        return { success: false, message: `定位失败：无法解析"${args.location}"` }
      }
      if (data && data[0]) {
        const { lat, lon, boundingbox } = data[0]
        if (boundingbox) {
          map.fitBounds([
            [parseFloat(boundingbox[0]), parseFloat(boundingbox[2])],
            [parseFloat(boundingbox[1]), parseFloat(boundingbox[3])]
          ])
        } else {
          map.setView([parseFloat(lat), parseFloat(lon)], 13)
        }
        return { success: true, message: `已定位到 ${args.location}` }
      } else {
        return { success: false, message: `未找到"${args.location}"` }
      }
    }

    // ===== 图层开关 =====
    case 'toggle_layer': {
      const { layer, visible } = args
      if (layer === 'markers') showBusinessLayer.value = visible
      else if (layer === 'competitors') showCompetitorLayer.value = visible
      else if (layer === 'brand_stores') showBrandStoreLayer.value = visible
      else if (layer === 'shopping_centers') showShoppingCenterLayer.value = visible
      return { success: true, message: `图层 "${layer}" 已${visible ? '显示' : '隐藏'}` }
    }

    // ===== 清除筛选 =====
    case 'clear_filters': {
      markerStore.clearFilters()
      competitorStore.clearFilters()
      if (brandStoreStore.clearFilters) brandStoreStore.clearFilters()
      if (shoppingCenterStore.clearFilters) shoppingCenterStore.clearFilters()
      return { success: true, message: '已清除所有筛选条件' }
    }

    // ===== 激活地图工具 =====
    // v1.13.501：本机直达会带 args.enable（true/false）——
    //   原来只支持「开」（未开才 toggle），关不掉热力图/聚合；enable:false 时只在已开状态才 toggle。
    case 'activate_tool': {
      const { tool } = args
      const enable = args.enable !== false
      if (tool === 'heatmap') {
        if (enable && !showHeatmap.value) toggleHeatmap()
        else if (!enable && showHeatmap.value) toggleHeatmap()
      } else if (tool === 'cluster') {
        if (enable && !showCluster.value) toggleCluster()
        else if (!enable && showCluster.value) toggleCluster()
      } else if (tool === 'clear') {
        clearDrawings()
      } else if (tool === 'fit') {
        // fitBounds 由外部处理，这里只返回状态
      } else {
        setTool(tool)
      }
      const toolLabel = {
        heatmap: '热力图', cluster: '聚合显示', measure: '测量距离',
        area: '测量面积', circle: '绘制圆形', clear: '清除绘制', fit: '定位全部数据'
      }[tool] || tool
      return {
        success: true,
        message: args.enable === false ? `已关闭${toolLabel}` : `已激活工具：${tool}`
      }
    }

    // ===== POI搜索 =====
    case 'poi_around_search': {
      let locationStr = args.location
      
      // 如果 location 不是有效坐标格式，尝试地理编码
      const parsed = parseLocation(locationStr)
      if (!parsed) {
        // location 是地址或为空，尝试地理编码
        const addressToGeocode = locationStr || args.keywords
        if (addressToGeocode) {
          console.log('[POI] 尝试地理编码:', addressToGeocode)
          const geo = await geocodeAddress(addressToGeocode)
          if (geo) {
            locationStr = `${geo.lng},${geo.lat}`
            console.log('[POI] 地理编码成功:', locationStr, geo.formatted_address)
            // 保存地址名，用于前端定位提示
            args._geocodedAddress = geo.formatted_address || addressToGeocode
          } else {
            console.log('[POI] 地理编码失败')
          }
        }
      }
      
      // 再次解析坐标
      const finalParsed = parseLocation(locationStr)
      if (!finalParsed) {
        // 无法解析坐标，需要用户点击地图选择
        return {
          success: false,
          require_user_location: true,
          location_hint: args.location || args.keywords,
          keywords: args.keywords,
          radius: args.radius || 2000,
          message: `无法定位"${args.location || args.keywords}"，请在地图上点击选择搜索中心点`
        }
      }
      
      console.log('[POI] 执行周边搜索:', finalParsed, args.radius, args.keywords)
      const searchRadius = args.radius || 2000
      const result = await callPoiApi('around', {
        lng: finalParsed.lng,
        lat: finalParsed.lat,
        radius: searchRadius,
        keywords: args.keywords
      })
      if (result.error) {
        return { success: false, message: result.error }
      }
      // 返回POI结果给前端处理（包含中心点坐标和半径）
      return {
        success: true,
        type: 'poi',
        subtype: 'around',
        pois: result.pois,
        count: result.count,
        centerLat: finalParsed.lat,
        centerLng: finalParsed.lng,
        radius: searchRadius,
        geocodedAddress: args._geocodedAddress || args.location || null,
        message: `在指定位置周边找到 ${result.count} 个POI`
      }
    }

    case 'poi_text_search': {
      const result = await callPoiApi('text', {
        city: args.city,
        keywords: args.keywords
      })
      if (result.error) {
        return { success: false, message: result.error }
      }
      return {
        success: true,
        type: 'poi',
        subtype: 'text',
        pois: result.pois,
        count: result.count,
        message: `在${args.city || '全国'}找到 ${result.count} 个POI`
      }
    }

    case 'poi_polygon_search': {
      const result = await callPoiApi('polygon', {
        coordinates: args.coordinates,
        keywords: args.keywords
      })
      if (result.error) {
        return { success: false, message: result.error }
      }
      return {
        success: true,
        type: 'poi',
        subtype: 'polygon',
        pois: result.pois,
        count: result.count,
        message: `在多边形区域内找到 ${result.count} 个POI`
      }
    }

    // ===== 门店人口分布分析 =====
    // v1.13.312：支持可达口径（scope=drive/walk ＋ minutes）。
    //   原来只能传 radius ⇒ 客户问"开车 10 分钟能覆盖多少人口"时 AI 只能答「做不到」，
    //   302~311 做的可达范围能力对 AI 完全不可见。
    case 'store_population_distribution': {
      const { store_keyword, radius = 2, minutes } = args
      // scope 兜底归一：模型偶尔会传中文/大写，认不出的一律回圆模式（宁可按圆算，也不瞎猜可达）
      const rawScope = String(args.scope || 'round').trim().toLowerCase()
      const scope = ['drive', 'walk'].includes(rawScope) ? rawScope : 'round'
      const givenMins = Array.isArray(minutes)
        ? minutes.map(Number).filter(m => Number.isFinite(m) && m > 0).slice(0, 3)
        : []
      // 可达口径但没给档位 ⇒ 用弹窗默认的 10 分钟（并在回复里说明，⛔ 不静默替客户选）
      const useMins = scope === 'round' ? [] : (givenMins.length ? givenMins : [10])

      // 在门店列表中查找目标门店
      const allMarkers = markerStore.markers
      if (!allMarkers || allMarkers.length === 0) {
        return { success: false, message: '暂无门店数据，请先加载门店' }
      }

      const kw = store_keyword.toLowerCase()
      const matched = allMarkers.filter(m =>
        m.name?.toLowerCase().includes(kw) ||
        m.address?.toLowerCase().includes(kw)
      )

      if (matched.length === 0) {
        return { success: false, message: `未找到名称包含"${store_keyword}"的门店` }
      }

      // 取第一个匹配的门店
      const store = matched[0]
      const lat = store.latitude
      const lng = store.longitude

      if (!lat || !lng) {
        return { success: false, message: `门店"${store.name}"缺少坐标信息` }
      }

      // 调用全局函数打开人口分布对话框（由MapView注册）
      if (typeof window.openStorePopulationDistribution === 'function') {
        window.openStorePopulationDistribution(lat, lng, radius, { scope, minutes: useMins })
        const storeName = matched.length === 1
          ? `"${store.name}"`
          : `"${store.name}"等 ${matched.length} 家门店中的第一家`
        // 回复里必须写清口径与档位 —— 客户要能一眼看出「这个数字是按什么范围算的」
        const scopeText = scope === 'round'
          ? `半径 ${radius} 公里`
          : `${scope === 'walk' ? '步行' : '驾车'} ${useMins.join('/')} 分钟` +
            (givenMins.length ? '' : '（未指定时间档，按默认 10 分钟）')
        return {
          success: true,
          message: `已定位到${storeName}，正在打开人口分布分析对话框（${scopeText}）`
        }
      } else {
        return { success: false, message: '人口分布功能未就绪，请确认已打开地图页面' }
      }
    }

    // ===== 人口对比分析 =====
    case 'compare_population': {
      const { store_keywords = [], radius = 2 } = args

      // 验证门店数量
      if (store_keywords.length < 2) {
        return { success: false, message: '人口对比至少需要2家门店，请提供更多门店名称' }
      }
      if (store_keywords.length > 5) {
        return { success: false, message: '人口对比最多支持5家门店，请减少门店数量' }
      }

      // 在门店列表中查找所有目标门店
      const allMarkers = markerStore.markers
      if (!allMarkers || allMarkers.length === 0) {
        return { success: false, message: '暂无门店数据，请先加载门店' }
      }

      const matchedStores = []
      const notFound = []

      for (const kw of store_keywords) {
        const keyword = kw.toLowerCase()
        const found = allMarkers.filter(m =>
          m.name?.toLowerCase().includes(keyword) ||
          m.address?.toLowerCase().includes(keyword)
        )
        if (found.length > 0) {
          // 取第一个匹配的
          matchedStores.push(found[0])
        } else {
          notFound.push(kw)
        }
      }

      if (matchedStores.length < 2) {
        return {
          success: false,
          message: notFound.length > 0
            ? `只找到1家门店，无法对比。未找到：${notFound.join('、')}`
            : '匹配到的门店不足2家，无法进行对比'
        }
      }

      if (notFound.length > 0) {
        console.warn('[人口对比] 未找到门店:', notFound)
      }

      // 调用全局函数打开人口对比对话框（由DataView页面注册）
      if (typeof window.openPopulationCompare === 'function') {
        // 将匹配的门店ID和半径传给对话框
        const storeIds = matchedStores.map(s => s.id)
        window.openPopulationCompare(storeIds, radius)
        return {
          success: true,
          message: `已准备好 ${matchedStores.length} 家门店：${matchedStores.map(s => s.name).join('、')}。正在打开人口对比对话框...`
        }
      } else {
        return {
          success: false,
          message: '人口对比功能未就绪，请先打开"数据管理"页面，然后再次尝试'
        }
      }
    }

    // ===== 门店对比（购买履历数据对比） =====
    case 'compare_stores': {
      const { store_keywords = [], radius = 2 } = args

      if (store_keywords.length < 2) {
        return { success: false, message: '门店对比至少需要2家门店，请提供更多门店名称' }
      }
      if (store_keywords.length > 5) {
        return { success: false, message: '门店对比最多支持5家门店，请减少门店数量' }
      }

      const allMarkers = markerStore.markers
      if (!allMarkers || allMarkers.length === 0) {
        return { success: false, message: '暂无门店数据，请先加载门店' }
      }

      const matchedStores = []
      const notFound = []
      for (const kw of store_keywords) {
        const keyword = kw.toLowerCase()
        const found = allMarkers.filter(m =>
          m.name?.toLowerCase().includes(keyword) ||
          m.address?.toLowerCase().includes(keyword)
        )
        if (found.length > 0) {
          matchedStores.push(found[0])
        } else {
          notFound.push(kw)
        }
      }

      if (matchedStores.length < 2) {
        return {
          success: false,
          message: notFound.length > 0
            ? `只找到1家门店，无法对比。未找到：${notFound.join('、')}`
            : '匹配到的门店不足2家，无法进行对比'
        }
      }

      // v1.13.449：⛔ 原来先找同样没人注册的 window 回调、再调那个 window 导航假钩子
      //   ＝纯假动作，弹窗永远打不开。
      //   真实链路：写 pending → 用 MapView 传入的真实 router 跳 /data →
      //   DataView.onMounted 读 __pendingCompareStores 并打开对比弹窗。
      // 🔴 先判 router 再写 pending，跳不了就不留脏状态。
      if (typeof ctx.router?.push !== 'function') {
        return { success: false, message: '当前环境无法跳转页面，请稍后再试' }
      }
      window.__pendingCompareStores = { storeIds: matchedStores.map(s => s.id), radius }
      ctx.router.push(DATA_VIEW_PATH)
      return {
        success: true,
        message: `已打开数据管理页，正在对比 ${matchedStores.length} 家门店：${matchedStores.map(s => s.name).join('、')}`
      }
    }

    // ===== 门店排名 =====
    case 'store_ranking': {
      const { radius = 2 } = args
      if (typeof ctx.router?.push !== 'function') {
        return { success: false, message: '当前环境无法跳转页面，请稍后再试' }
      }
      window.__pendingStoreRanking = { radius }
      ctx.router.push(DATA_VIEW_PATH)
      return {
        success: true,
        message: `已打开数据管理页，正在查看门店排名（半径 ${radius} 公里）`
      }
    }

    // ===== 门店数据总览 =====
    case 'get_store_summary': {
      const myStores = markerStore.markers || []
      const competitors = competitorStore.activeCompetitors || []
      const brandStores = brandStoreStore.brandStores || []
      const centers = shoppingCenterStore.shoppingCenters || []

      return {
        success: true,
        message: `📊 当前数据总览：
- 我的门店：${myStores.length} 家
- 竞品门店：${competitors.length} 家
- 品牌门店：${brandStores.length} 家
- 购物中心：${centers.length} 家

可见图层：
- 我的门店：${showBusinessLayer.value ? '✅' : '❌'}
- 竞品图层：${showCompetitorLayer.value ? '✅' : '❌'}
- 品牌门店：${showBrandStoreLayer.value ? '✅' : '❌'}
- 购物中心：${showShoppingCenterLayer.value ? '✅' : '❌'}

地图工具状态：
- 热力图：${showHeatmap.value ? '✅' : '❌'}
- 聚合显示：${showCluster.value ? '✅' : '❌'}`
      }
    }

    // ===== 生成业务简报 =====
    case 'generate_report': {
      const myStores = markerStore.markers || []
      const competitors = competitorStore.activeCompetitors || []
      const cities = [...new Set(myStores.map(s => s.city).filter(Boolean))]
      const brands = [...new Set(competitors.map(s => s.brand).filter(Boolean))].slice(0, 10)

      const parts = [`📋 业务简报（自动生成）\n`]
      parts.push(`📍 覆盖城市：${cities.length > 0 ? cities.join('、') : '暂无数据'}`)
      parts.push(``)
      parts.push(`🏪 **门店概况**`)
      parts.push(`- 我的门店：${myStores.length} 家`)
      parts.push(`- 竞品门店：${competitors.length} 家`)
      parts.push(`- 竞争品牌：${brands.length > 0 ? brands.join('、') : '无数据'}`)
      parts.push(``)
      parts.push(`💡 **建议**`)
      if (myStores.length === 0) {
        parts.push(`- 暂无门店数据，请先导入门店`)
      } else if (cities.length === 1) {
        parts.push(`- 当前仅在 ${cities[0]} 有门店，建议考虑向周边城市扩展`)
      } else {
        parts.push(`- 已覆盖 ${cities.length} 个城市，可对比各城市门店表现`)
      }
      if (brands.length > 5) {
        parts.push(`- 竞品品牌较多（${brands.length} 个），建议重点关注前3个主要竞品`)
      }

      return { success: true, message: parts.join('\n') }
    }

    // ===== v1.13.443：打开功能页（只导航，不查数据、不扣配额）=====
    case 'navigate_to_feature': {
      const path = NAVIGATE_FEATURE_PATHS[args.feature]
      if (!path) {
        return { success: false, message: `未知页面：${args.feature || '(空)'}` }
      }
      // 🔴 用 MapView 传入的真实 router；⛔ 不要走那类没人注册的 window 全局假钩子
      if (typeof ctx.router?.push !== 'function') {
        return { success: false, message: '当前环境无法跳转页面，请稍后再试' }
      }
      ctx.router.push(path)
      return { success: true, message: `已打开「${args.feature}」页面` }
    }

    // ===== 门店联通人口购买弹窗（v1.13.499）=====
    // 只定位该店并打开「联通人口数据」弹窗；⛔ 不筛选（不碰 visibleIds），
    // 否则其他门店会被隐藏 —— 用户要的是「跳转到该店 + 弹窗」，不是筛选结果。
    case 'open_store_smartsteps': {
      const keyword = String(args.store_keyword || args.store_name || args.keyword || '').trim()
      if (!keyword) return { success: false, message: '请提供要购买联通人口的门店名称' }
      const allMarkers = markerStore.markers || []
      if (!allMarkers.length) return { success: false, message: '暂无门店数据，请先加载门店' }
      const kw = keyword.toLowerCase()
      const matched = allMarkers.filter(m =>
        m.name?.toLowerCase().includes(kw) || m.address?.toLowerCase().includes(kw)
      )
      if (!matched.length) return { success: false, message: `未找到名称包含"${keyword}"的门店` }
      const store = matched[0]
      if (!store.latitude || !store.longitude) {
        return { success: false, message: `门店"${store.name}"缺少坐标信息` }
      }
      const openDialog = typeof ctx.openStoreSmartsteps === 'function'
        ? ctx.openStoreSmartsteps
        : (typeof window !== 'undefined' && typeof window.openStoreSmartsteps === 'function' ? window.openStoreSmartsteps : null)
      if (!openDialog) {
        return { success: false, message: '联通人口功能未就绪，请确认已打开地图页面' }
      }
      openDialog(store.id, { locate: true })
      const storeName = matched.length === 1
        ? `"${store.name}"`
        : `"${store.name}"等 ${matched.length} 家门店中的第一家`
      return { success: true, message: `已定位到${storeName}，并打开「联通人口数据」弹窗` }
    }

    default:
      return { success: false, message: `未知工具：${name}` }
  }
}

/**
 * 生成操作描述文字（用于对话框显示）
 * 新增工具时在此追加对应的 case 即可
 */
export function getActionDescription(name, args) {
  switch (name) {
    case 'filter_markers': {
      const parts = []
      if (args.city) parts.push(`城市：${args.city}`)
      if (args.district) parts.push(`区县：${args.district}`)
      if (args.store_type) parts.push(`类型：${args.store_type}`)
      if (args.store_category) parts.push(`分类：${args.store_category}`)
      if (args.brand) parts.push(`品牌：${args.brand}`)
      if (args.keyword) parts.push(`关键词：${args.keyword}`)
      return parts.length ? `筛选我的门店（${parts.join('，')}）` : '显示全部我的门店'
    }
    case 'filter_competitors': {
      const parts = []
      if (args.city) parts.push(`城市：${args.city}`)
      if (args.district) parts.push(`区县：${args.district}`)
      if (args.brand) parts.push(`品牌：${args.brand}`)
      if (args.keyword) parts.push(`关键词：${args.keyword}`)
      return parts.length ? `筛选竞品门店（${parts.join('，')}）` : '显示全部竞品门店'
    }
    case 'filter_brand_stores': {
      const parts = []
      if (args.city) parts.push(`城市：${args.city}`)
      if (args.brand) parts.push(`品牌：${args.brand}`)
      if (args.keyword) parts.push(`关键词：${args.keyword}`)
      return parts.length ? `筛选品牌门店（${parts.join('，')}）` : '显示全部品牌门店'
    }
    case 'filter_shopping_centers': {
      const parts = []
      if (args.city) parts.push(`城市：${args.city}`)
      if (args.keyword) parts.push(`名称：${args.keyword}`)
      if (args.min_stars) parts.push(`最低${args.min_stars}星`)
      return parts.length ? `筛选购物中心（${parts.join('，')}）` : '显示全部购物中心'
    }
    case 'locate_city':
      return `定位到：${args.location}`
    case 'toggle_layer': {
      const layerNames = {
        markers: '我的门店',
        competitors: '竞品门店',
        brand_stores: '品牌门店',
        shopping_centers: '购物中心'
      }
      return `${args.visible ? '显示' : '隐藏'} ${layerNames[args.layer] || args.layer} 图层`
    }
    case 'clear_filters':
      return '清除所有筛选条件'
    case 'activate_tool': {
      const toolNames = {
        measure: '测量距离',
        area: '测量面积',
        circle: '绘制圆形',
        heatmap: '热力图',
        cluster: '聚合显示',
        clear: '清除绘制',
        fit: '定位全部数据'
      }
      const toolLabel = toolNames[args.tool] || args.tool
      return args.enable === false ? `关闭${toolLabel}` : `激活工具：${toolLabel}`
    }
    case 'query_stats':
      return `统计查询：按${args.group_by || '城市'}分组`
    case 'poi_around_search':
      return `周边搜索：${args.keywords}（${args.radius || 1000}米内）`
    case 'poi_text_search':
      return `关键词搜索：${args.keywords}${args.city ? '（' + args.city + '）' : ''}`
    case 'poi_polygon_search':
      return `多边形搜索：${args.keywords}`
    case 'store_population_distribution': {
      // v1.13.312：摘要必须与真实口径一致。原来固定写「半径 N 公里」——
      //   客户说「开车 5 分钟」，面板却显示「半径 2公里」，而弹窗里跑的是驾车，
      //   两句自相矛盾，客户会以为系统又算错了范围。
      const scope = String(args.scope || 'round').trim().toLowerCase()
      if (scope === 'drive' || scope === 'walk') {
        const mins = Array.isArray(args.minutes)
          ? args.minutes.map(Number).filter(m => Number.isFinite(m) && m > 0).slice(0, 3)
          : []
        return `门店人口分布分析：${args.store_keyword}（${scope === 'walk' ? '步行' : '驾车'} ${mins.length ? mins.join('/') + ' 分钟' : '默认 10 分钟'}）`
      }
      const radiusText = args.radius ? `${args.radius}公里` : '2公里'
      return `门店人口分布分析：${args.store_keyword}（半径 ${radiusText}）`
    }
    case 'compare_population': {
      const storeList = Array.isArray(args.store_keywords) ? args.store_keywords.join('、') : args.store_keywords
      const radiusText = args.radius ? `${args.radius}公里` : '2公里'
      return `人口对比分析：对比 ${storeList}（半径 ${radiusText}）`
    }
    case 'compare_stores': {
      const storeList2 = Array.isArray(args.store_keywords) ? args.store_keywords.join('、') : args.store_keywords
      const radiusText2 = args.radius ? `${args.radius}公里` : '2公里'
      return `门店购买数据对比：对比 ${storeList2}（半径 ${radiusText2}）`
    }
    case 'store_ranking': {
      const radiusText3 = args.radius ? `${args.radius}公里` : '2公里'
      return `门店人口数据排名（半径 ${radiusText3}）`
    }
    case 'query_city_data': {
      return `查询城市数据：${args.city}`
    }
    case 'query_mall_tenants': {
      const clsText = args.classification ? `（${args.classification}）` : ''
      return `查询商场商户：${args.mall_name}${clsText}`
    }
    case 'compare_mall_tenants': {
      return `商场商户对比：${(args.malls || []).join(' vs ')}`
    }
    case 'calculate_potential': {
      return `开店余地分析：${args.city}（半径${args.radius || 1}km）`
    }
    case 'get_store_summary': {
      return '获取门店数据总览'
    }
    case 'generate_report': {
      return '生成业务简报'
    }
    case 'navigate_to_feature': {
      return `打开功能页：${args.feature || '(未指定)'}`
    }
    case 'open_store_smartsteps': {
      return `打开「${args.store_keyword || args.store_name || '门店'}」的联通人口数据弹窗`
    }
    default:
      return name
  }
}
