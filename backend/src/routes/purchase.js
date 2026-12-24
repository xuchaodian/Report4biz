import express from 'express'
import crypto from 'crypto'
import fs from 'fs'
import { tmpdir } from 'os'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { exec } from 'child_process'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'
import { buildSummaryValues, summaryValue } from '../utils/unicomSummaryValues.js'
import { UNICOM_SUMMARY_COLS } from '../utils/unicomSummaryCols.js'
import { mapWithConcurrency } from '../utils/concurrency.js'
import { PURCHASE_SHARE_SECRET } from '../config.js'
import { visibleScope, readableUserIds, sourceLabels, placeholders, scopeSummary, historyScope, historyScopeSummary } from '../utils/visibleScope.js'
import { STORE_ONLY_SQL, storeOnlySql, IMPORT_FLAG_SQL, isReportPurchase, isDistrictPurchase, storeTypeLabel, REPORT_SOURCE_NOTE, DISTRICT_SOURCE_NOTE, storedServiceCodes } from '../utils/purchaseScope.js'
import { resolveCompBrands, resolveCompBrandsByStore, competitorWhere } from '../utils/competitorScope.js'
import NodeCache from 'node-cache'
import * as XLSX from 'xlsx'

const __dirname = dirname(fileURLToPath(import.meta.url))
const router = express.Router()
const SHARE_SECRET = PURCHASE_SHARE_SECRET
// v1.13.519：购买履历列表上限（非 root-admin 的 /history 只返回最近 N 条；此前 500）。
//   线上 500 曾截掉 zensho_sh_01 的 375 条 / zensho_cn_hq 的 112 条老记录（列表+导出勾选都不可见）。
//   提到 2000 覆盖现状（单账号最大 875 条，全库 1533 条），同时保留硬上限防异常数据撑爆响应；
//   超出时接口回传 historyTotal / historyTruncated，前端提示「仅显示最近 N 条」。
const HISTORY_LIST_CAP = 2000

// 分享 token 生成/校验（v1.13.105 S-H2 加固）
// 旧实现 = HMAC(secret, id).slice(16)：无盐无过期，且密钥曾可回退到源码公开值 → 可遍历 id 伪造分享链接读他人付费数据。
// 新实现 = 签名携带过期时间：token = base36(exp).hmacHex20，其中 hmac = HMAC(sha256, secret, `${id}:${exp}`)；
// 无密钥（env 未配、无默认回退）时分享功能整体禁用。旧链接（无 '.' 结构）一律失效，需重新生成。
const SHARE_TTL_MS = 30 * 24 * 3600 * 1000 // 有效期 30 天
function buildShareToken(id) {
  if (!SHARE_SECRET) throw new Error('分享密钥未配置')
  const exp = Date.now() + SHARE_TTL_MS
  const sig = crypto.createHmac('sha256', SHARE_SECRET).update(`${id}:${exp}`).digest('hex').slice(0, 20)
  return `${exp.toString(36)}.${sig}`
}
function verifyShareToken(id, token) {
  if (!SHARE_SECRET) return false
  try {
    const parts = String(token || '').split('.')
    if (parts.length !== 2) return false
    const exp = parseInt(parts[0], 36)
    if (!Number.isFinite(exp) || exp < Date.now()) return false // 过期拒绝
    const expect = crypto.createHmac('sha256', SHARE_SECRET).update(`${id}:${exp}`).digest('hex').slice(0, 20)
    return parts[1] === expect
  } catch (e) {
    return false
  }
}

// M6：详情接口 result_data 解析结果缓存（购买记录内容不可变，键含长度防 id 复用）
// 避免用户反复打开同一门店详情时重复 JSON.parse 大 payload
//
// 🔴🔴 2026-12-11 事故：这里曾用 node-cache 默认配置（useClones=true），而 node-cache
//   每次 get / set 都会**深拷贝整个值**。实测 15.5MB 的对象 clone 需 8000ms，同一对象
//   JSON.parse 只要 92ms —— 缓存比不缓存慢 87 倍，且拷贝是同步的，会钉死事件循环。
//   生产上用户反复打开一条 9.5MB 的购买详情（id=13，上海正大广场）即把后端打到 100% CPU，
//   /api/health 连续 6 分钟无响应。⛔ 不要改回 useClones=true。
//   值本身只读（解析后仅做 1016 过滤与序列化返回），不需要防御性拷贝。
//
// 同时限制可缓存体积：超过 PARSE_CACHE_MAX_BYTES 的大 payload 直接走 JSON.parse
//   （92ms 可接受），避免 200 个键 × 数 MB 常驻内存把 RSS 顶到护栏阈值。
const PARSE_CACHE_MAX_BYTES = 512 * 1024
const parsedResultCache = new NodeCache({
  stdTTL: 300, checkperiod: 60, maxKeys: 200, useClones: false
})

// 封装 child_process.exec 为 Promise（批量导出复用）
const runExec = (cmd, timeout = 30000) => new Promise((resolve, reject) => {
  exec(cmd, { timeout, maxBuffer: 1024 * 1024 * 100 }, (err, stdout, stderr) => {
    if (err) return reject(err)
    resolve({ stdout, stderr })
  })
})

/**
 * 单条购买记录的可见性判定，并返回该行**所属账号** id（v1.13.156 集团可见域）。
 *
 * ★ 为什么必须走本函数而不是直接按 id 查：
 *   三个导出端点把渲染交给 `export_excel.py`，而该脚本是**直连磁盘 SQLite**、
 *   按 `WHERE id = ? AND user_id = ?` 取行。所以「授权」只能在 Node 侧完成，
 *   再把行所属账号 id 传下去 —— 若传 `req.user.id`，集团 owner 导出子公司记录时
 *   脚本查不到行、静默失败（surface 上是"导出失败/页数空白"，极难排查）。
 *
 * @returns {number|null} 所属 user_id；null = 不存在或不在可见域（调用方一律当 404 处理）
 */
/**
 * 可见域内的购买记录「行归属」+ 导出脚本所需的最小字段（v1.13.432 升级）。
 *
 * 原来只回 `user_id`（`visiblePurchaseOwner`），于是 export_excel.py 的竞品口径
 * 只能靠 `store_name` 在 Python 里自己解（那份自研解析没接集团继承 / mode='all'，
 * 见 utils/competitorScope.js::resolveCompBrandsByStore 的注释）。
 * 现在把 `store_name` 一并带回：Node 侧解析好品牌集合、经环境变量交给脚本。
 *
 * 🔴 `store_name` 必须取自**这行本身**（`purchases.store_name`），
 *    ⛔ 不要用 req.body/query 传进来的名字 —— 否则可构造「用 A 店的映射过滤 B 店的竞品」。
 * @returns {{userId:number, storeName:string}|null} null = 不在可见域（调用方回 404）
 */
function visiblePurchaseRow(db, viewerId, purchaseId) {
  // v1.13.505：详情内导出（Excel/PDF/地图）与详情读取共用同一可见域；
  //   id=1 的 admin（库内 role='admin'）可导出任意账号的记录（只读）。
  const ids = historyScope(db, viewerId).ids
  const row = db.prepare(
    `SELECT user_id, store_name FROM purchases WHERE id = ? AND user_id IN (${placeholders(ids.length)})`
  ).get(purchaseId, ...ids)
  return row ? { userId: Number(row.user_id), storeName: String(row.store_name || '') } : null
}

/**
 * 把「本次导出生效的竞品品牌集合」落成临时 JSON，交给 `export_excel.py`（v1.13.432）。
 *
 * 为什么走文件 + 环境变量，而不是命令行第 6 位参数：
 *   脚本的第 6/7/8 位已被竞品/购物中心/地图截图路径占用，且三者都是**可选**的
 *   —— 前面缺一位后面就会整体错位。用 `R4B_COMP_SCOPE_FILE` 则参数顺序一字不动。
 *
 * 🔴 `null` 也必须**落文件**：脚本靠「文件内容为 null」区分「全量口径」与
 *    「压根没传口径」（后者会往 stderr 告警，提示这可能是手工调用）。
 *
 * @param {null|string[]} compBrands `resolveCompBrandsByStore()` 的结果
 * @returns {{file:string, cleanup:()=>void}}
 */
