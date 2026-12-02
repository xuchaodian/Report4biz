import { describe, it, expect } from 'vitest'
import { matchFaq, listFaqs } from '../../frontend/src/utils/faqMatch.js'

/**
 * 操作指引（FAQ）本机匹配 —— 单测
 *
 * 为什么放在 backend/tests：
 *   前端没有测试框架（frontend/package.json 里没有 vitest/jest），而 `faqMatch.js`
 *   是**纯 ESM、无 Vue 依赖**的模块，可被后端这条既有回归流水线（`npm test`）直接 import。
 *   放这里能让「🔴 宁可漏拦、不可误伤真指令」这条红线**有测试钉住**。
 *
 * v1.13.164：条目由 2 条扩到 6 条（导入门店 / 销售录入 / 查配额 / 个人中心）。
 *   新增条目的口径与老条目一致：疑问形态 ＋ 主题词分组命中 ＋ 无动作意图/排除词。
 * 2026-11-11（单独 bug 修复，不新增 FAQ）：export-report 增「立项 / 候选」排除词，
 *   C 段补反例，钉住「怎么生成立项报告」不被抢答成「导出购买履历报表」。
 */

describe('A. 正例：导出报表类问法必须命中', () => {
  const cases = [
    '怎么导出PDF报告',
    '怎么导出报表',
    '导出报表在哪',
    'PDF怎么导出',
    '如何导出excel',
    '报表怎么下载',
    '在哪里可以导出报告',
    '怎么导出 Excel 报表'
  ]
  for (const q of cases) {
    it(`命中 export-report：${q}`, () => {
      const r = matchFaq(q)
      expect(r, `「${q}」应命中`).toBeTruthy()
      expect(r.id).toBe('export-report')
    })
  }
})

describe('B. 正例：添加门店类问法必须命中', () => {
  const cases = [
    '怎么添加门店',
    '怎么添加一家新门店',
    '新增门店在哪',
    '如何录入门店',
    '怎么开店',
    '怎样新增店铺'
  ]
  for (const q of cases) {
    it(`命中 add-store：${q}`, () => {
      const r = matchFaq(q)
      expect(r, `「${q}」应命中`).toBeTruthy()
      expect(r.id).toBe('add-store')
    })
  }
})

describe('G. 正例：批量导入门店类问法必须命中（v1.13.164 新增）', () => {
  const cases = [
    '怎么导入门店',
    '怎么导入门店数据',
    '怎么批量导入门店',
    '如何上传门店清单',
    '怎么用excel导入门店',
    '门店怎么导入',
    'csv怎么导入门店',
    '怎么把地址解析成门店'
  ]
  for (const q of cases) {
    it(`命中 import-stores：${q}`, () => {
      const r = matchFaq(q)
      expect(r, `「${q}」应命中`).toBeTruthy()
      expect(r.id).toBe('import-stores')
    })
  }
})

describe('H. 正例：销售录入类问法必须命中（v1.13.164 新增）', () => {
  const cases = [
    '怎么录入销售额',
    '怎么上传销售数据',
    '销售数据怎么填',
    '如何维护门店业绩',
    '门店营业额在哪录入',
    '怎么补录销售'
  ]
  for (const q of cases) {
    it(`命中 sales-entry：${q}`, () => {
      const r = matchFaq(q)
      expect(r, `「${q}」应命中`).toBeTruthy()
      expect(r.id).toBe('sales-entry')
    })
  }
})

describe('I. 正例：查询剩余次数（配额）类问法必须命中（v1.13.164 新增）', () => {
  const cases = [
    '怎么查看剩余次数',
    '还剩多少次',
    '还有多少次',
    '配额在哪看',
    '我的余额在哪里',
    '怎么查看购买履历',
    '怎么查看充值履历',
    '剩余额度怎么查'
  ]
  for (const q of cases) {
    it(`命中 check-quota：${q}`, () => {
      const r = matchFaq(q)
      expect(r, `「${q}」应命中`).toBeTruthy()
      expect(r.id).toBe('check-quota')
    })
  }
})

