/**
 * GeoManager AI 工具定义中心
 *
 * 新增功能时，只需在此文件末尾追加工具定义，
 * 前后端无需改动（执行逻辑在 aiExecutor.js 中补充）。
 */

// ===== 地图操作类工具 =====

const filterMarkers = {
  type: 'function',
  function: {
    name: 'filter_markers',
    description: '筛选我的门店，支持按城市、区县、门店类型、门店分类、品牌等条件过滤。⚠️ 仅在用户明确要求「筛选/只看/显示某类或某城市门店」时调用；用户要购买或打开某店的联通人口时用 open_store_smartsteps，⛔ 不要用本工具（会把地图筛成只剩该店）。',
    parameters: {
      type: 'object',
      properties: {
        city: { type: 'string', description: '城市名称，如"北京"、"上海"' },
        district: { type: 'string', description: '区县名称，如"朝阳区"' },
        store_type: { type: 'string', description: '门店类型：已开业 | 重点候选 | 一般候选' },
        store_category: {
          type: 'string',
          description: '门店分类：社区店 | 临街店 | 商场店 | 写字楼店 | 交通枢纽店 | 校园店 | 景区店 | 专业市场店 | 履约店'
        },
        brand: { type: 'string', description: '品牌名称' },
        keyword: { type: 'string', description: '关键词搜索，匹配门店名称或地址' }
      }
    }
  }
}

const filterCompetitors = {
  type: 'function',
  function: {
    name: 'filter_competitors',
    description: '筛选竞品门店，支持按城市、区县、品牌等条件过滤',
    parameters: {
      type: 'object',
      properties: {
        city: { type: 'string', description: '城市名称' },
        district: { type: 'string', description: '区县名称' },
        brand: { type: 'string', description: '品牌名称，如"大米先生"、"谷田稻香"、"吉野家"' },
        keyword: { type: 'string', description: '关键词搜索' }
      }
    }
  }
}

const filterBrandStores = {
  type: 'function',
  function: {
    name: 'filter_brand_stores',
    description: '筛选品牌门店（别人共享的品牌门店数据），支持按城市、品牌、关键词过滤',
    parameters: {
      type: 'object',
      properties: {
        city: { type: 'string', description: '城市名称' },
        brand: { type: 'string', description: '品牌名称' },
        keyword: { type: 'string', description: '关键词搜索（匹配名称或地址）' }
      }
    }
  }
}

const filterShoppingCenters = {
  type: 'function',
  function: {
    name: 'filter_shopping_centers',
    description: '筛选购物中心，支持按城市、名称关键词、星级等条件过滤',
    parameters: {
      type: 'object',
      properties: {
        city: { type: 'string', description: '城市名称' },
        keyword: { type: 'string', description: '购物中心名称关键词' },
        min_stars: { type: 'number', description: '最低星级，1-5之间的整数' }
      }
    }
  }
}

const locateCity = {
  type: 'function',
  function: {
    name: 'locate_city',
    description: '将地图视图定位到指定城市或地址',
    parameters: {
      type: 'object',
      required: ['location'],
      properties: {
        location: { type: 'string', description: '城市名或详细地址，如"上海"、"北京朝阳区"' }
      }
    }
  }
}

const toggleLayer = {
  type: 'function',
  function: {
    name: 'toggle_layer',
    description: '显示或隐藏地图图层',
    parameters: {
      type: 'object',
      required: ['layer', 'visible'],
      properties: {
        layer: {
          type: 'string',
          description: '图层名称：markers（我的门店）| competitors（竞品门店）| brand_stores（品牌门店）| shopping_centers（购物中心）'
        },
        visible: { type: 'boolean', description: '是否显示' }
      }
    }
  }
}

const clearFilters = {
  type: 'function',
  function: {
    name: 'clear_filters',
    description: '清除所有筛选条件，显示全部门店',
    parameters: { type: 'object', properties: {} }
  }
}

const activateTool = {
  type: 'function',
  function: {
    name: 'activate_tool',
    description: '激活地图工具',
    parameters: {
      type: 'object',
      required: ['tool'],
      properties: {
        tool: {
          type: 'string',
          description: '工具名称：measure（测量距离）| area（测量面积）| circle（绘制圆形）| heatmap（热力图）| cluster（聚合显示）| clear（清除绘制）| fit（定位全部数据）'
        }
      }
    }
  }
}