export function writeCompScopeFile(compBrands) {
  const file = join(
    tmpdir(),
    `r4b_compscope_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`
  )
  fs.writeFileSync(file, JSON.stringify(compBrands ?? null), 'utf8')
  return {
    file,
    cleanup: () => { try { fs.unlinkSync(file) } catch { /* 已被清理或权限不足，忽略 */ } }
  }
}

/** 拼出「带竞品口径环境变量」的 python 命令前缀（batch / 单条 / PDF 三处共用） */
function compScopeEnvPrefix(scopeFile) {
  return `R4B_COMP_SCOPE_FILE="${scopeFile}" `
}

/**
 * 半径展示文本（v1.13.183）。
 *
 * ★ 为什么抽成单一函数：这段逻辑原先**只内联在 `GET /history` 里**（产出 `radius_display`），
 *   而 `GET /by-store/:storeName` 未产出该字段 ⇒ 门店弹窗「已购报表」只能渲染原始列值，
 *   直接显示成 `[2000]`（`purchases.radius` 存的是 `JSON.stringify([2000])` 串）。
 *   ⇒ 按项目铁律「**派生/解析算法必须抽成单一函数共用**」（158 根因）把两处合一。
 *
 * 兼容三种存量形态：JSON 数组串 `'[2000]'` / JSON 数字 `2000` / 纯数字字符串 `'2000'`。
 * ⚠️ 与抽取前的 `/history` 内联版相比，仅统一了「数字分支」的单位写法（原写 `' 米'` 带空格；
 *    该分支要求 `radius` 已是 number，而两条 INSERT 路径都写 JSON 串 ⇒ 实际不可达，零行为变化）。
 *
 * @param {*} raw `purchases.radius` 原始列值
 * @returns {string} 如 `'2000米'`、`'500米, 1000米'`；识别不出时原样返回（不抛错、不返回 undefined）
 */
export function formatRadiusDisplay(raw) {
  if (raw === null || raw === undefined || raw === '') return ''
  let display = raw
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) display = parsed.map((r) => r + '米').join(', ')
    else display = parsed
  } catch (e) { /* 非 JSON 串（如老数据 '2000'）：保持原值走下方兜底 */ }
  if (typeof display === 'number') display = display + '米'
  return display
}

/**
 * 获取用户配额信息
 */
router.get('/quota', authenticate, (req, res) => {
  try {
    const db = getDb()
    const user = db.prepare('SELECT id, username, quota FROM users WHERE id = ?').get(req.user.id)
    
    if (!user) {
      return res.status(404).json({ message: '用户不存在' })
    }
    
    // 计算已使用的配额（当前，仅 active）
    const usedResult = db.prepare(`
      SELECT COALESCE(SUM(quota_used), 0) as used
      FROM purchases
      WHERE user_id = ? AND status = 'active'
    `).get(req.user.id)

    // 累计已使用（含软删除的 inactive 记录）
    const cumUsedResult = db.prepare(`
      SELECT COALESCE(SUM(quota_used), 0) as used
      FROM purchases
      WHERE user_id = ?
    `).get(req.user.id)

    // 累计分配（净购买 = 所有变化的代数和：购买+，退款-）
    const cumResult = db.prepare(`
      SELECT COALESCE(SUM(change_amount), 0) as cum
      FROM quota_history WHERE user_id = ?
    `).get(req.user.id)
    const cumulativeTotal = cumResult?.cum || (user.quota || 0)

    // 获取运营商当前剩余配额
    const quotaRecord = db.prepare(`SELECT initial_quota, remaining_quota FROM admin_quota WHERE id = 1`).get()
    const initialQuota = quotaRecord?.initial_quota || 0
    const remainingQuota = quotaRecord?.remaining_quota || 0
    
    res.json({
      total: user.quota || 0,  // 当前配额（管理员最近一次设定值）
      cumulativeTotal,  // 累计分配（净购买：购买+，退款-）
      used: usedResult?.used || 0,  // 当前已使用（active）
      cumulativeUsed: cumUsedResult?.used || 0,  // 累计已使用（含软删除）
      available: Math.max(0, (user.quota || 0) - (usedResult?.used || 0)),  // 用户剩余次数（仅展示用；与管理端 users.js:41 同口径加下限，防 quota 被下调后显示负数）
      initialQuota,  // 初始总配额
      remainingQuota  // 运营商当前剩余配额
    })
  } catch (error) {
    console.error('获取配额失败:', error)
    res.status(500).json({ message: '获取配额失败' })
  }
})

/**
 * 获取用户配额分配履历（管理员分配/退款记录）
 *
 * ★ v1.13.440：补 `operator_name` —— 写入侧（`users.js` 的 PUT /:id）一直是记了操作人的，
 *   但这个接口原先只 SELECT 6 个字段，**用户看得到"被加了 100 次"，看不到"是谁加的"**。
 *   存量行（v1.13.320 之前的操作）operator 为空，前端显示「—」。
 */
router.get('/quota-history', authenticate, (req, res) => {
  try {
    const db = getDb()
    const history = db.prepare(`
      SELECT id, old_quota, new_quota, change_amount, action, operator_id, operator_name, created_at
      FROM quota_history
      WHERE user_id = ?
      ORDER BY created_at DESC, id DESC
    `).all(req.user.id)
    res.json({ history })
  } catch (error) {
    console.error('获取配额履历失败:', error)
    res.status(500).json({ message: '获取配额履历失败' })
  }
})

/**
 * 购买配额（此接口已停用，配额需通过管理员从联通购买）
 */
router.post('/buy', authenticate, (req, res) => {
  try {
    // 此接口已停用，用户配额需通过管理员分配
    res.status(403).json({ 
      message: '配额购买功能已停用，请联系管理员从运营商购买配额后分配给您' 
    })
  } catch (error) {
    console.error('购买配额失败:', error)
    res.status(500).json({ message: '操作失败' })
  }
})

/**
 * 使用配额查询（已下线 v1.13.105 B2/S-H1）
 * 原 POST /use 允许客户端自报 quotaUsed + 任意 resultData 注入假购买记录（计费旁路 + XSS 弹药源）。
 * 无前端调用、语义与 smartsteps/query 重复 → 整体移除。请求本路由返回 404。
 * 真实购买统一走 /api/smartsteps/query（服务端固定扣 1，见 smartsteps.js）。
 */

/**
 * 获取购买历史（静态路由必须在 /:id 之前）
 *
 * ★ v1.13.156 集团可见域：范围从 `user_id = 我` 放宽为 `user_id IN 可见域`。
 *   集团 owner ⇒ 自己 + 全部「允许被拉取」的子公司；其余账号 ⇒ 只有自己（行为不变）。
 *   每行回传 `owner_user_id / owner_name / is_self`，前端据此打「来源」标签。
 * ⚠️ 「购买后剩余配额」必须按**行所属账号**分别累计 —— 原来统一用 req.user.quota 扣减，
 *   在跨账号混排时会扣成负数。改为按 owner 分组各扣自己的 users.quota。
 */
