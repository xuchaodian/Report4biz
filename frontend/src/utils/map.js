import L from 'leaflet'
import { currentUidOr } from './currentUser.js'

// 自定义图标颜色配置
const colors = {
  default: '#409eff',
  success: '#67c23a',
  warning: '#e6a23c',
  danger: '#f56c6c',
  info: '#909399'
}

// SVG 地图标记样式
export const svgMarkerStyles = {
  // 经典地图钉
  pin: (color) => `
    <svg width="32" height="42" viewBox="0 0 32 42" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="2" flood-opacity="0.3"/>
        </filter>
      </defs>
      <path d="M16 0C7.163 0 0 7.163 0 16c0 12 16 26 16 26s16-14 16-26C32 7.163 24.837 0 16 0z" 
            fill="${color}" filter="url(#shadow)"/>
      <circle cx="16" cy="16" r="8" fill="white" opacity="0.9"/>
      <circle cx="16" cy="16" r="5" fill="${color}"/>
    </svg>
  `,
  
  // 店铺标记
  store: (color) => `
    <svg width="36" height="44" viewBox="0 0 36 44" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadowStore" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="3" stdDeviation="2" flood-opacity="0.35"/>
        </filter>
      </defs>
      <!-- 标记头部 -->
      <path d="M18 0C8.059 0 0 8.059 0 18c0 6 3 11.4 7.5 14.7L18 44l10.5-11.3C33 29.4 36 24 36 18 36 8.059 27.941 0 18 0z" 
            fill="${color}" filter="url(#shadowStore)"/>
      <!-- 白色圆形背景 -->
      <circle cx="18" cy="17" r="10" fill="white"/>
      <!-- 店铺图标 -->
      <path d="M18 9l-8 4v6h5v3h6v-3h5v-6l-8-4zm0 3l4 2v3h-8v-3l4-2z" fill="${color}"/>
    </svg>
  `,
  
  // 简约圆点
  dot: (color) => `
    <svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadowDot" x="-50%" y="-50%" width="200%" height="200%">
          <feDropShadow dx="0" dy="1" stdDeviation="1.5" flood-opacity="0.4"/>
        </filter>
      </defs>
      <circle cx="12" cy="12" r="10" fill="${color}" stroke="white" stroke-width="2" filter="url(#shadowDot)"/>
      <circle cx="12" cy="12" r="5" fill="white" opacity="0.85"/>
    </svg>
  `,
  
  // 菱形标记
  diamond: (color) => `
    <svg width="32" height="38" viewBox="0 0 32 38" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadowDiamond" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="2" flood-opacity="0.3"/>
        </filter>
      </defs>
      <path d="M16 0L32 16L16 38L0 16L16 0z" fill="${color}" filter="url(#shadowDiamond)"/>
      <path d="M16 6L26 16L16 30L6 16L16 6z" fill="white" opacity="0.3"/>
      <circle cx="16" cy="16" r="4" fill="white"/>
    </svg>
  `,
  
  // 旗帜标记
  flag: (color) => `
    <svg width="28" height="40" viewBox="0 0 28 40" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadowFlag" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="1.5" flood-opacity="0.3"/>
        </filter>
      </defs>
      <!-- 旗杆 -->
      <rect x="5" y="8" width="3" height="32" fill="#666"/>
      <circle cx="6.5" cy="6" r="4" fill="${color}"/>
      <!-- 旗帜 -->
      <path d="M8 8h16l-3 8 3 8H8V8z" fill="${color}" filter="url(#shadowFlag)"/>
      <path d="M10 12h8M10 16h6M10 20h8" stroke="white" stroke-width="1.5" opacity="0.6"/>
    </svg>
  `,
  
  // 星形标记
  star: (color) => `
    <svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadowStar" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="1" stdDeviation="2" flood-opacity="0.3"/>
        </filter>
      </defs>
      <polygon points="18,2 22,14 34,14 24,22 28,34 18,26 8,34 12,22 2,14 14,14"
               fill="${color}" filter="url(#shadowStar)"/>
      <polygon points="18,8 20,14 26,14 21,18 23,24 18,20 13,24 15,18 10,14 16,14"
               fill="white" opacity="0.4"/>
    </svg>
  `,

  // 购物中心标记：MALL 商场门面（白色实心剪影 + 品牌色 MALL 字），与门店 store 房屋形明显区分
  // 参照用户提供的 MALL 线稿重绘：梯形招牌 + 立柱 + 双开门 + 两侧星星，实心色块缩小不糊
  // filter id 独立避免与 store 冲突；SVG 颜色写死 hex，不使用 CSS var()
  mall: (color) => `
    <svg width="36" height="44" viewBox="0 0 36 44" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="shadowMall" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="3" stdDeviation="2" flood-opacity="0.35"/>
        </filter>
      </defs>
      <path d="M18 0C8.059 0 0 8.059 0 18c0 6 3 11.4 7.5 14.7L18 44l10.5-11.3C33 29.4 36 24 36 18 36 8.059 27.941 0 18 0z"
            fill="${color}" filter="url(#shadowMall)"/>
      <path d="M6 7 L30 7 L27.5 14.5 L8.5 14.5 Z" fill="white"/>
      <text x="18" y="12.7" font-family="Arial,sans-serif" font-size="6.6" font-weight="900" fill="${color}" text-anchor="middle" letter-spacing="0.5">MALL</text>
      <rect x="7.5" y="15" width="21" height="1.8" rx="0.9" fill="white"/>
      <rect x="9" y="17" width="1.9" height="9" fill="white"/>
      <rect x="25.1" y="17" width="1.9" height="9" fill="white"/>
      <path d="M14.5 26 v-5 a3.5 3.5 0 0 1 7 0 v5 z" fill="white"/>
      <line x1="18" y1="18" x2="18" y2="26" stroke="${color}" stroke-width="0.9"/>
      <path d="M4 16 l0.7 -1.6 l0.7 1.6 l1.6 0.7 l-1.6 0.7 l-0.7 1.6 l-0.7 -1.6 l-1.6 -0.7 z" fill="white"/>
      <path d="M31 16 l0.7 -1.6 l0.7 1.6 l1.6 0.7 l-1.6 0.7 l-0.7 1.6 l-0.7 -1.6 l-1.6 -0.7 z" fill="white"/>
    </svg>
  `
}