// ===== POI搜索类工具 =====

const poiAroundSearch = {
  type: 'function',
  function: {
    name: 'poi_around_search',
    description: '【必须使用】周边搜索POI。当用户提到"周边"、"附近"、"周围"时必须调用此工具。搜索指定位置周围的餐厅、商店等地点',
    parameters: {
      type: 'object',
      required: ['keywords'],
      properties: {
        location: { type: 'string', description: '中心点坐标，格式"lng,lat"（如"121.48,31.23"）。如果用户提供了地址名称，系统会自动解析为坐标。如果无法解析，工具会提示用户在地图上点击选择位置' },
        radius: { type: 'number', description: '搜索半径（米），默认2000米，最大5000米。如用户说"2公里"则设置为2000' },
        keywords: { type: 'string', description: '搜索关键词，如"咖啡厅"、"餐厅"、"超市"、"银行"等。可以是单个词或多个词' }
      }
    }
  }
}

const poiPolygonSearch = {
  type: 'function',
  function: {
    name: 'poi_polygon_search',
    description: '多边形搜索POI，在用户框选的区域范围内搜索',
    parameters: {
      type: 'object',
      required: ['coordinates', 'keywords'],
      properties: {
        coordinates: {
          type: 'array',
          description: '多边形顶点坐标数组，每个坐标格式为[lng, lat]',
          items: {
            type: 'array',
            items: { type: 'number' },
            minItems: 3
          }
        },
        keywords: { type: 'string', description: '搜索关键词，如"餐厅"、"银行"等' }
      }
    }
  }
}

const poiTextSearch = {
  type: 'function',
  function: {
    name: 'poi_text_search',
    description: '关键词搜索POI，在全国或指定城市内搜索关键词相关的地点',
    parameters: {
      type: 'object',
      required: ['keywords'],
      properties: {
        city: { type: 'string', description: '城市名称，不填则全国搜索，如"北京"、"上海"' },
        keywords: { type: 'string', description: '搜索关键词，如"火锅"、"咖啡"、"银行"等' }
      }
    }
  }
}

// ===== 商圈分析类工具 =====

const storePopulationDistribution = {
  type: 'function',
  function: {
    name: 'store_population_distribution',
    description: '对指定门店做商圈人口分析。根据门店名称找到目标门店，以该门店为圆心统计周边人口（需要已上传Shapefile人口数据）。用户说"XX门店人口分布"、"分析XX的商圈人口"时调用；用户提到"开车/驾车/步行 N 分钟能到哪、覆盖多少人口"时，用 scope=drive 或 walk 配合 minutes。',
    parameters: {
      type: 'object',
      required: ['store_keyword'],
      properties: {
        store_keyword: {
          type: 'string',
          description: '门店名称或关键词，用于在"我的门店"中查找目标门店，如"朝阳路店"、"北京一号店"'
        },
        scope: {
          type: 'string',
          description: '范围口径，三选一：round（半径圆，**默认**）| drive（驾车可达）| walk（步行可达）。用户没明确说"开车/步行"时必须用 round'
        },
        radius: {
          type: 'number',
          description: '分析半径（公里），默认2公里，范围0.5~10。⛔ 仅 scope=round 时生效；可达口径请用 minutes'
        },
        minutes: {
          type: 'array',
          items: { type: 'number' },
          description: '可达时间档（分钟），1~3 个，如 [10] 或 [5,10,15]，仅 scope=drive/walk 时有意义。⚠️ 每分析一次消耗一次可达范围探测配额，用前先告知用户'
        }
      }
    }
  }
}

const comparePopulation = {
  type: 'function',
  function: {
    name: 'compare_population',
    description: '对多家门店进行人口对比分析。用户说"对比门店A和门店B的人口"、"对比XX和YY的人口分布"、"哪些门店周边人口更多"等时调用此工具。返回后将跳转到数据页面进行门店对比操作（需要已上传Shapefile人口数据）。',
    parameters: {
      type: 'object',
      required: ['store_keywords'],
      properties: {
        store_keywords: {
          type: 'array',
          items: { type: 'string' },
          description: '门店名称列表，如["星巴克国贸店", "星巴克望京店"]，支持2-5家门店'
        },
        radius: {
          type: 'number',
          description: '分析半径（公里），默认2公里，范围0.5~10'
        }
      }
    }
  }
}