router.get('/history', authenticate, (req, res) => {
  try {
    const db = getDb()
    // v1.13.505：id=1 的 admin（库内 role='admin'）走 historyScope 全量只读
    //   （列表/筛选/来源标注）；其它账号行为与原 visibleScope 完全一致。
    const vis = historyScope(db, req.user.id)
    const ids = vis.ids
    const labels = sourceLabels(db, req.user.id, ids)

    // 🔴 v1.13.440：**失败记录默认不显示，但必须可查**。
    //   背景：`/query` 在上游失败或空数据时也会写一行 `purchases`（status='failed'、quota_used=0），
    //   但本接口原先写死 `status='active'` ⇒ 用户点了 3 次只看到 1 条，
    //   于是怀疑"失败的是不是也扣了钱"，而**没有任何工具能自证**。
    //   （当场有「本次未消耗配额」的提示，但提示不留存，事后查不到。）
    //   ⇒ 加 `includeFailed=1` 开关，把失败行一并返回，由前端标「失败 · 未扣费」。
    const includeFailed = ['1', 'true', 'yes', 'on'].includes(String(req.query.includeFailed || '').toLowerCase())
    const statusWhere = includeFailed
      ? `(p.status = 'active' OR p.status = 'failed')`
      : `p.status = 'active'`

    // 各可见账号的当前配额（按 owner 分别累计剩余，见上方注释）
    const quotaByUser = new Map()
    const qStmt = db.prepare(`SELECT COALESCE(quota, 0) AS quota FROM users WHERE id = ?`)
    for (const id of ids) quotaByUser.set(Number(id), Number(qStmt.get(id)?.quota || 0))

    // 查询购买记录，关联门店表获取城市/区县/门店编号，并计算当日流水号
    // 🔴 v1.13.505 性能修复（放 admin 全量 1501 条时暴露，实测会卡死后端 60s+）：
    //   ① 原 `day_seq` 用相关标量子查询（对每行再扫本账号历史行）⇒ O(n²)：
    //      native sqlite3 下 uid=4（846 行）单次 52s、6 账号全量 70s；
    //      换成窗口累计（按 user_id + 日期分组、id 升序累加 active 计数）语义等价，6 账号约 0.2s。
    //   ② 原 `${IMPORT_FLAG_SQL}` 放在主查询里，与窗口同算时会被反复求值（+2s）；
    //      拆成独立轻量查询只取命中的 id，再在 JS 里打 `is_import`（判据仍唯一来自 IMPORT_FLAG_SQL）。
    const purchases = db.prepare(`
      WITH base AS (
        SELECT
          p.id,
          p.user_id,
          p.store_name,
          p.store_type,
          p.center_lng,
          p.center_lat,
          p.radius,
          p.city_month,
          p.quota_used,
          p.status,
          p.created_at,
          substr(p.created_at, 1, 10) as order_date,
          SUM(CASE WHEN p.status = 'active' THEN 1 ELSE 0 END) OVER (
            PARTITION BY p.user_id, substr(p.created_at, 1, 10)
            ORDER BY p.id
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
          ) as day_seq
        FROM purchases p
        WHERE p.user_id IN (${placeholders(ids.length)}) AND ${statusWhere}
      )
      SELECT
        b.*,
        COALESCE(m.city, sc.city) as city,
        COALESCE(m.district, sc.district) as district,
        m.store_code
      FROM base b
      LEFT JOIN markers m ON m.id = (
        SELECT m2.id FROM markers m2
         WHERE m2.user_id = b.user_id AND m2.name = b.store_name
         ORDER BY (m2.merged_into IS NULL) DESC, m2.updated_at DESC, m2.id DESC
         LIMIT 1
      )
      LEFT JOIN store_candidates sc ON sc.id = (
        SELECT c2.id FROM store_candidates c2
         WHERE c2.user_id = b.user_id AND c2.name = b.store_name
         ORDER BY c2.updated_at DESC LIMIT 1
      )
      ORDER BY b.created_at DESC, b.id DESC
      ${vis.allAccess ? '' : `LIMIT ${HISTORY_LIST_CAP}`}
    `).all(...ids)

    // Excel 导入行 id 集合（判据仍是 IMPORT_FLAG_SQL，只查 id 不查宽列）
    const importedIds = new Set(
      db.prepare(`
        SELECT id FROM purchases p
         WHERE p.user_id IN (${placeholders(ids.length)}) AND ${statusWhere}
           AND ${IMPORT_FLAG_SQL}
      `).all(...ids).map(r => Number(r.id))
    )

    // 计算每笔订单购买后的剩余配额（按所属账号分组；时间正序累计）
    // ⚠️ 失败行 quota_used 恒为 0，不参与累计（留 `status === 'active'` 判断是防历史脏数据）
    // 🔴 v1.13.516：必须基于**该账号全部历史行**累计，不能只在返回列表上算 ——
    //   非 root-admin 展示列表有上限截断，若在截断行上正序累计会漏掉更早记录的扣费，
    //   `remaining` 虚高（zensho_sh_01：871 条 active，截断 500 条 ⇒ 首行显示 149 而实际 60）。
    //   全量累计只取 4 列轻量查询（无 JOIN/窗口函数），与展示列表解耦；展示仍按 HISTORY_LIST_CAP 截断。
    // 🔴 v1.13.519：上限 500→2000；本查询同时给出**全量条数** historyTotal（判定是否截断用，口径与列表同）。
    const historyForRunning = db.prepare(`
      SELECT p.id, p.user_id, p.quota_used, p.status
        FROM purchases p
       WHERE p.user_id IN (${placeholders(ids.length)}) AND ${statusWhere}
       ORDER BY p.created_at ASC, p.id ASC
    `).all(...ids)
    const running = new Map()
    const remainingByRowId = new Map()
    for (const p of historyForRunning) {
      const uid = Number(p.user_id)
      const used = (running.get(uid) || 0) + (p.status === 'active' ? (p.quota_used || 0) : 0)
      running.set(uid, used)
      remainingByRowId.set(p.id, (quotaByUser.get(uid) || 0) - used)
    }
    // v1.13.519：全量口径条数/是否被上限截断（historyForRunning 与列表用同一 statusWhere/可见域）
    const historyTotal = historyForRunning.length
    const historyTruncated = historyTotal > purchases.length

    const formatted = purchases.map((p) => {
      // 订单编号 = 门店编号 + 日期(YYYYMMDD) + 当日流水(3位)
      const dateStr = String(p.order_date || '').replace(/-/g, '')
      const seqStr = String(p.day_seq || 0).padStart(3, '0')
      const isFailed = p.status === 'failed'
      // 🔴 v1.13.440：失败行**不占当日订单流水**（day_seq 只数 active）⇒ 它的 seq 会与当天最后一条
      //   成功订单撞号。改用 `ERR + 日期 + 自增 id`，保证唯一且一眼能看出是失败单。
      // 🔴 v1.13.342：report 型没有门店编号 ⇒ 固定 RPT 前缀，别把候选点位名当编号
      // 🔴 v1.13.439：district（商圈刷新）同理 ⇒ 固定 DST 前缀
      const order_no = isFailed
        ? `ERR${dateStr}${String(p.id).padStart(4, '0')}`
        : isReportPurchase(p.store_type)
          ? `RPT${dateStr}${seqStr}`
          : isDistrictPurchase(p.store_type)
            ? `DST${dateStr}${seqStr}`
            : `${p.store_code || p.store_name || 'XXXX'}${dateStr}${seqStr}`
      const label = labels.get(Number(p.user_id)) || { name: `#${p.user_id}`, isSelf: false }
      return {
        id: p.id,
        order_no,
        store_name: p.store_name || '-',
        store_type: p.store_type || '-',
        store_type_label: storeTypeLabel(p.store_type),
        is_report: isReportPurchase(p.store_type),
        is_district: isDistrictPurchase(p.store_type),
        // v1.13.440：失败单要让用户一眼看出「这次没扣钱」
        status: p.status || 'active',
        is_failed: isFailed,
        source_note: isReportPurchase(p.store_type)
          ? REPORT_SOURCE_NOTE
          : (isDistrictPurchase(p.store_type) ? DISTRICT_SOURCE_NOTE : ''),
        center_lng: p.center_lng,
        center_lat: p.center_lat,
        radius: p.radius,
        city_month: p.city_month,
        quota_used: p.quota_used || 0,
        remaining: remainingByRowId.get(p.id),  // 该订单购买后的剩余配额（所属账号口径）
        created_at: p.created_at,
        // v1.13.444：这一行是「Excel 导入」还是「真调联通购买」。
        //   v1.13.505：主查询不再带 LIKE（宽度+窗口叠加会倍增耗时），改用 importedIds（同源 IMPORT_FLAG_SQL）。
        //   与 /by-store 同一判据（IMPORT_FLAG_SQL），两处口径必须一致。
        is_import: importedIds.has(Number(p.id)),
        // 来源（集团视角「这是谁买的」）
        owner_user_id: Number(p.user_id),
        owner_name: label.name,
        is_self: !!label.isSelf,
        // 优先使用门店表的地址，如果没有则显示坐标
        city: p.city || '-',
        district: p.district || '-',
        location: (p.city || p.district) ? `${p.city || ''}${p.district || ''}`.replace(/^,|,$/g, '') : '-'
      }
    })

    // 解析半径显示（v1.13.183：抽成 formatRadiusDisplay()，与 /by-store 共用同一实现）
    const enriched = formatted.map((p) => ({
      ...p,
      radius_display: formatRadiusDisplay(p.radius)
    }))

    res.json({ purchases: enriched, historyTotal, historyTruncated, ...historyScopeSummary(db, req.user.id) })
  } catch (error) {
    console.error('获取历史失败:', error)
    res.status(500).json({ message: '获取历史失败' })
  }
})