describe('J. 正例：个人中心（改密码 / 邮箱 / Logo）类问法必须命中（v1.13.164 新增）', () => {
  const cases = [
    '怎么修改密码',
    '怎么改密码',
    '密码怎么换',
    '怎么改邮箱',
    '邮箱在哪里修改',
    '怎么修改公司名称',
    '怎么换公司logo',
    '怎么上传公司logo'
  ]
  for (const q of cases) {
    it(`命中 account-settings：${q}`, () => {
      const r = matchFaq(q)
      expect(r, `「${q}」应命中`).toBeTruthy()
      expect(r.id).toBe('account-settings')
    })
  }
})

describe('C. 🔴 反例：真指令与无关问题**绝不能**命中（误伤＝用户操作失败）', () => {
  const mustMiss = [
    // 动作意图 ⇒ 必须走 AI
    '帮我导出北京的报表',
    '给我导出上海的报表',
    '麻烦导出一下报表',
    '我要导出报表',
    '请帮我导出PDF',
    '直接导出一份报表给我',
    // 无疑是问方法（含具体限定）⇒ 属于指令
    '导出上海的报表',
    '导出报表',
    '导入北京的门店',
    '帮我导入门店',
    '帮我录入上海的销售数据',
    '帮我改密码',
    // 其他能力/无关问法
    '显示北京的已开业门店',
    '对比星巴克国贸店和望京店的人口',
    '开启热力图',
    '清除所有筛选条件',
    '今天上海天气怎么样',
    '帮我写一首关于春天的小诗',
    // 排除词：竞品 / 品牌 / 购物中心 / 销售 / 预测
    '怎么添加竞品门店',
    '怎么添加品牌门店',
    '怎么在购物中心里添加门店',
    '怎么导入竞品门店',
    '怎么上传竞品数据',
    // v1.13.443：「怎么做/怎么查看销售预测」已有专属 sales-forecast 条目，移到 K 组正例。
    // 其它模块（不该被任一新条目抢答）
    '怎么查看门店排名',
    '怎么使用相似店',
    // v1.13.443：「怎么设置品牌图标」已有专属 brand-icons 条目，移到下方 K 组正例。
    '怎么购买门店',
    '怎么删除门店',
    '怎么导出竞品数据',
    '怎么导出shp矢量文件',
    // 2026-11-11：立项报告 / 候选点位 ≠ 购买履历导出。
    // v1.13.443：前两条已有专属 candidates 条目（命中正确条目，移到 K 组正例）；
    //   含「导出/PDF」的这两条仍必须放行给 AI —— 那是「导出候选报表」动作，不是问入口。
    '如何生成立项报告PDF',
    '怎么导出候选点位报表'
  ]
  for (const q of mustMiss) {
    it(`不命中：${q}`, () => {
      expect(matchFaq(q), `「${q}」不该命中`).toBeNull()
    })
  }
})

describe('D. 边界输入', () => {
  it('空串 / null / undefined / 纯空白 ⇒ null', () => {
    expect(matchFaq('')).toBeNull()
    expect(matchFaq(null)).toBeNull()
    expect(matchFaq(undefined)).toBeNull()
    expect(matchFaq('   ')).toBeNull()
  })

  it('大小写与空格不影响匹配', () => {
    expect(matchFaq('  PDF 怎么 导出 ? ')?.id).toBe('export-report')
    expect(matchFaq('EXCEL报表如何导出')?.id).toBe('export-report')
    expect(matchFaq(' 门 店 怎 么 导 入 ')?.id).toBe('import-stores')
  })

  it('只有疑问词、没有主题词 ⇒ null', () => {
    expect(matchFaq('怎么办')).toBeNull()
    expect(matchFaq('这个怎么弄')).toBeNull()
  })

  it('⭐ 设计上刻意漏拦：缺宾语 ⇒ 交给 AI，不猜', () => {
    // 「怎么导出」没有「报表/报告/pdf/excel」⇒ 不猜
    expect(matchFaq('怎么导出')).toBeNull()
    // 「怎么导入」没有「门店/csv/表格」⇒ 不猜
    expect(matchFaq('怎么导入')).toBeNull()
    // 「怎么录入」没有「销售/业绩/班效」⇒ 不猜
    expect(matchFaq('怎么录入')).toBeNull()
  })

  it('⭐ 名词短语无疑问词 ⇒ 一律不拦（与「导出上海的报表」同形，边界划清）', () => {
    for (const q of ['导入门店', '批量导入门店', '销售录入', '剩余次数', '修改密码']) {
      expect(matchFaq(q), `「${q}」不该命中`).toBeNull()
    }
  })
})