// 创建自定义 SVG 图标
export function createCustomIcon(color = 'default', icon = '📍') {
  const bgColor = colors[color] || color
  const svgContent = svgMarkerStyles.store(bgColor)
  
  return L.divIcon({
    className: 'custom-svg-marker',
    html: `<div class="custom-marker-svg">${svgContent}</div>`,
    iconSize: [36, 44],
    iconAnchor: [18, 44],
    popupAnchor: [0, -44]
  })
}

// 创建带样式的 SVG 图标
// sizeScale: 缩放比例，默认1，竞品用0.7
export function createSvgIcon(color, style = 'store', sizeScale = 1) {
  const svgContent = svgMarkerStyles[style] ? svgMarkerStyles[style](color) : svgMarkerStyles.store(color)
  
  const sizeMap = {
    pin: [32, 42],
    store: [36, 44],
    dot: [24, 24],
    diamond: [32, 38],
    flag: [28, 40],
    star: [36, 36],
    mall: [36, 44]
  }
  
  const baseSize = sizeMap[style] || [36, 44]
  const size = [baseSize[0] * sizeScale, baseSize[1] * sizeScale]
  
  return L.divIcon({
    className: 'custom-svg-marker',
    html: `<div class="custom-marker-svg" style="transform: scale(${sizeScale})">${svgContent}</div>`,
    iconSize: baseSize,  // 保持原始大小用于定位
    iconAnchor: [baseSize[0] / 2, baseSize[1]],
    popupAnchor: [0, -baseSize[1]]
  })
}