/**
 * 只读可见域摘要（供 UI 渲染「来源」下拉/标签；集团 owner 才有成员）。
 * GET /api/purchase/visible-scope
 * ⚠️ 只回展示名与开关，不回配额、不回任何业务数据。
 */
router.get('/visible-scope', authenticate, (req, res) => {
  try {
    // v1.13.505：与 /history 同源（admin 全量只读分支由 historyScopeSummary 统一给出）
    res.json(historyScopeSummary(getDb(), req.user.id))
  } catch (error) {
    console.error('获取可见域失败:', error)
    res.status(500).json({ message: '获取可见域失败' })
  }
})

/**
 * 批量获取门店购买次数（一次查询所有门店）
 * ★ v1.13.156 集团可见域：集团 owner 统计口径含子公司已购记录
 *   （同名门店跨账号合计 —— 集团视角「这家店买过几次」本就应该合并计数）
 */
router.get('/store-counts', authenticate, (req, res) => {
  try {
    const db = getDb()
    const ids = readableUserIds(db, req.user.id)

    // 查询所有门店的购买次数与最近数据年月（按 store_name 分组，city_month 为 YYYYMM 字符串可排序取 MAX）
    const counts = db.prepare(`
      SELECT 
        store_name,
        COUNT(*) as count,
        MAX(city_month) as latest_city_month
      FROM purchases p
      WHERE user_id IN (${placeholders(ids.length)}) AND status = 'active' AND store_name IS NOT NULL AND store_name != ''
        AND ${STORE_ONLY_SQL}
      GROUP BY store_name
    `).all(...ids)

    // ★ v1.13.468：「门店对比」要按分析半径筛店 ⇒ 需要每家店「买过哪几档」。
    //   ⛔ 不要在弹窗里对每家店逐个调 /by-store —— 生产库 3000+ 门店就是 3000+ 次请求。
    //   这里与上面同一条可见域 + STORE_ONLY_SQL（报表型 purchases 不算门店档位）。
    //   返回的档位一律是**米**、去重升序；radius 列存的是 JSON 文本（'[500]' / '[1000,3000]'），
    //   老数据也可能是裸数字，所以解析失败就按单值处理。
    const radiusRows = db.prepare(`
      SELECT p.store_name, p.radius
      FROM purchases p
      WHERE p.user_id IN (${placeholders(ids.length)}) AND p.status = 'active'
        AND p.store_name IS NOT NULL AND p.store_name != ''
        AND ${STORE_ONLY_SQL}
      GROUP BY p.store_name, p.radius
    `).all(...ids)

    const radiiByStore = new Map()
    for (const row of radiusRows) {
      let parsed = row.radius
      try { parsed = JSON.parse(row.radius) } catch (e) { /* 裸数字/异常值：按单值走 */ }
      const list = Array.isArray(parsed) ? parsed : [parsed]
      const set = radiiByStore.get(row.store_name) || new Set()
      list
        // 🔴 radius 为 NULL 的行（只买了商圈/报告的店）会走到这里：
        //    JSON.parse(null) ⇒ null，而 `Number(null) === 0` ⇒ 会凭空多出一个 0 米档，
        //    前端下拉就会冒出「0 公里」这种选项。必须先剔掉空值再转数字。
        .filter(v => v !== null && v !== undefined && v !== '')
        .map(v => Math.round(Number(v)))
        .filter(v => Number.isFinite(v) && v > 0)
        .forEach(r => set.add(r))
      radiiByStore.set(row.store_name, set)
    }

    // 转换为 {门店名称: {count, latest_city_month, radii}} 的格式
    const result = {}
    counts.forEach(item => {
      const set = radiiByStore.get(item.store_name)
      result[item.store_name] = {
        count: item.count,
        latest_city_month: item.latest_city_month || null,
        // v1.13.468：该门店已购买/导入过的半径档位（米，去重升序）
        radii: set ? [...set].sort((a, b) => a - b) : []
      }
    })

    res.json({ counts: result })
  } catch (error) {
    console.error('获取门店购买次数失败:', error)
    res.status(500).json({ message: '获取失败' })
  }
})

/**
 * 按门店名称查询购买履历
 * ★ v1.13.156 集团可见域：集团 owner 可查到子公司为该门店买的履历（带来源标注）
 */
router.get('/by-store/:storeName', authenticate, (req, res) => {
  try {
    const { storeName } = req.params
    const db = getDb()
    const ids = readableUserIds(db, req.user.id)
    const labels = sourceLabels(db, req.user.id, ids)

    const purchases = db.prepare(`
      SELECT
        p.id,
        p.user_id,
        p.store_name,
        p.store_type,
        p.center_lng,
        p.center_lat,
        p.radius,
        p.city_month,
        p.quota_used,
        p.created_at,
        ${IMPORT_FLAG_SQL} AS is_import,
        m.city,
        m.district
      FROM purchases p
      LEFT JOIN markers m ON m.id = (
        SELECT m2.id FROM markers m2
         WHERE m2.user_id = p.user_id AND m2.name = p.store_name
         ORDER BY (m2.merged_into IS NULL) DESC, m2.updated_at DESC, m2.id DESC
         LIMIT 1
      )
      WHERE p.user_id IN (${placeholders(ids.length)}) AND p.store_name = ? AND p.status = 'active'
        AND ${STORE_ONLY_SQL}
      ORDER BY p.created_at DESC
    `).all(...ids, storeName)

    res.json({
      purchases: purchases.map(p => {
        const label = labels.get(Number(p.user_id)) || { name: `#${p.user_id}`, isSelf: false }
        return {
          ...p,
          // v1.13.183：补 radius_display —— 此前本接口缺该字段，门店弹窗「已购报表」
          // 只能直接渲染 purchases.radius 原始值，把 '[2000]' 原样显示给用户。
          // 与 /history 共用 formatRadiusDisplay()，两处口径必须一致。
          radius_display: formatRadiusDisplay(p.radius),
          // v1.13.430：来源标记（true＝Excel 报表导入 / false＝真调联通购买）。
          // SQL 表达式回 0/1，这里统一成布尔，前端 ⛔ 不要自己再按 result_data 猜。
          is_import: !!p.is_import,
          owner_user_id: Number(p.user_id),
          owner_name: label.name,
          is_self: !!label.isSelf
        }
      })
    })
  } catch (error) {
    console.error('获取门店购买履历失败:', error)
    res.status(500).json({ message: '获取失败' })
  }
})

/**
 * 批量导出为 ZIP 压缩包（无地图截图，单文件下载，避免浏览器多下载拦截）
 * GET /api/purchase/export-batch?ids=1,2,3&type=excel|pdf|both
 * 复用 export_excel.py 逐条生成 xlsx；type 含 pdf 时再 libreoffice 转 PDF；最后 python zipfile 打包成 zip 一次返回
 */