describe('E. 身份分流（子公司成员）', () => {
  it('member 问添加门店 ⇒ 提示门店由集团下发，但**仍给步骤**（不改变可达性）', () => {
    const r = matchFaq('怎么添加门店', { orgRole: 'member' })
    expect(r).toBeTruthy()
    expect(r.id).toBe('add-store')
    expect(r.steps.length).toBeGreaterThan(0)
    expect(r.note).toContain('集团统一下发')
  })

  it('owner / 未登录身份 ⇒ 不带该提示', () => {
    for (const orgRole of ['owner', '', null, undefined]) {
      const r = matchFaq('怎么添加门店', { orgRole })
      expect(r).toBeTruthy()
      expect(r.note || '').not.toContain('集团统一下发')
    }
  })

  it('导出报表不受组织身份影响', () => {
    const r = matchFaq('怎么导出报表', { orgRole: 'member' })
    expect(r.id).toBe('export-report')
    expect(r.note || '').not.toContain('集团统一下发')
  })

  it('新增的 4 条均不受组织身份影响（member 与 owner 文案一致）', () => {
    for (const q of ['怎么导入门店', '怎么录入销售额', '还剩多少次', '怎么修改密码']) {
      const asMember = matchFaq(q, { orgRole: 'member' })
      const asOwner = matchFaq(q, { orgRole: 'owner' })
      expect(asMember?.id).toBe(asOwner?.id)
      expect(asMember?.note).toBe(asOwner?.note)
    }
  })
})

