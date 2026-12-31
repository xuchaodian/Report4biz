/**
 * 「我的门店」系统字段清单（后端校验用） —— v1.13.536 自定义字段
 *
 * 自定义字段的显示名**不得与系统字段撞名**（否则导入按中文表头匹配时不知该进哪一列），
 * 后端校验需要一份系统字段清单。真源在前端两份清单的并集：
 *   ① 导入字段：`frontend/src/utils/importSpecs.js::STORE_IMPORT_FIELDS`
 *   ② 列表字段：`frontend/src/utils/storeFields.js::STORE_LIST_FIELDS`
 *   （两份 label 并不完全一致，如 store_area 在导入清单是「门店面积（㎡）」、列表是「面积」，
 *    取并集才能防两种表头都撞车 —— 设计稿 v2 §4.1）
 *
 * 🔴 后端**不 import 前端文件**：生产机后端目录只部署 backend，不含 frontend/src。
 *    所以这里镜像一份，由 `backend/tests/customFieldsMerge.test.js` 守卫
 *    「与前端并集逐项一致」—— 前端改清单必须同步改这里，否则测试红。
 */

/** 列表字段：key → 默认显示名（13 项，与 storeFields.js::STORE_LIST_FIELDS 逐项一致） */
export const SYSTEM_LIST_FIELD_LABELS = {
  store_code: '编号',
  brand: '品牌',
  name: '门店名称',
  population: '联通人口',
  store_type: '类型',
  city: '城市',
  district: '区县',
  store_status: '门店状态',
  store_area: '面积',
  seats: '座位',
  mall_type: '商场类型',
  trade_area_type: '商圈类型',
  store_category: '门店区分'
}

/** 导入字段：key → 中文名（21 项，与 importSpecs.js::STORE_IMPORT_FIELDS 逐项一致） */
export const IMPORT_FIELD_LABELS = {
  name: '门店名称',
  latitude: '纬度',
  longitude: '经度',
  store_code: '门店编号',
  brand: '品牌',
  store_type: '门店类型',
  city: '城市',
  district: '区县',
  address: '地址',
  store_area: '门店面积（㎡）',
  rent: '月租金（元）',
  store_category: '门店区分',
  store_status: '门店状态',
  open_date: '开店日期',
  business_hours: '营业时间',
  seats: '座位数',
  frontage: '门幅（m）',
  mall_type: '商场类型',
  trade_area_type: '商圈类型',
  description: '备注说明',
  icon_color: '图标颜色'
}

/** 系统字段 key 并集（导入 21 + 列表 13，含虚字段 population） */
export const SYSTEM_FIELD_KEYS = [...new Set([
  ...Object.keys(SYSTEM_LIST_FIELD_LABELS),
  ...Object.keys(IMPORT_FIELD_LABELS)
])]

/** 系统字段中文名并集（两份清单去重后 26 个） */
export const SYSTEM_FIELD_LABELS = [...new Set([
  ...Object.values(SYSTEM_LIST_FIELD_LABELS),
  ...Object.values(IMPORT_FIELD_LABELS)
])]

/** 统一归一化：去首尾空格 + 小写（比较显示名时用） */
export function normFieldName(s) {
  return String(s ?? '').trim().toLowerCase()
}

/** 系统字段的保留名集合（label ∪ key，均已归一化） */
export const SYSTEM_RESERVED_NAMES = new Set([
  ...SYSTEM_FIELD_KEYS.map(normFieldName),
  ...SYSTEM_FIELD_LABELS.map(normFieldName)
])