router.get('/export-batch', authenticate, async (req, res) => {
  const rawIds = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean)
  const ids = rawIds.filter(id => /^\d+$/.test(id))
  const type = ['excel', 'pdf', 'both'].includes(req.query.type) ? req.query.type : 'excel'

  if (ids.length === 0) {
    return res.status(400).json({ message: '未提供有效的记录 ID' })
  }
  if (ids.length > 200) {
    return res.status(400).json({ message: '单次批量导出上限 200 条' })
  }

  const templatePath = join(__dirname, '../../uploads/templates/report_template.xlsx')
  const dbPath = join(__dirname, '../../database/webgis.db')
  const scriptPath = join(__dirname, '../../export_excel.py')
  if (!fs.existsSync(templatePath)) {
    return res.status(400).json({ message: '报表模板不存在，请联系管理员上传模板' })
  }

  const db = getDb()
  // ★ v1.13.156 集团可见域：可导出本集团子公司的购买记录。
  // 🔴 关键：export_excel.py 是**直连磁盘 SQLite** 并按 `WHERE id=? AND user_id=?` 取行，
  //   因此必须把**行所属账号**的 user_id 传给脚本，不能传 req.user.id
  //   （否则集团 owner 导出子公司的记录时脚本查不到行 → 静默失败）。
  //   授权判断在 Node 侧先用「可见域」完成，脚本只负责渲染。
  //   v1.13.505：与 /history 同源（id=1 的 admin 在「导出报表」批量导出时也能导出全量账号记录）。
  const vis = historyScope(db, req.user.id)
  const visLabels = sourceLabels(db, req.user.id, vis.ids)
  const visRowStmt = db.prepare(
    // 🔴 v1.13.439：排除 report / district 行 —— 这两类没有门店半径，
    //   下游 export_excel.py 按「radius + 门店名」渲染会拿到空值。
    `SELECT p.id, p.user_id, p.store_name, p.radius, p.city_month FROM purchases p
      WHERE p.id = ? AND p.user_id IN (${placeholders(vis.ids.length)}) AND ${STORE_ONLY_SQL}`
  )
  const tmpDir = join(__dirname, '../../uploads/screenshots', `batch_${Date.now()}_${Math.random().toString(36).slice(2)}`)
  fs.mkdirSync(tmpDir, { recursive: true })
  const loProfile = `/tmp/lo_${process.pid}_${Date.now()}`
  const outFiles = []
  let skipped = 0

  // M5：Excel 生成由「逐条串行」改为有界并发。生产为 2 vCPU / 1.6G 小机，
  // 每条约一个 python+openpyxl 进程（~100MB），默认并发 2；PDF 走 libreoffice
  // （重内存、共享 profile 不能并发），保持串行。可用 env 调整（夹在 1..4 / 1..2）。
  const excelConcurrency = Math.max(1, Math.min(4, Number(process.env.R4B_EXPORT_CONCURRENCY) || 2))
  const pdfConcurrency = Math.max(1, Math.min(2, Number(process.env.R4B_EXPORT_PDF_CONCURRENCY) || 1))

  try {
    // 阶段 1：并发生成 Excel（保持 ids 原始顺序）
    const jobs = await mapWithConcurrency(ids, excelConcurrency, async (id) => {
      const row = visRowStmt.get(Number(id), ...vis.ids)
      if (!row) return null
      const safeName = String(row.store_name || '门店').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
      let radiiStr = '未知'
      try {
        // ⚠️ 列名是 `radius`（单数）。历史实现写的是 row.radii ⇒ 恒为 undefined ⇒
        //    JSON.parse(undefined) 抛异常 ⇒ 文件名永远落回「未知米」。此处顺带修正。
        const arr = JSON.parse(row.radius)
        radiiStr = (Array.isArray(arr) ? arr : [arr]).map(Number).filter(Number.isFinite).join('_')
      } catch (e) {
        const n = Number(row.radius)
        if (Number.isFinite(n)) radiiStr = String(n)
      }
      const cityMonth = row.city_month || ''
      // 集团视角：非本账号的记录在文件名前加来源前缀，避免多子公司同名门店互相覆盖且一眼可辨
      const label = visLabels.get(Number(row.user_id))
      const ownerPrefix = (label && !label.isSelf) ? `${String(label.name).replace(/[\\/:*?"<>|]/g, '_')}_` : ''
      const base = `${ownerPrefix}${safeName}_${radiiStr}米_${cityMonth}`.slice(0, 140)
      const xlsxPath = join(tmpDir, `${base}.xlsx`)

      // v1.13.432：竞品口径在 Node 侧解析（含集团继承 / mode='all'），经临时文件交给脚本
      const scope = writeCompScopeFile(resolveCompBrandsByStore(db, row.user_id, row.store_name))
      try {
        await runExec(
          `${compScopeEnvPrefix(scope.file)}python3 "${scriptPath}" "${templatePath}" "${xlsxPath}" "${dbPath}" ${id} ${row.user_id}`,
          40000
        )
      } catch (e) {
        console.error(`[批量导出] id=${id} Excel 生成失败:`, e.message)
        return null
      } finally {
        scope.cleanup()
      }
      if (!fs.existsSync(xlsxPath)) return null
      return { base, xlsxPath }
    })

    // 阶段 2：按原始顺序汇总；PDF 转换走有界并发（默认串行，独立 profile 支持将来调高）
    const pdfTargets = jobs.map((j, i) => ({ j, i })).filter(o => o.j)
    const pdfResults = (type === 'pdf' || type === 'both')
      ? await mapWithConcurrency(pdfTargets, pdfConcurrency, async ({ j, i }) => {
          const pdfPath = join(tmpDir, `${j.base}.pdf`)
          const profile = pdfConcurrency > 1 ? `${loProfile}_${i}` : loProfile
          try {
            await runExec(`libreoffice --headless --convert-to pdf --outdir "${tmpDir}" -env:UserInstallation=file://${profile} "${j.xlsxPath}"`, 60000)
          } catch (e) {
            console.error(`[批量导出] ${j.base} PDF 转换失败:`, e.message)
            return null
          }
          return fs.existsSync(pdfPath) ? pdfPath : null
        })
      : []

    const pdfByIndex = new Map()
    pdfTargets.forEach((o, k) => pdfByIndex.set(o.i, pdfResults[k] || null))

    jobs.forEach((j, i) => {
      if (!j) { skipped++; return }
      outFiles.push(j.xlsxPath)
      const pdfPath = pdfByIndex.get(i)
      if (pdfPath) outFiles.push(pdfPath)
    })

    if (outFiles.length === 0) {
      return res.status(500).json({ message: '导出失败：未生成任何文件' })
    }

    const zipName = `导出报表_${ids.length}条_${new Date().toISOString().slice(0, 10)}.zip`
    const zipPath = join(tmpDir, zipName)
    const pyCmd = `python3 -c "import zipfile,os,sys; z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED); [z.write(f, os.path.basename(f)) for f in sys.argv[2:]]; z.close(); print('ZIP_OK')" "${zipPath}" ${outFiles.map(f => `"${f}"`).join(' ')}`
    await runExec(pyCmd, 120000)

    if (!fs.existsSync(zipPath)) {
      return res.status(500).json({ message: '打包失败：压缩文件未生成' })
    }

    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`)
    const stream = fs.createReadStream(zipPath)
    stream.pipe(res)
    stream.on('end', () => fs.rm(tmpDir, { recursive: true, force: true }, () => {}))
    stream.on('error', () => fs.rm(tmpDir, { recursive: true, force: true }, () => {}))
  } catch (e) {
    fs.rm(tmpDir, { recursive: true, force: true }, () => {})
    console.error('[批量导出] 异常:', e)
    if (!res.headersSent) res.status(500).json({ message: '批量导出失败: ' + e.message })
  }
})

/**
 * 获取单个购买记录详情（包含查询结果）
 */
router.get('/:id', authenticate, (req, res) => {
  try {
    const { id } = req.params
    const db = getDb()
    // ★ v1.13.156 集团可见域：集团 owner 可打开子公司的购买记录详情。
    //   🔴 越权防线就在这里 —— 把 id 的筛选范围锁进「可见域」，
    //      绝不能只按 id 取行（否则 = 任意购买记录读取漏洞，与 145 提权同类）。
    //   v1.13.505：id=1 的 admin（库内 role='admin'）可见全量账户的购买记录（只读）。
    const vis = historyScope(db, req.user.id)

    const purchase = db.prepare(`
      SELECT
        p.*,
        COALESCE(m.city, sc.city) as city,
        COALESCE(m.district, sc.district) as district
      FROM purchases p
      LEFT JOIN markers m ON m.id = (
        SELECT m2.id FROM markers m2
         WHERE m2.user_id = p.user_id AND m2.name = p.store_name
         ORDER BY (m2.merged_into IS NULL) DESC, m2.updated_at DESC, m2.id DESC
         LIMIT 1
      )
      LEFT JOIN store_candidates sc ON sc.id = (
        SELECT c2.id FROM store_candidates c2
         WHERE c2.user_id = p.user_id AND c2.name = p.store_name
         ORDER BY c2.updated_at DESC LIMIT 1
      )
      WHERE p.id = ? AND p.user_id IN (${placeholders(vis.ids.length)}) AND p.status = 'active'
    `).get(id, ...vis.ids)

    if (!purchase) {
      return res.status(404).json({ message: '记录不存在' })
    }

    // 解析 result_data（M6：命中解析缓存则跳过 JSON.parse 与 1016 过滤）
    // 🔴 超过 PARSE_CACHE_MAX_BYTES 的结果不进缓存：JSON.parse 92ms/9.5MB，
    //   而常驻 + 兜底拷贝的成本远高于它（见文件头 2026-12-11 事故注记）。
    let resultData = null
    if (purchase.result_data) {
      const cacheable = purchase.result_data.length <= PARSE_CACHE_MAX_BYTES
      const cacheKey = `${purchase.id}:${purchase.result_data.length}`
      const cachedParsed = cacheable ? parsedResultCache.get(cacheKey) : undefined
      if (cachedParsed !== undefined) {
        resultData = cachedParsed
      } else {
        try {
          resultData = JSON.parse(purchase.result_data)
          // 过滤掉 1016 服务的条目
          if (Array.isArray(resultData)) {
            resultData = resultData.filter(item => item.service_code !== '1016' && item.service_code !== 1016)
          } else if (resultData && typeof resultData === 'object') {
            delete resultData['1016']
          }
        } catch (e) {
          resultData = purchase.result_data
        }
        if (cacheable) parsedResultCache.set(cacheKey, resultData)
      }
    }

    // 解析半径
    let radii = []
    try {
      radii = JSON.parse(purchase.radius)
    } catch (e) {
      radii = [purchase.radius]
    }

    const label = sourceLabels(db, req.user.id, [Number(purchase.user_id)]).get(Number(purchase.user_id))
      || { name: `#${purchase.user_id}`, isSelf: false }

    res.json({
      id: purchase.id,
      store_name: purchase.store_name,
      store_type: purchase.store_type,
      store_type_label: storeTypeLabel(purchase.store_type),
      is_report: isReportPurchase(purchase.store_type),
      is_district: isDistrictPurchase(purchase.store_type),
      services: storedServiceCodes(purchase.result_data),
      source_note: isReportPurchase(purchase.store_type)
        ? REPORT_SOURCE_NOTE
        : (isDistrictPurchase(purchase.store_type) ? DISTRICT_SOURCE_NOTE : ''),
      center_lng: purchase.center_lng,
      center_lat: purchase.center_lat,
      radii: radii,
      city_month: purchase.city_month,
      quota_used: purchase.quota_used,
      created_at: purchase.created_at,
      city: purchase.city,
      district: purchase.district,
      result_data: resultData,
      // 来源（集团视角「这是谁买的」）
      owner_user_id: Number(purchase.user_id),
      owner_name: label.name,
      is_self: !!label.isSelf
    })
  } catch (error) {
    console.error('获取详情失败:', error)
    res.status(500).json({ message: '获取详情失败' })
  }
})