describe('F. 返回结构完整性（前端模板依赖这些字段）', () => {
  const ALL = ['怎么导出报表', '怎么添加门店', '怎么导入门店', '怎么录入销售额', '还剩多少次', '怎么修改密码']

  it('每条的字段齐备且 steps 非空', () => {
    for (const q of ALL) {
      const r = matchFaq(q)
      expect(typeof r.id).toBe('string')
      expect(typeof r.icon).toBe('string')
      expect(typeof r.title).toBe('string')
      expect(Array.isArray(r.steps)).toBe(true)
      expect(r.steps.length).toBeGreaterThanOrEqual(3)
      expect(typeof r.note).toBe('string')
    }
  })

  it('id 唯一', () => {
    const ids = ALL.map(q => matchFaq(q).id)
    expect(new Set(ids).size).toBe(ALL.length)
  })

  it('🔴 文案里的路径必须与源码一致（防改坏成「幻觉路径」）—— 163 的立命之本', () => {
    // 导出报告：右上角用户名 →「导出报表」→ 购买履历 →「导出PDF」  (MainLayout.vue:96-98/236-238)
    const exp = matchFaq('怎么导出报表').steps.join(' ')
    expect(exp).toContain('用户名')
    expect(exp).toContain('导出报表')
    expect(exp).toContain('导出PDF')
    expect(exp).toContain('购买履历')

    // 添加门店：地图左下「门店工具」面板 →「添加门店」→ 地图上点一下  (StoreControlPanel.vue)
    const add = matchFaq('怎么添加门店').steps.join(' ')
    expect(add).toContain('门店工具')
    expect(add).toContain('添加门店')
    expect(add).toContain('地图')

    // 导入门店：「我的门店」页 →「导入门店」→ CSV（name/latitude/longitude 必填）→「确定导入」
    //           (DataView.vue:19-30 / 346-387)；只有地址走「地址解析」(390-455)
    const imp = matchFaq('怎么导入门店').steps.join(' ')
    expect(imp).toContain('我的门店')
    expect(imp).toContain('导入门店')
    expect(imp).toContain('CSV')
    expect(imp).toContain('latitude')
    expect(imp).toContain('longitude')
    expect(imp).toContain('确定导入')
    expect(matchFaq('怎么导入门店').note).toContain('地址解析')

    // 销售录入：「我的门店」页 →「销售录入」→「门店年度销售录入」→ 年销售(万元)/面积(㎡)
    //           ＋「下载模板」「上传 Excel」                            (DataView.vue:45-47 / 662-674)
    const sale = matchFaq('怎么录入销售额').steps.join(' ')
    expect(sale).toContain('我的门店')
    expect(sale).toContain('销售录入')
    expect(sale).toContain('门店年度销售录入')
    expect(sale).toContain('年销售')
    expect(sale).toContain('下载模板')
    expect(sale).toContain('上传 Excel')

    // 剩余次数：右上角用户名下拉底部「剩余 N 次」(MainLayout.vue:103-110)
    //           ＋「个人中心」→「联通人口数据配额」卡片 (MyAccountView.vue:104-134)
    const quota = matchFaq('还剩多少次').steps.join(' ')
    expect(quota).toContain('用户名')
    expect(quota).toContain('剩余')
    expect(quota).toContain('个人中心')
    expect(quota).toContain('联通人口数据配额')
    expect(quota).toContain('购买履历')

    // 个人中心：用户名 →「个人中心」→ 新密码/确认密码 →「保存修改」 (MyAccountView.vue:19-99)
    const acc = matchFaq('怎么修改密码').steps.join(' ')
    expect(acc).toContain('用户名')
    expect(acc).toContain('个人中心')
    expect(acc).toContain('新密码')
    expect(acc).toContain('确认密码')
    expect(acc).toContain('保存修改')
    expect(acc).toContain('上传 Logo')
  })

  it('🔴 不得出现系统里不存在的入口名（历史幻觉案例）', () => {
    const all = ALL.map(q => {
      const r = matchFaq(q)
      return [r.title, ...r.steps, r.note].join(' ')
    }).join(' ')
    for (const ghost of ['数据报告模块', '新建门店', '报表中心', '导出中心', '系统设置页']) {
      expect(all, `文案里不该出现「${ghost}」`).not.toContain(ghost)
    }
  })

  it('listFaqs() 供快捷问句使用，且生成的问题自身能命中', () => {
    const list = listFaqs()
    expect(list.length).toBeGreaterThanOrEqual(15)
    for (const item of list) {
      expect(matchFaq(item.question)?.id, `「${item.question}」应命中 ${item.id}`).toBe(item.id)
    }
    // 问句不重复
    expect(new Set(list.map(i => i.question)).size).toBe(list.length)
  })
})

/** v1.13.443（2026-12-02）：9 项决策类功能的入口指引。
 *  背景：AI 助手提示词 + 20 工具只覆盖「地图操作 + 数据查询」，门店体检 / 候选点位 /
 *  智能选址 / 城市洞察 / 商圈洞察 / 销售预测 / 品牌图标 / 基础数据 / 数据同步 全无提及。
 *  补静态 FAQ（零 token、零幻觉），判据仍是疑问形态 + topic 分组 + 排除词。
 */