// 旧函数保持兼容
export function createOldIcon(color = 'default', icon = '📍') {
  const bgColor = colors[color] || color

  return L.divIcon({
    className: 'custom-div-icon',
    html: `<div class="custom-marker" style="background-color: ${bgColor}">${icon}</div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 32],
    popupAnchor: [0, -32]
  })
}

// 创建品牌图片图标（默认 32×32px，可在「设置图标」页调节全局/单品牌大小）
// gray: 闭店时变灰
// borderColor: 门店类型边框颜色（如 '重点候选' 用土橙色边框区分）
// size: 手动指定大小（可选）
// brand: 品牌名（可选）——优先读取该品牌独立大小 localStorage: mapIconSize_<brand>，其次全局 mapIconSize
export function createBrandImageIcon(url, gray = false, borderColor = null, size = null, brand = null) {
  if (!size) {
    // 图标大小按用户隔离（key 带 userId，各账号设置互不影响）
    const uid = currentUidOr('guest')
    // 单品牌独立大小（localStorage: mapIconSize_<brand>_<uid>）
    let brandSize = brand ? Number(localStorage.getItem(`mapIconSize_${brand}_${uid}`)) : NaN
    if (brandSize >= 20 && brandSize <= 48) {
      size = brandSize
    } else {
      // 用户默认大小（localStorage: mapIconSize_<uid>，默认 32）
      const saved = Number(localStorage.getItem(`mapIconSize_${uid}`))
      size = saved >= 20 && saved <= 48 ? saved : 32
    }
  }
  const pad = borderColor ? 4 : 0
  const total = size + pad * 2
  const filterStyle = gray ? 'filter:grayscale(100%);opacity:0.55;' : ''
  const borderStyle = borderColor ? `border:3px solid ${borderColor};` : ''
  const imgStyle = `border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,0.35);${borderStyle}${filterStyle}`
  return L.divIcon({
    className: 'custom-brand-marker',
    html: `<img src="${url}" width="${size}" height="${size}" style="${imgStyle}" />`,
    iconSize: [total, total],
    iconAnchor: [total / 2, total / 2],
    popupAnchor: [0, -total / 2]
  })
}

// 购物中心品牌 logo 针形图标（v1.13.498）
// 与 createSvgIcon('mall') 同为针形，区别是头部放品牌 logo：
//   - 白底圆角头 + 该行 icon_color 描边（沿用库内颜色，⛔ 不要另起一套品牌色）
//   - scale 与 mallSizeScale 同一口径（面积 ≥10 万㎡ 放大 / <2 万㎡ 缩小）
//   - 品牌 logo 源图已裁白边、最大边 256px，object-fit:contain 防宽 wordmark 拉伸
export function createMallBrandIcon(url, color = '#9370db', scale = 1) {
  const w = 44
  const h = 38
  const tail = 10
  const html = `<div style="transform:scale(${scale});transform-origin:center bottom;position:relative;width:${w}px;height:${h + tail}px;">
      <div style="position:absolute;left:0;top:0;width:${w}px;height:${h}px;box-sizing:border-box;background:#fff;border:2px solid ${color};border-radius:11px;box-shadow:0 2px 6px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;overflow:hidden;">
        <img src="${url}" alt="" style="width:88%;height:88%;object-fit:contain;display:block;" />
      </div>
      <div style="position:absolute;left:${w / 2 - 7}px;top:${h - 2}px;width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-top:${tail}px solid ${color};"></div>
      <div style="position:absolute;left:${w / 2 - 4}px;top:${h - 2}px;width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:${tail - 3}px solid #fff;"></div>
    </div>`
  return L.divIcon({
    className: 'custom-mall-brand-marker',
    html,
    iconSize: [w, h + tail],
    iconAnchor: [w / 2, h + tail],
    popupAnchor: [0, -(h + tail)]
  })
}

// 闭店状态关键词
const CLOSED_STATUS_KEYWORDS = ['歇业', '停业', '结业', '闭店', '终止营业', '停止经营', '永久闭店', '正式关停', '撤店', '撤柜', '终止入驻']

// 判断门店状态是否为停业/闭店
export function isStoreClosed(storeStatus) {
  if (!storeStatus) return false
  return CLOSED_STATUS_KEYWORDS.some(kw => storeStatus.includes(kw))
}

// 标注图标配置
export function getCategoryIcon(category) {
  const iconMap = {
    '门店': '🏪',
    '设备': '⚙️',
    '人员': '👤',
    '仓库': '📦',
    '站点': '📡'
  }
  return iconMap[category] || '📍'
}

// 获取状态颜色
export function getStatusColor(status) {
  const colorMap = {
    '正常': '#67c23a',
    '告警': '#f56c6c',
    '维护': '#e6a23c',
    '停用': '#909399'
  }
  return colorMap[status] || '#409eff'
}

// 获取门店类型颜色
export function getStoreTypeColor(storeType) {
  const colorMap = {
    '已开业': '#67c23a',  // 绿色
    '重点候选': '#f56c6c', // 红色
    '一般候选': '#e6a23c'   // 黄色
  }
  return colorMap[storeType] || '#409eff'
}

// 获取品牌Logo边框颜色（仅对候选类型添加边框）
export function getStoreTypeBorderColor(storeType) {
  const borderMap = {
    '重点候选': '#d48806',  // 土橙色
    '一般候选': '#888888'   // 深灰色
  }
  return borderMap[storeType] || null
}

// 格式化坐标
export function formatCoordinate(num, precision = 6) {
  return parseFloat(num).toFixed(precision)
}

// 计算距离 (米)
export function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000 // 地球半径 (米)
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon/2) * Math.sin(dLon/2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
  return R * c
}

// 格式化距离
export function formatDistance(meters) {
  if (meters < 1000) {
    return `${Math.round(meters)} 米`
  }
  return `${(meters / 1000).toFixed(2)} 公里`
}

// 计算面积 (平方米) - 使用球面多边形面积公式（更精确）
export function calculateArea(points) {
  if (points.length < 3) return 0

  const R = 6371000 // 地球半径（米）
  const toRad = deg => deg * Math.PI / 180
  const n = points.length
  let area = 0

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const lat1 = toRad(points[i].lat)
    const lat2 = toRad(points[j].lat)
    const dLng = toRad(points[j].lng - points[i].lng)
    area += dLng * (2 + Math.sin(lat1) + Math.sin(lat2))
  }

  area = Math.abs(area * R * R / 2)
  return area
}

// 格式化面积
export function formatArea(sqm) {
  if (sqm < 1000000) {
    // 小于 1 平方公里，显示平方米或公顷
    if (sqm < 10000) {
      return `${Math.round(sqm).toLocaleString()} 平方米`
    }
    return `${(sqm / 10000).toFixed(2)} 公顷`
  }
  return `${(sqm / 1000000).toFixed(4)} 平方公里`
}

// 判断点是否在多边形内
export function isPointInPolygon(point, polygon) {
  let inside = false
  const x = point.lng, y = point.lat
  
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng, yi = polygon[i].lat
    const xj = polygon[j].lng, yj = polygon[j].lat
    
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
      inside = !inside
    }
  }
  
  return inside
}

// 判断点是否在圆内
export function isPointInCircle(point, center, radius) {
  const distance = calculateDistance(point.lat, point.lng, center.lat, center.lng)
  return distance <= radius
}

// 获取当前鼠标位置坐标
export function getMouseCoordinate(e, map) {
  const latlng = e.latlng
  return {
    lat: latlng.lat,
    lng: latlng.lng
  }
}

// 导出样式配置
export const drawStyles = {
  polyline: {
    color: '#409eff',
    weight: 3,
    opacity: 0.8
  },
  polygon: {
    color: '#409eff',
    fillColor: '#409eff',
    fillOpacity: 0.3,
    weight: 2
  },
  rectangle: {
    color: '#409eff',
    fillColor: '#409eff',
    fillOpacity: 0.3,
    weight: 2
  },
  circle: {
    color: '#409eff',
    fillColor: '#409eff',
    fillOpacity: 0.3,
    weight: 2
  }
}