/**
 * 生成分享Token（需登录）
 */
router.get('/:id/share-token', authenticate, (req, res) => {
  try {
    if (!SHARE_SECRET) {
      return res.status(503).json({ message: '分享功能未启用（后端未配置 PURCHASE_SHARE_SECRET）' })
    }
    const { id } = req.params
    const db = getDb()
    const purchase = db.prepare(`SELECT id FROM purchases WHERE id = ? AND user_id = ?`).get(id, req.user.id)
    if (!purchase) return res.status(404).json({ message: '记录不存在' })
    
    const token = buildShareToken(id)
    const shareUrl = `${req.protocol}://${req.get('host')}/shared/purchase?id=${id}&token=${encodeURIComponent(token)}`
    res.json({ shareUrl, token })
  } catch (error) {
    console.error('生成分享token失败:', error)
    res.status(500).json({ message: '生成分享链接失败' })
  }
})

/**
 * 公开分享接口（使用Token验证，免登录）
 */
router.get('/shared/:id', (req, res) => {
  try {
    const { id } = req.params
    const { token } = req.query
    if (!verifyShareToken(id, token)) return res.status(403).json({ message: '访问令牌无效或已过期' })
    
    const db = getDb()
    const purchase = db.prepare(`
      SELECT id, store_name, store_type, center_lng, center_lat, radius, city_month, quota_used, created_at, result_data, status
      FROM purchases WHERE id = ? AND status = 'active'
    `).get(id)
    
    if (!purchase) return res.status(404).json({ message: '记录不存在或已失效' })
    
    // 解析半径
    let radii = []
    try { radii = JSON.parse(purchase.radius) } catch (e) { radii = [purchase.radius] }
    
    // 解析result_data(脱敏处理 - 只保留聚合数据)
    let resultData = null
    if (purchase.result_data) {
      try { resultData = JSON.parse(purchase.result_data) } catch (e) { resultData = null }
    }
    
    res.json({
      purchase: {
        id: purchase.id,
        store_name: purchase.store_name,
        store_type: purchase.store_type,
        radii,
        city_month: purchase.city_month,
        created_at: purchase.created_at,
        result_data: resultData
      }
    })
  } catch (error) {
    console.error('获取分享数据失败:', error)
    res.status(500).json({ message: '获取数据失败' })
  }
})

/**
 * 删除购买记录（释放配额）
 */
router.delete('/:id', authenticate, (req, res) => {
  try {
    const { id } = req.params
    const db = getDb()
    
    // 检查记录是否存在且属于当前用户
    const purchase = db.prepare(`
      SELECT * FROM purchases WHERE id = ? AND user_id = ?
    `).get(id, req.user.id)
    
    if (!purchase) {
      return res.status(404).json({ message: '记录不存在' })
    }
    
    // 软删除（改为inactive状态）
    db.prepare(`
      UPDATE purchases SET status = 'inactive' WHERE id = ?
    `).run(id)
    
    res.json({ message: '已删除' })
  } catch (error) {
    console.error('删除记录失败:', error)
    res.status(500).json({ message: '删除失败' })
  }
})

/**
 * 获取购买记录周边的竞品门店（用于导出地图截图）
 * GET /api/purchase/:id/competitors-for-map
 */
router.get('/:id/competitors-for-map', authenticate, (req, res) => {
  try {
    const { id } = req.params
    const db = getDb()
    // ★ v1.13.156 可见域：集团 owner 导出子公司记录时，周边竞品取**该行所属账号**的竞品，
    //   与子公司本人看到的底图一致（而不是拿集团自己的竞品去套）。
    //   v1.13.505：id=1 的 admin 导出任意账号记录时，竞品取该行所属账号自己的口径。
    const vis = historyScope(db, req.user.id)
    const purchase = db.prepare(
      `SELECT user_id, store_name, center_lng, center_lat FROM purchases
        WHERE id = ? AND user_id IN (${placeholders(vis.ids.length)})`
    ).get(id, ...vis.ids)
    if (!purchase) return res.status(404).json({ message: '记录不存在' })

    // v1.13.345：竞品按「本记录所属门店的自有品牌」收窄，未配置/查不到品牌 ⇒ 全量（老行为）。
    //   🔴 必须用 purchase.user_id（行所属账号）解配置，不能用 req.user.id：
    //      集团 owner 导出子公司记录时，映射是子公司自己的，用集团账号会错配成集团口径。
    const myBrand = db.prepare(
      `SELECT brand FROM markers WHERE user_id = ? AND name = ? AND merged_into IS NULL LIMIT 1`
    ).get(Number(purchase.user_id), purchase.store_name || '')?.brand
    const { sql: compBrandSql, params: compBrandParams } = competitorWhere(
      resolveCompBrands(db, purchase.user_id, myBrand)
    )

    const competitors = db.prepare(`SELECT id, name, brand, latitude, longitude, address FROM competitors WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND user_id = ?${compBrandSql} AND (status IS NULL OR status NOT IN ('店铺已关','尚未营业'))`).all(Number(purchase.user_id), ...compBrandParams)

    res.json({
      center: { lat: purchase.center_lat, lng: purchase.center_lng },
      radius: 3000,
      competitors: competitors.map(c => ({
        id: c.id, name: c.name, brand: c.brand || '',
        latitude: c.latitude, longitude: c.longitude, address: c.address || ''
      }))
    })
  } catch (error) {
    console.error('获取竞品地图数据失败:', error)
    res.status(500).json({ message: '获取竞品地图数据失败' })
  }
})

/**
 * 获取购买记录周边的购物中心（用于导出地图截图）
 * GET /api/purchase/:id/shopping-centers-for-map
 */
router.get('/:id/shopping-centers-for-map', authenticate, (req, res) => {
  try {
    const { id } = req.params
    const db = getDb()
    const vis = historyScope(db, req.user.id)
    const purchase = db.prepare(
      `SELECT center_lng, center_lat FROM purchases
        WHERE id = ? AND user_id IN (${placeholders(vis.ids.length)})`
    ).get(id, ...vis.ids)
    if (!purchase) return res.status(404).json({ message: '记录不存在' })

    const centers = db.prepare(`SELECT id, name, latitude, longitude, address FROM shopping_centers WHERE latitude IS NOT NULL AND longitude IS NOT NULL`).all()

    res.json({
      center: { lat: purchase.center_lat, lng: purchase.center_lng },
      centers: centers.map(c => ({
        id: c.id, name: c.name,
        latitude: c.latitude, longitude: c.longitude, address: c.address || ''
      }))
    })
  } catch (error) {
    console.error('获取购物中心地图数据失败:', error)
    res.status(500).json({ message: '获取购物中心地图数据失败' })
  }
})