describe('K. v1.13.443 新增 9 项功能指引（正例）', () => {
  const cases = {
    'store-checkup': ['怎么给门店做体检', '门店信号灯在哪看', '如何查同品牌蚕食', '门店健康度怎么看'],
    'candidates': ['候选点位在哪看', '怎么生成立项报告', '立项报告怎么生成', '候选门店怎么推进阶段'],
    'site-select': ['智能选址入口在哪', '智能选址怎么用', '怎么打开自动选址'],
    'city-insight': ['城市洞察在哪看', '城市宏观数据在哪里', '怎么打开城市看板'],
    'district-insight': ['商圈洞察在哪看', '商圈评分在哪里', '怎么打开商圈分析'],
    'sales-forecast': ['销售预测在哪看', '怎么做销售预测', '怎么查看销售预测', '回本测算在哪'],
    'brand-icons': ['设置图标在哪', '怎么设置品牌图标', '品牌图标怎么改'],
    'base-data': ['基础数据在哪上传', '人口网格怎么上传', '怎么管理商圈图层', 'shapefile在哪上传'],
    'data-sync': ['数据同步在哪', '怎么从集团同步数据', '子公司怎么完成知情确认']
  }
  for (const [id, questions] of Object.entries(cases)) {
    for (const q of questions) {
      it(`命中 ${id}：${q}`, () => {
        const r = matchFaq(q)
        expect(r, `「${q}」应命中`).toBeTruthy()
        expect(r.id, `「${q}」不该被 ${r.id} 抢答`).toBe(id)
      })
    }
  }

  it('🔴 新增条目的路径必须与真实源码一致（防第二次幻觉）', () => {
    const get = (q) => {
      const r = matchFaq(q)
      return [r.title, ...r.steps, r.note].join(' ')
    }
    // DataView.vue:34「门店体检」独立按钮 + 体检页「重新计算」「分析品牌」
    const check = get('怎么给门店做体检')
    expect(check).toContain('我的门店'); expect(check).toContain('门店体检'); expect(check).toContain('重新计算')
    // CandidateView.vue: 重点候选/一般候选 + 标状态 / 推进记录 / 立项报告
    const cand = get('候选点位在哪看')
    expect(cand).toContain('候选点位'); expect(cand).toContain('重点候选'); expect(cand).toContain('立项报告')
    // SiteSelectView.vue: 仅管理员 + 付费确认前明示
    const site = get('智能选址入口在哪')
    expect(site).toContain('智能选址'); expect(site).toContain('管理员'); expect(site).toContain('配额')
    // MainLayout.vue:75-113 选址工作台下拉里的城市/商圈洞察 + 销售预测 VIP
    expect(get('城市洞察在哪看')).toContain('选址工作台')
    expect(get('商圈洞察在哪看')).toContain('数据口径')
    expect(get('销售预测在哪看')).toContain('VIP')
    // MainLayout.vue:155 个人下拉「设置图标」；个人中心是「公司 Logo」，两者不能混
    const icons = get('设置图标在哪')
    expect(icons).toContain('设置图标'); expect(icons).toContain('公司 Logo')
    // ShapefileView.vue: 拖拽 ZIP + 四页签；WGS84→GCJ-02
    const base = get('基础数据在哪上传')
    expect(base).toContain('ZIP'); expect(base).toContain('WGS84'); expect(base).toContain('城市数据')
    // DataSyncView.vue + MainLayout.vue:180 仅集团成员可见、知情确认不可代签
    const sync = get('数据同步在哪')
    expect(sync).toContain('知情确认'); expect(sync).toContain('从集团同步')
  })

  it('🔴 新条目不得互相抢答（每组只回自己那条）', () => {
    // 「免费门店体检」是官网链路，不应命中登录后的 store-checkup
    expect(matchFaq('怎么做免费门店体检')).toBeNull()
    // 「导入竞品数据」是数据动作，不是基础数据图层上传
    expect(matchFaq('怎么导入竞品数据')).toBeNull()
    // 「上传公司Logo」归个人中心，不是品牌图标
    expect(matchFaq('怎么上传公司logo')?.id).toBe('account-settings')
    // 「城市数据怎么看」命中城市洞察看板是合理的；但基础数据页签的问法必须归 base-data
    expect(matchFaq('城市数据怎么看')?.id).toBe('city-insight')
    expect(matchFaq('基础数据里的城市数据页签在哪')?.id).toBe('base-data')
  })
})
