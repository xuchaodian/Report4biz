/**
 * 购物中心品牌 logo 映射（v1.13.498）
 *
 * 键 = shopping_centers.brand 的**库内精确值**（202612 期共 7 个，1,160 行），
 * 值 = frontend/public/mall-brands/ 下的静态资源。
 *
 * 🔴 文件名刻意用 ASCII slug：中文文件名在 Leaflet divIcon 的 URL 里要额外转义，
 *    而 mall-brands 是随 dist 一起发布的静态资源，路径必须稳定可校验。
 * 🔴 「宝龙系」对应素材文件名是「宝龙广场.jpg」—— ⛔ 不要按文件名反推品牌值，
 *    否则 79 家宝龙系商场一个都匹配不上（同类坑见 483 商户关联认 store_code）。
 * 🔴 这里只做「品牌值 → 图片」的纯映射：⛔ 不要 import @/router 或任何 store，
 *    后端守卫测试需要能在 Node 里直接 import 本文件。
 */
export const MALL_BRAND_ICONS = Object.freeze({
  万达广场: '/mall-brands/wanda.png',
  吾悦广场: '/mall-brands/wuyue.png',
  华润万象系: '/mall-brands/huarun-mixc.png',
  龙湖天街系: '/mall-brands/longhu-tianjie.png',
  印象系: '/mall-brands/yinxiang.png',
  宝龙系: '/mall-brands/baolong.png',
  爱琴海: '/mall-brands/aiqinhai.png'
})

/**
 * 取购物中心品牌 logo URL；未收录品牌 / 空值返回 null（调用方回落到原商场图标）
 */
export const mallBrandIconUrl = (brand) => {
  if (!brand) return null
  return MALL_BRAND_ICONS[brand] || null
}