// 导出Excel报表（不带截图，回退方案）
router.get('/:id/export-excel', authenticate, (req, res) => {
  const dbPath = join(__dirname, '../../database/webgis.db')
  const templatePath = join(__dirname, '../../uploads/templates/report_template.xlsx')
  const outputPath = join(__dirname, '../../uploads/screenshots', `export_${req.params.id}_${Date.now()}.xlsx`)

  if (!fs.existsSync(templatePath)) {
    return res.status(400).json({ message: '报表模板不存在，请联系管理员上传模板' })
  }

  // ★ v1.13.156 可见域：授权在 Node 侧判定，并把**行所属账号**的 user_id 交给脚本
  //   （脚本按 `WHERE id=? AND user_id=?` 直连磁盘库取行，传错账号会静默查不到）
  // ★ v1.13.432：同时取回本行 store_name，用于解析竞品口径（⛔ 不要用请求参数里的门店名）
  const own = visiblePurchaseRow(getDb(), req.user.id, req.params.id)
  if (!own) return res.status(404).json({ message: '记录不存在' })
  const owner = own.userId

  const scriptPath = join(__dirname, '../../export_excel.py')
  const scope = writeCompScopeFile(resolveCompBrandsByStore(getDb(), own.userId, own.storeName))
  const cmd = `${compScopeEnvPrefix(scope.file)}python3 "${scriptPath}" "${templatePath}" "${outputPath}" "${dbPath}" ${req.params.id} ${owner}`

  exec(cmd, { timeout: 30000 }, (error, stdout, stderr) => {
    scope.cleanup()
    if (error) {
      console.error('导出Excel执行错误:', error.message)
      return res.status(500).json({ message: '导出失败: ' + error.message })
    }

    try {
      const lines = stdout.trim().split('\n')
      const jsonLine = lines.filter(l => l.trim().startsWith('{')).pop() || '{}'
      const result = JSON.parse(jsonLine)
      if (result.error) {
        return res.status(500).json({ message: result.error })
      }

      if (!fs.existsSync(outputPath)) {
        return res.status(500).json({ message: '导出失败: 输出文件未生成' })
      }

      const fileName = result.filename || `${req.params.id}.xlsx`
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)

      const fileStream = fs.createReadStream(outputPath)
      fileStream.pipe(res)
      fileStream.on('end', () => {
        fs.unlink(outputPath, () => {})
      })
    } catch (e) {
      console.error('解析Python输出失败:', stdout)
      res.status(500).json({ message: '导出失败: ' + e.message })
    }
  })
})

// 导出Excel报表（带竞品地图截图 + 购物中心地图截图）
router.post('/:id/export-map-excel', authenticate, async (req, res) => {
  const { competitorScreenshot, shoppingCenterScreenshot, mapScreenshot } = req.body
  const dbPath = join(__dirname, '../../database/webgis.db')
  const templatePath = join(__dirname, '../../uploads/templates/report_template.xlsx')
  const outputPath = join(__dirname, '../../uploads/screenshots', `export_${req.params.id}_${Date.now()}.xlsx`)

  if (!fs.existsSync(templatePath)) {
    return res.status(400).json({ message: '报表模板不存在，请联系管理员上传模板' })
  }

  const screenshotDir = join(__dirname, '../../uploads/screenshots')
  if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true })

  // ★ v1.13.156 可见域：授权在 Node 侧判定（见 visiblePurchaseRow 注释）
  // ★ v1.13.432：一并取 store_name —— 竞品口径按**本行门店**的自有品牌解析
  const ownRow = visiblePurchaseRow(getDb(), req.user.id, req.params.id)
  if (!ownRow) return res.status(404).json({ message: '记录不存在' })
  const ownerId = ownRow.userId

  const saveScreenshot = (base64Str, prefix) => {
    if (!base64Str) return null
    try {
      const base64Data = base64Str.replace(/^data:image\/\w+;base64,/, '')
      const buf = Buffer.from(base64Data, 'base64')
      if (buf.length < 100) return null
      const fpath = join(screenshotDir, `${prefix}_${req.params.id}_${Date.now()}.png`)
      fs.writeFileSync(fpath, buf)
      console.log(`[导出截图] 已保存 ${prefix}: ${fpath} (${buf.length}字节)`)
      return fpath
    } catch (e) {
      console.error(`[导出截图] 保存${prefix}失败:`, e)
      return null
    }
  }

  const compPath = saveScreenshot(competitorScreenshot, 'competitor')
  const shopPath = saveScreenshot(shoppingCenterScreenshot, 'shopping')
  const mapPath = saveScreenshot(mapScreenshot, 'map')

  const scriptPath = join(__dirname, '../../export_excel.py')
  // v1.13.432：竞品口径走环境变量（第 6~8 位是可选截图路径，⛔ 不能插在中间）
  const scope = writeCompScopeFile(resolveCompBrandsByStore(getDb(), ownRow.userId, ownRow.storeName))
  let cmd = `${compScopeEnvPrefix(scope.file)}python3 "${scriptPath}" "${templatePath}" "${outputPath}" "${dbPath}" ${req.params.id} ${ownerId}`
  if (compPath) cmd += ` "${compPath}"`
  if (shopPath) cmd += ` "${shopPath}"`
  if (mapPath) cmd += ` "${mapPath}"`

  exec(cmd, { timeout: 30000 }, (error, stdout, stderr) => {
    scope.cleanup()
    const cleanUp = (fp) => { if (fp) try { fs.unlinkSync(fp) } catch (e) {} }
    cleanUp(compPath)
    cleanUp(shopPath)
    cleanUp(mapPath)

    if (error) {
      console.error('导出Excel执行错误:', error.message)
      return res.status(500).json({ message: '导出失败: ' + error.message })
    }

    try {
      const lines = stdout.trim().split('\n')
      const jsonLine = lines.filter(l => l.trim().startsWith('{')).pop() || '{}'
      const result = JSON.parse(jsonLine)
      if (result.error) {
        return res.status(500).json({ message: result.error })
      }

      if (!fs.existsSync(outputPath)) {
        return res.status(500).json({ message: '导出失败: 输出文件未生成' })
      }

      const fileName = result.filename || `${req.params.id}.xlsx`
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)

      const fileStream = fs.createReadStream(outputPath)
      fileStream.pipe(res)
      fileStream.on('end', () => {
        fs.unlink(outputPath, () => {})
      })
    } catch (e) {
      console.error('解析Python输出失败:', stdout)
      res.status(500).json({ message: '导出失败: ' + e.message })
    }
  })
})

