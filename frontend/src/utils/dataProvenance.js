/**
 * 结论型页面的「数据口径卡」统一文案出口（v1.13.332 / P0 ②，2026-11-09）
 *
 * 背景：平台里有不少「分数 / 预测值 / 置信度」型结论，过去只展示结果，
 * 不说明这份结论建立在什么数据上。最容易误读的两处：
 *   • 商圈洞察：基线商圈面是「联通人口版」但**未标注期次**
 *     （backend/src/routes/districts.js 的 BASE_DATA_MONTH = ''），只有点过
 *     「刷新最新数据」才有 YYYYMM；且刷新后只回商圈总人口，居住 / 工作
 *     人口按各半近似，不是实测值。
 *   • 销售预测：store_sales 是**用户自己导入**的，样本量随账号而变；
 *     不足 50 行时回退 L1 经验类比。结果卡里的「置信度 ±N%」是按匹配档位
 *     给的经验区间，不是统计意义上的置信区间。
 *
 * ⚠️ 这里只输出「已核实的口径」，不推导新指标、不臆造期次、不写死样本数。
 *    样本量一律从 /sales-forecast/stats 动态读，避免数据变了文案还在说旧数字。
 * ⛔ 禁止引入 @/router、@/stores 或其它入口侧模块（见 vite.config.js 里
 *    app-shared 的登记理由），否则会把地图库反向拖进首屏静态闭包。
 * ⚠️ 后续给其它结论页接数据卡时，在这里加一个 xxxProvenance()，模板与样式
 *    保持跟商圈洞察 / 销售预测同结构，别在组件里另写一套口径。
 */

/** YYYYMM → 2026 年 10 月；异常值原样返回，不猜 */
function formatMonth(ym) {
  const m = /^(\d{4})(\d{2})$/.exec(String(ym || ''))
  if (!m) return String(ym || '')
  return `${m[1]} 年 ${Number(m[2])} 月`
}

/**
 * 商圈洞察页：列表评分 / 详情分数共用一条口径
 * @param {{dataMonth?: string, districtCount?: number}} p
 */
export function districtProvenance({ dataMonth, districtCount = 0 } = {}) {
  const refreshed = !!dataMonth
  return {
    items: [
      // ⚠️ 不写服务码（v1.13.419）：口径卡是给业主看的，「1001」只会引出"这是什么"的追问
      { label: '数据来源', value: refreshed ? '联通人口接口（当期人口）' : '本地商圈面基线 · 联通人口版' },
      { label: '数据期次', value: refreshed ? formatMonth(dataMonth) : '未标注（基线数据）', tone: refreshed ? 'ok' : 'warn' },
      { label: '覆盖商圈', value: districtCount > 0 ? `${districtCount} 个（当前城市）` : '未选择城市' },
      { label: '评分口径', value: '固定经验权重，非统计模型；仅供同城横向比较' }
    ],
    note: refreshed
      ? '刷新只回商圈总人口，居住 / 工作人口按各半估算，不是实测值；综合评分仍沿用基线权重。'
      : '基线数据没有月份，评分适合在同一城市内横向比较，不宜跨期解读为「增长」；点「刷新最新数据」可拉取当期人口并标出真实期次。'
  }
}

/** 0.123 → 12.3%；非法值 → —（⛔ 不显示 NaN） */
function fmtPct(v) {
  return Number.isFinite(v) ? (v * 100).toFixed(1) + '%' : '—'
}

/**
 * 销售预测页：结果卡下方一条口径
 * v1.13.491：样本量改用**有样本的门店数**（sampleStores）而不是全部已开业门店数，
 *   并附朴素基线（同店去年值 / 同城同类型中位数），L1 明确写「经验类比（非统计模型）」。
 * @param {{stats?: object, result?: object}} p
 */
export function forecastProvenance({ stats, result } = {}) {
  const engine = result?.engine || ''
  const conf = result?.conf
  const bl = result?.baseline
  const sampleValue = stats
    ? `${stats.samples} 行 / ${stats.sampleStores ?? '—'} 家有销售样本的门店` +
      `（已开业共 ${stats.openStores ?? stats.stores ?? '—'} 家；样本最新年份 ${stats.latestYear ?? '—'}）`
    : '读取中'
  const items = [
    { label: '数据来源', value: '本账号导入的门店销售记录' },
    { label: '样本量', value: sampleValue },
    { label: '数据期次', value: '按录入年份，无统一期次' },
    {
      label: '当前引擎',
      value: engine ? ({ L1: 'L1 经验类比（非统计模型）', L2: 'L2 Ridge 回归', L3: 'L3 机器学习' }[engine] || engine) : '尚未运行',
      tone: engine === 'L1' || !engine ? 'warn' : 'ok'
    },
    // v1.13.436：竞品数（特征 comp500）自本版起按**本店品牌的竞品映射**收窄，
    // 训练与推理同口径。⛔ 只在有结果时展示 —— 没跑预测就谈「口径」会让人以为已经算过。
    ...(result?.radiusPoints
      ? [{
          label: '竞品口径',
          value: result.radiusPoints.compScope === 'mapped'
            ? `按「${result.radiusPoints.scopeBrand}」的竞品映射收窄（训练与推理同口径）`
            : '全量竞品（该门店品牌未配置竞品映射）',
          tone: result.radiusPoints.compScope === 'mapped' ? 'ok' : 'warn'
        }]
      : []),
    // v1.13.491：朴素基线（有结果才展示）
    ...(bl
      ? [{
          label: '朴素基线',
          value: [
            bl.sameStore ? `同店「去年值」MAPE ${fmtPct(bl.sameStore.mape)}` : null,
            bl.newStore ? `新店「同城同类型中位数」MAPE ${fmtPct(bl.newStore.mape)}` : null
          ].filter(Boolean).join(' · ') || '样本不足，无法计算',
          tone: 'warn'
        }]
      : [])
  ]

  let note
  if (!engine) {
    const gap = stats ? `距 L2 回归（${stats.l2} 行）还差 ${stats.l2Gap} 行` : '样本量读取中'
    note = `尚未出预测结果。${gap}；以当前样本即使出结果也会回退 L1 经验类比（非统计模型），仅供粗略参考。出结果后显示的「置信度 ±N%」是经验参考区间，不是统计意义上的置信区间。`
  } else if (engine === 'L1') {
    const gap = stats ? `距 L2 回归（${stats.l2} 行）还差 ${stats.l2Gap} 行` : '样本量读取中'
    note = `当前是 L1 经验类比（取相似参照店坪效中位数 × 面积），不是回归/机器学习模型，没有验证误差可比；${gap}。结果仅供粗略参考，录入真实销售后引擎会自动升级。`
  } else if (engine === 'L2') {
    note = '回归结果经过按门店分组的留一交叉验证；区间仍会受样本构成影响。'
  } else {
    note = '机器学习结果经过按门店分组的交叉验证，并要求验证误差不劣于 L2；特征归因见下方。'
  }
  if (result?.modelMape != null) {
    note += ` 当前模型验证 MAPE ${fmtPct(result.modelMape)}`
    if (bl?.newStore) {
      note += `；新店「同城同类型中位数」基线 MAPE ${fmtPct(bl.newStore.mape)}` +
        (result.beatsBaseline === true ? '（模型优于基线）' : result.beatsBaseline === false ? '（模型未优于基线，请谨慎参考）' : '')
    }
    note += '。'
  }
  if (conf != null) {
    note += `「置信度 ±${conf}%」是系统给出的经验参考区间，不是统计意义上的置信区间。`
  }
  return { items, note }
}