const compareStores = {
  type: 'function',
  function: {
    name: 'compare_stores',
    description: '对多家门店进行购买履历对比分析，对比到访人口、居住人口、工作人口等指标。用户说"对比门店A和门店B的购买数据"、"门店对比"、"对比XX和YY的客流"、"比较两家店的数据"等时调用此工具。需要2-5家门店。会打开数据管理页并自动弹出对比窗口，无需用户再找按钮。',
    parameters: {
      type: 'object',
      required: ['store_keywords'],
      properties: {
        store_keywords: {
          type: 'array',
          items: { type: 'string' },
          description: '门店名称列表，如["吴泾宝龙广场店", "成都世茂广场店"]，支持2-5家门店'
        },
        radius: {
          type: 'number',
          description: '分析半径（公里），默认2公里，范围0.5~10'
        }
      }
    }
  }
}

const storeRanking = {
  type: 'function',
  function: {
    name: 'store_ranking',
    description: '对全部门店进行人口数据排名，按"到访人口数""居住人口数""工作人口数"三个指标分别显示前10名和后10名。用户说"门店排名"、"门店排行"、"排名"、"哪些门店到访人口最多"、"门店人口排名"等时调用此工具。会打开数据管理页并自动弹出排名窗口。',
    parameters: {
      type: 'object',
      properties: {
        radius: {
          type: 'number',
          description: '分析半径（公里），默认2公里，范围0.5~10。如用户未指定半径则使用默认值。'
        }
      }
    }
  }
}

// ===== 统计查询类工具 =====

const queryStats = {
  type: 'function',
  function: {
    name: 'query_stats',
    description: '统计查询数据，如统计各城市门店数量、按类型统计等（由服务端执行）',
    parameters: {
      type: 'object',
      properties: {
        group_by: {
          type: 'string',
          description: '按哪个维度统计：city（城市）| store_type（类型）| store_category（分类）| brand（品牌）| district（区县）'
        },
        data_type: {
          type: 'string',
          description: '统计哪类数据：markers（我的门店）| competitors（竞品）| brand_stores（品牌门店）'
        }
      }
    }
  }
}

// ===== 城市数据类工具 =====

const queryCityData = {
  type: 'function',
  function: {
    name: 'query_city_data',
    description: '查询城市宏观统计数据（GDP、人口、人均收入等）。用户说"XX城市GDP多少"、"XX城市人口"、"XX城市人均收入"、"城市数据"时调用。',
    parameters: {
      type: 'object',
      required: ['city'],
      properties: {
        city: { type: 'string', description: '城市名称，如"北京"、"上海"、"广州"' }
      }
    }
  }
}

const queryMallTenants = {
  type: 'function',
  function: {
    name: 'query_mall_tenants',
    description: '查询商场餐饮商户信息。用户说"XX商场有哪些餐厅"、"XX商场的商户"、"商场商户"时调用，返回商户列表及分类统计。工具会先把商场名解析成商场ID（支持简称/带分店括号），解析不到会明说未收录。',
    parameters: {
      type: 'object',
      // 二选一：mall_name（用户原话，优先）或 mall_id（已知商场ID时更准）
      properties: {
        mall_name: { type: 'string', description: '商场名称，如"浦江城市生活广场"、"环球港"（可用简称，工具会做包含匹配）' },
        mall_id: { type: 'string', description: '商场ID（大众点评商场ID，18位数字）。已知时优先于 mall_name' },
        classification: { type: 'string', description: '按归类筛选，如"快餐"、"火锅"' },
        limit: { type: 'number', description: '返回条数，默认10' }
      }
    }
  }
}