// 导出PDF报表：生成Excel后转换为PDF
router.post('/:id/export-pdf-report', authenticate, async (req, res) => {
  const { competitorScreenshot, shoppingCenterScreenshot, mapScreenshot } = req.body
  const dbPath = join(__dirname, '../../database/webgis.db')
  const templatePath = join(__dirname, '../../uploads/templates/report_template.xlsx')
  const ts = Date.now()
  const excelPath = join(__dirname, '../../uploads/screenshots', `pdf_export_${req.params.id}_${ts}.xlsx`)
  const pdfPath = join(__dirname, '../../uploads/screenshots', `pdf_export_${req.params.id}_${ts}.pdf`)

  if (!fs.existsSync(templatePath)) {
    return res.status(400).json({ message: '报表模板不存在' })
  }

  const screenshotDir = join(__dirname, '../../uploads/screenshots')
  if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true })

  // ★ v1.13.156 可见域：授权在 Node 侧判定（见 visiblePurchaseRow 注释）
  // ★ v1.13.432：一并取 store_name —— 竞品口径按**本行门店**的自有品牌解析
  const ownRow = visiblePurchaseRow(getDb(), req.user.id, req.params.id)
  if (!ownRow) return res.status(404).json({ message: '记录不存在' })
  const ownerId = ownRow.userId

  const saveScreenshot = (base64Str, prefix) => {
    if (!base64Str) return null
    try {
      const base64Data = base64Str.replace(/^data:image\/\w+;base64,/, '')
      const buf = Buffer.from(base64Data, 'base64')
      if (buf.length < 100) return null
      const fpath = join(screenshotDir, `${prefix}_${req.params.id}_${ts}.png`)
      fs.writeFileSync(fpath, buf)
      return fpath
    } catch (e) {
      return null
    }
  }

  const compPath = saveScreenshot(competitorScreenshot, 'competitor')
  const shopPath = saveScreenshot(shoppingCenterScreenshot, 'shopping')
  const mapPath = saveScreenshot(mapScreenshot, 'map')

  const scriptPath = join(__dirname, '../../export_excel.py')
  // v1.13.432：PDF 走「先生成 Excel 再转」，竞品口径必须在生成 Excel 这一步就带上
  const scope = writeCompScopeFile(resolveCompBrandsByStore(getDb(), ownRow.userId, ownRow.storeName))
  let cmd = `${compScopeEnvPrefix(scope.file)}python3 "${scriptPath}" "${templatePath}" "${excelPath}" "${dbPath}" ${req.params.id} ${ownerId}`
  if (compPath) cmd += ` "${compPath}"`
  if (shopPath) cmd += ` "${shopPath}"`
  if (mapPath) cmd += ` "${mapPath}"`

  const cleanUp = (fp) => { if (fp) try { fs.unlinkSync(fp) } catch (e) {} }

  exec(cmd, { timeout: 30000 }, (error, stdout, stderr) => {
    scope.cleanup()
    cleanUp(compPath)
    cleanUp(shopPath)
    cleanUp(mapPath)

    if (error) {
      cleanUp(excelPath)
      return res.status(500).json({ message: 'Excel生成失败: ' + error.message })
    }

    // 用LibreOffice将Excel转为PDF
    const pdfCmd = `libreoffice --headless --convert-to pdf --outdir "${screenshotDir}" "${excelPath}"`
    exec(pdfCmd, { timeout: 30000 }, (pdfErr, pdfStdout, pdfStderr) => {
      cleanUp(excelPath)

      if (pdfErr) {
        console.error('PDF转换失败:', pdfErr.message)
        return res.status(500).json({ message: 'PDF转换失败: ' + pdfErr.message })
      }

      if (!fs.existsSync(pdfPath)) {
        return res.status(500).json({ message: 'PDF文件未生成' })
      }

      const storeName = req.body.filename || '报表'
      const fileName = `${storeName}.pdf`
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)

      const fileStream = fs.createReadStream(pdfPath)
      fileStream.pipe(res)
      fileStream.on('end', () => {
        cleanUp(pdfPath)
      })
    })
  })
})

// ================= 批量购买结果合并导出 Excel（内容 = 查询结果详情页） =================
// ===== 批量购买结果 → 单 sheet 汇总宽表（纵向=门店×半径，横向=模板「商圈数据」343 指标） =====
// 入参 { stores:[{name,lng,lat}], radii:[米], cityMonth } → xlsx：
//   A1=「门店 / 半径」标签列头；B1.. = 343 指标含义（模板顺序）；数据行 A 列=「门店名半径Xm/km」
// 数值口径 = 按「成品服务码」分区精确取值（unicomSummaryValues），修正 export_excel.py 同字段名覆盖 BUG：
//   1009 消费力/1010 教育/1011 行业/1012 人生/1013 综合消费各区取各自真实数据（旧报表四区被 1013 污染）
// 数据源 = 购买履历 purchases.result_data（不重新调联通 API，不消耗配额）
const parseStoredRadii = (raw) => {
  try {
    const p = JSON.parse(raw)
    return Array.isArray(p) ? p.map(Number) : [Number(p)]
  } catch (e) {
    return [Number(raw)].filter(n => Number.isFinite(n))
  }
}

// 行标签：与用户参照样式一致（500m / 1.5km / 3km 式）
const radiusLabel = (name, R) => {
  const r = Number(R)
  const unit = r >= 1000 ? `${r % 1000 === 0 ? String(r / 1000) : String(Number((r / 1000).toFixed(2)))}km` : `${r}m`
  return `${name}半径${unit}`
}

router.post('/export-merged', authenticate, (req, res) => {
  try {
    const { stores, radii, cityMonth } = req.body || {}
    if (!Array.isArray(stores) || stores.length === 0) return res.status(400).json({ message: '缺少门店列表' })
    if (!Array.isArray(radii) || radii.length === 0) return res.status(400).json({ message: '缺少半径档位' })
    if (!cityMonth) return res.status(400).json({ message: '缺少数据年月' })

    const db = getDb()
    // ★ v1.13.156 集团可见域：集团 owner 可对公司全部可见账号的已购数据做汇总导出
    //   （= 「子公司不必再导出报表手工提交」，原话诉求 ②）
    const vis = visibleScope(db, req.user.id)
    const visLabels = sourceLabels(db, req.user.id, vis.ids)
    const colCount = UNICOM_SUMMARY_COLS.length
    const rows = [['门店 / 半径', ...UNICOM_SUMMARY_COLS.map(c => c.m)]]
    let combos = 0, matched = 0, empty = 0

    for (const store of stores) {
      const name = String(store?.name || '').trim()
      if (!name) continue
      const purchases = db.prepare(`
        SELECT id, user_id, store_name, center_lng, center_lat, radius, city_month, created_at, result_data
        FROM purchases p
        WHERE user_id IN (${placeholders(vis.ids.length)}) AND store_name = ? AND status = 'active'
          AND ${STORE_ONLY_SQL}
        ORDER BY created_at DESC
      `).all(...vis.ids, name)

      for (const r of radii) {
        const R = Number(r)
        if (!Number.isFinite(R) || R <= 0) continue
        combos++
        // 半径 + 月份匹配（radius 存 JSON 数组，如 '[500]'；旧版可能逗号串/多半径）
        const match = purchases.find(p =>
          p.city_month === cityMonth && parseStoredRadii(p.radius).some(x => Math.abs(x - R) <= 1)
        )

        if (!match) {
          empty++
          rows.push([`${radiusLabel(name, R)}(无购买记录)`, ...new Array(colCount).fill(null)])
          continue
        }
        const byCode = buildSummaryValues(match.result_data)
        const hasAny = Object.keys(byCode).some(k => Object.keys(byCode[k]).length > 0)
        if (!hasAny) {
          empty++
          rows.push([`${radiusLabel(name, R)}(无数据)`, ...new Array(colCount).fill(null)])
          continue
        }
        matched++
        // 集团视角：非本账号的数据在行标签前标注来源，避免多子公司同名门店混为一行
        const label = visLabels.get(Number(match.user_id))
        const prefix = (label && !label.isSelf) ? `${label.name}·` : ''
        rows.push([`${prefix}${radiusLabel(name, R)}`, ...UNICOM_SUMMARY_COLS.map(c => summaryValue(byCode, c.c, c.f))])
      }
    }

    if (rows.length === 1) return res.status(400).json({ message: '没有可导出的门店组合' })

    // SheetJS 组装（表头灰底粗体居中，指标列定宽 12；A 列行标签 20）
    const ws = XLSX.utils.aoa_to_sheet(rows)
    const headerStyle = {
      font: { name: '微软雅黑', bold: true, sz: 10 },
      fill: { patternType: 'solid', fgColor: { rgb: 'D9E1F2' } },
      alignment: { vertical: 'center', horizontal: 'center', wrapText: true }
    }
    for (let c = 0; c < rows[0].length; c++) {
      const addr = XLSX.utils.encode_cell({ r: 0, c })
      if (ws[addr]) ws[addr].s = headerStyle
    }
    ws['!cols'] = [{ wch: 20 }, ...UNICOM_SUMMARY_COLS.map(() => ({ wch: 12 }))]

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, '门店×指标汇总')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true })

    const fileName = `批量购买_${cityMonth}_${stores.length}店${radii.length}半径_汇总.xlsx`
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    res.end(buffer)
    console.log(`[purchase] export-merged OK combos=${combos} matched=${matched} empty=${empty} cols=${colCount + 1} buffer=${(buffer.length / 1024 / 1024).toFixed(2)}MB`)
  } catch (error) {
    console.error('批量导出失败:', error)
    res.status(500).json({ message: '批量导出失败: ' + error.message })
  }
})

export default router