const compareMallTenants = {
  type: 'function',
  function: {
    name: 'compare_mall_tenants',
    description: '对比多个商场的商户构成。用户说"对比XX和XX的商户"、"商场商户对比"时调用，返回各商场商户总数和分类统计。未收录的商场会被单独点名，不参与对比。',
    parameters: {
      type: 'object',
      properties: {
        malls: {
          type: 'array',
          items: { type: 'string' },
          description: '商场名称列表，2-5个，如["浦江城市生活广场", "上海颛桥万达广场"]'
        },
        mall_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '商场ID列表（已知时优先于 malls），与 malls 合计至少 2 个'
        },
        by_classification: { type: 'boolean', description: '是否按归类统计，默认true' }
      }
    }
  }
}

const calculatePotential = {
  type: 'function',
  function: {
    name: 'calculate_potential',
    description: '开店余地分析，分析某城市哪些区域适合开店。用户说"开店余地"、"XX城市还有开店空间吗"、"在哪开店好"时调用。',
    parameters: {
      type: 'object',
      required: ['city'],
      properties: {
        city: { type: 'string', description: '城市名称，如"上海"、"北京"' },
        radius: { type: 'number', description: '分析半径(km)，默认1' },
        min_stores: { type: 'number', description: '最低我的门店数，默认1' },
        min_competitors: { type: 'number', description: '最低竞品门店数，默认1' }
      }
    }
  }
}

// ===== 功能导航（v1.13.443）=====
// 单一工具覆盖 9 项「系统已开发、但提示词里没提」的功能入口。
// ⚠️ 抽成一个工具而不是 9 个：工具定义整段每次调用都要随 prompt 计费，9 个会把成本翻几倍。
// 🔴 admin 功能（智能选址）照列，但前端只用真实 router 跳转，权限交给既有路由守卫 —— AI 不绕过门禁。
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

const navigateToFeature = {
  type: 'function',
  function: {
    name: 'navigate_to_feature',
    description: '打开系统的功能页面（只做导航，不查数据、不扣配额）。用户说「打开XX」「带我去XX」「XX在哪」且明确是让我带路时用。可选：门店体检、候选点位、智能选址、城市洞察、商圈洞察、销售预测、品牌管理、基础数据、数据同步。',
    parameters: {
      type: 'object',
      required: ['feature'],
      properties: {
        feature: {
          type: 'string',
          enum: Object.keys(NAVIGATE_FEATURE_PATHS),
          description: '要打开的页面名称，必须从枚举里选'
        }
      }
    }
  }
}

const openStoreSmartsteps = {
  type: 'function',
  function: {
    name: 'open_store_smartsteps',
    description: '定位到指定门店并打开该门店的「联通人口数据」购买对话框（只跳转+打开弹窗，不筛选、不隐藏其他门店、不直接下单、不扣费）。用户说「购买XX店的联通人口」「给XX店买联通人口」「打开XX店的联通人口」时调用；⛔ 不要改用 filter_markers 筛选。',
    parameters: {
      type: 'object',
      required: ['store_keyword'],
      properties: {
        store_keyword: { type: 'string', description: '门店名称或关键词，匹配我的门店名称或地址，如"吴泾宝龙广场店"、"北京一号店"' }
      }
    }
  }
}

// ===== 汇总导出 =====

/**
 * 完整工具列表，供 AI 模型调用
 * ---
 * 新增工具步骤：
 * 1. 在本文件添加工具定义对象
 * 2. 在 aiExecutor.js 添加对应的 case 执行逻辑
 * 3. 在 AiAssistant.vue 的 getActionDescription 添加描述文字
 */
export const tools = [
  filterMarkers,
  filterCompetitors,
  filterBrandStores,
  filterShoppingCenters,
  locateCity,
  toggleLayer,
  clearFilters,
  activateTool,
  queryStats,
  poiAroundSearch,
  poiPolygonSearch,
  poiTextSearch,
  storePopulationDistribution,
  comparePopulation,
  compareStores,
  storeRanking,
  queryCityData,
  queryMallTenants,
  compareMallTenants,
  calculatePotential,
  navigateToFeature,
  openStoreSmartsteps
]

/**
 * 服务端执行的工具名称列表（需要查数据库）
 */
export const serverSideTools = ['query_stats', 'query_city_data', 'query_mall_tenants', 'compare_mall_tenants', 'calculate_potential']

/**
 * 所有工具名称（用于快速判断）
 */
export const allToolNames = tools.map(t => t.function.name)
