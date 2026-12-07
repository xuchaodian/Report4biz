import express from 'express'
import crypto from 'crypto'
import NodeCache from 'node-cache'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'
import { SMARTSTEPS_API_KEY } from '../config.js'
import { fetchWithTimeout, DEFAULT_HTTP_TIMEOUT_MS, SLOW_HTTP_TIMEOUT_MS } from '../utils/httpTimeout.js'
import { getPoolInfo } from '../utils/quotaPool.js'
import { checkQuota } from '../utils/quotaGate.js'
import { checkIfDataIsEmpty } from '../utils/unicomEmpty.js'

const router = express.Router()

// 智慧足迹（联通）上游配置 —— 仅后端可见，绝不随响应暴露
const SMARTSTEPS_CONFIG = {
  baseUrl: 'https://jm-odp.smartsteps.com/febs',
  apiKey: SMARTSTEPS_API_KEY,
  costPerQuery: 60  // 上游成本 60 元/次
}

// 转售价格（按次扣费，可配置）
const RESALE_PRICE = 60
// 最低充值次数
const MIN_RECHARGE = 100

// Token 缓存（10 分钟有效期，提前 1 分钟过期）
const tokenCache = new NodeCache({ stdTTL: 600, checkperiod: 120 })

// ===== 坐标转换（GCJ-02 -> WGS84）=====
const PI = 3.1415926535897932384626
const A = 6378245.0
const EE = 0.00669342162296594323

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0
  ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0
  ret += (160.0 * Math.sin(y / 12.0 * PI) + 320 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0
  return ret
}

function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0
  ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0
  ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0
  return ret
}

function gcj02ToWgs84(lng, lat) {
  const dLat = transformLat(lng - 105.0, lat - 35.0)
  const dLng = transformLng(lng - 105.0, lat - 35.0)
  const radLat = lat / 180.0 * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  const dLat2 = (dLat * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI)
  const dLng2 = (dLng * 180.0) / (A / sqrtMagic * Math.cos(radLat) * PI)
  return {
    lng: Math.round((lng - dLng2) * 1000000) / 1000000,
    lat: Math.round((lat - dLat2) * 1000000) / 1000000
  }
}

function buildCircleWkt(lng, lat, radius) {
  const wgs = gcj02ToWgs84(lng, lat)
  return `point(${wgs.lng} ${wgs.lat})`
}

// ===== 上游 Token =====
async function getAuthorization() {
  const cachedToken = tokenCache.get('smartsteps_token')
  if (cachedToken) return cachedToken

  const url = `${SMARTSTEPS_CONFIG.baseUrl}/server/openApi/getAuthorization?key=${SMARTSTEPS_CONFIG.apiKey}`
  try {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    }, DEFAULT_HTTP_TIMEOUT_MS)
    if (!response.ok) {
      throw new Error(`获取Token失败: ${response.status}`)
    }
    const data = await response.json()
    if (data.code === 200 && data.data) {
      tokenCache.set('smartsteps_token', data.data, 540)
      return data.data
    }
    throw new Error('Token响应异常: ' + JSON.stringify(data))
  } catch (error) {
    console.error('智慧足迹获取Token失败:', error)
    throw error
  }
}

// ===== 缓存（复用 smartsteps_cache 表，与主系统共享）=====
// 🔴 v1.13.463：表加了 `user_id` 归属列（主系统按用户归属计费）。
//    对外 API（第三方客户）**不参与** C 口径 —— 它一直是「缓存命中照扣 1 次」（v1.13.382），
//    所以这里写入一律标 `user_id = 0`（0 = 对外 API / 遗留），读取**不加 owner 条件**（跨 owner 照扣 1）。
//    ⚠️ 必须写 0 而不是不写：`user_id` 若为 NULL，SQLite 唯一约束不把 NULL 当相等，
//    `INSERT OR REPLACE` 每次都会新增一行 ⇒ 每调一次上游表就长一行。
function initCacheTable(db) {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS smartsteps_cache (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL DEFAULT 0,
        center_lng REAL NOT NULL,
        center_lat REAL NOT NULL,
        radius INTEGER NOT NULL,
        city_month TEXT,
        services TEXT NOT NULL,
        result_data TEXT NOT NULL,
        purchase_id INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, center_lng, center_lat, radius, city_month, services)
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cache_lookup ON smartsteps_cache(user_id, center_lng, center_lat, radius, city_month, services)`)
  } catch (err) {
    console.error('初始化缓存表失败:', err)
  }
}

function findCache(db, centerLng, centerLat, radius, cityMonth, services) {
  try {
    const servicesStr = Array.isArray(services) ? services.sort().join(',') : services
    const row = cityMonth
      ? db.prepare(`
          SELECT result_data FROM smartsteps_cache
          WHERE center_lng = ? AND center_lat = ? AND radius = ? AND city_month = ? AND services = ?
        `).get(centerLng, centerLat, radius, cityMonth, servicesStr)
      : db.prepare(`
          SELECT result_data FROM smartsteps_cache
          WHERE center_lng = ? AND center_lat = ? AND radius = ? AND city_month IS NULL AND services = ?
        `).get(centerLng, centerLat, radius, servicesStr)
    return row ? JSON.parse(row.result_data) : null
  } catch (e) {
    return null
  }
}

function saveToCache(db, centerLng, centerLat, radius, cityMonth, services, resultData) {
  try {
    const servicesStr = Array.isArray(services) ? services.sort().join(',') : services
    // v1.13.463：对外 API 产生的缓存行统一 user_id=0（理由见上方注释）
    db.prepare(`
      INSERT OR REPLACE INTO smartsteps_cache
        (user_id, center_lng, center_lat, radius, city_month, services, result_data, purchase_id)
      VALUES (0, ?, ?, ?, ?, ?, ?, NULL)
    `).run(centerLng, centerLat, radius, cityMonth || null, servicesStr, JSON.stringify(resultData))
  } catch (e) {
    console.error('写入缓存失败:', e)
  }
}

// ===== 单次计费落库（缓存命中与真调上游共用同一实现）=====
/**
 * v1.13.382：**缓存 ≠ 免单**。
 *
 * 背景：`smartsteps_cache` 唯一的价值是「省掉平台的上游调用费」（一次 60 元），
 * 它**不能**作为第三方客户的免单凭据。旧实现缓存命中走 `cost = 0` + `deducted: 0`，
 * 于是任何持有 Key 的客户只要踩到别人买过的坐标，就能无限次白拿真实数据 ——
 * 与内部账号 381 批次定下的口径（缓存命中照扣 1 次并写本人履历）不一致。
 *
 * 本函数把「扣客户余额 + 扣物理池 + 写用量流水（+ 选择性写缓存）」收敛为**单事务**，
 * 缓存分支与真调上游分支共用，杜绝两条路各写一遍后漂移成「扣了钱没流水」。
 *
 * ⚠️ 调用前必须已过 `checkQuota`（池不足时不得进入）——否则 remaining_quota 会被扣成负数。
 *
 * @returns {{ ok: true, balance: number } | { ok: false, error: Error }}
 */
function chargeUsageAndRecord(db, client, opts = {}) {
  const {
    services, lng, lat, radius, cityMonth,
    fromCache = false,     // true ⇒ 流水 from_cache=1（数据来自缓存，但仍计费）
    resultData = null,     // 上游原始数据；仅真调成功且非空时才写缓存
    writeCache = false
  } = opts

  db.beginTx()
  try {
    db.prepare(`UPDATE api_keys SET balance = balance - 1 WHERE id = ?`).run(client.id)
    db.prepare(`UPDATE admin_quota SET remaining_quota = remaining_quota - 1 WHERE id = 1`).run()
    db.prepare(`
      INSERT INTO api_usage (api_key_id, services, center_lng, center_lat, radius, city_month, from_cache, cost)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `).run(client.id, services.join(','), lng, lat, radius, cityMonth || null, fromCache ? 1 : 0)
    if (writeCache && resultData) {
      // saveToCache 自身吞异常：缓存非账目，写缓存失败不应回滚已发生的扣费
      saveToCache(db, lng, lat, radius, cityMonth, services, resultData)
    }
    db.commitTx()
  } catch (e) {
    db.rollbackTx()
    return { ok: false, error: e }
  }
  const balance = db.prepare(`SELECT balance FROM api_keys WHERE id = ?`).get(client.id)?.balance
  return { ok: true, balance }
}

// ===== 检测空数据 =====
// v1.13.416：判据抽到 `utils/unicomEmpty.js`，与 `routes/smartsteps.js` 共用一份。
// ⛔ 不要再写第二份：对外 API Key 扣的是 api_keys.balance，判据一旦漂移，
//    会出现「同一份上游数据，后台退款、对外照扣」的账目分裂。

// ===== API Key 工具 =====
function generateApiKey() {
  return 'r4b_' + crypto.randomBytes(24).toString('hex')
}

// v1.13.105 S-M3：API Key 不以明文落库。库中仅存 sha256(key)。
// key 为 48 hex 高熵随机串（r4b_ + 48hex），单向哈希后无法逆向；第三方认证时对输入做同哈希查询。
function hashApiKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex')
}
// 打码展示（列表用，避免 64 位 hash 全串挤占 UI）：保留前 10 / 尾 4
function maskApiKey(hashed) {
  if (!hashed) return ''
  return `${hashed.slice(0, 10)}…${hashed.slice(-4)}`
}

// ===== 单一预算池 =====
// v0.9 P0：getPoolInfo 已迁至 utils/quotaPool.js（供 quotaGate.js 与本站共用，
// 规避 resale → quotaGate → resale 的循环依赖）。此处仅沿用 import，
// 并在文件尾部继续 re-export 以保持既有引用兼容：
//   routes/users.js:5  →  import { getPoolInfo } from './resale.js'

// ===== 中间件：X-Api-Key 认证 =====
const requireApiKey = (req, res, next) => {
  const apiKey = req.headers['x-api-key']
  if (!apiKey) {
    return res.status(401).json({ code: 401, message: '缺少 X-Api-Key 请求头' })
  }
  try {
    const db = getDb()
    // v1.13.105 S-M3：库存为 sha256(key)，用哈希查询匹配（key 不明文落库）
    const client = db.prepare(`SELECT * FROM api_keys WHERE api_key = ? AND status = 'active'`).get(hashApiKey(apiKey))
    if (!client) {
      return res.status(401).json({ code: 401, message: 'API Key 无效或已停用' })
    }
    req.apiClient = client
    next()
  } catch (e) {
    res.status(500).json({ code: 500, message: '认证服务异常' })
  }
}

// ===== 测试模式（mock）模拟数据 =====
// 当智慧足迹上游 Key 用量耗尽时，mock Key 返回模拟数据，供第三方联调链路
function buildMockData(services, lng, lat, radius) {
  const base = Math.floor(Math.random() * 50000) + 10000
  const data = {}
  const codeDesc = {
    '1001': '人口数量及基础属性',
    '1002': '居住人口',
    '1003': '工作人口',
    '1004': '到访人口',
    '1005': '每小时段人口流量',
    '1006': '人口属性分析',
    '1007': '消费水平分布',
    '1008': '年龄段分布',
    '1009': '性别比例',
    '1010': '收入水平分布',
    '1011': '家庭状况分布',
    '1012': '出行方式分布',
    '1013': '居住地分布',
    '1014': '工作地分布',
    '1015': '工作日/周末对比',
    '1016': '日均人流热度',
    '1017': '月均人流热度',
    '1018': '月到访频次',
    '1019': '市外来源分布',
    '1020': '省内来源分布',
    '1021': '市内来源分布',
    '1022': '停留时长分布',
    '1023': '全量人口'
  }
  services.forEach((code, i) => {
    data[code] = {
      code,
      name: codeDesc[code] || `指标${code}`,
      value: Math.round(base * (1 + i * 0.13)),
      unit: '人',
      note: '【测试模式】模拟数据，非真实统计'
    }
  })
  return {
    mock: true,
    center: { lng: Number(lng), lat: Number(lat) },
    radius: Number(radius),
    indicators: services.map(c => ({ code: c, name: codeDesc[c] || c })),
    data
  }
}

// ===== 管理员接口 =====

// 管理员接口统一挂 /resale/* 前缀
const adminRouter = express.Router()

/**
 * 创建转售客户并生成 API Key（需管理员登录）
 * POST /api/v1/resale/keys
 * Body: { companyName, initialBalance, mock }
 */
adminRouter.post('/keys', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: '仅管理员可操作' })
    }
    const { companyName, initialBalance = 0, mock = false } = req.body
    if (!companyName || !companyName.trim()) {
      return res.status(400).json({ message: '缺少公司名称' })
    }
    const balance = Math.floor(Number(initialBalance) || 0)
    if (balance < 0) {
      return res.status(400).json({ message: '充值次数不能为负数' })
    }
    const db = getDb()
    // 单一预算池校验：创建 key 的初始余额不能超过池剩余（测试模式 key 不占池，跳过校验）
    const pool = getPoolInfo(db)
    if (!mock && balance > pool.available) {
      return res.status(400).json({
        message: `超出总配额：剩余可分配 ${pool.available} 次（总配额 ${pool.poolTotal}，用户页已分配 ${pool.allocatedUsers}，API 已分配 ${pool.allocatedApi}）`
      })
    }
    const apiKey = generateApiKey()
    // v1.13.105 S-M3：库存哈希（明文仅本次响应返回一次，前端 alert 提示妥善保存）
    const result = db.prepare(`
      INSERT INTO api_keys (company_name, api_key, balance, mock)
      VALUES (?, ?, ?, ?)
    `).run(companyName.trim(), hashApiKey(apiKey), balance, mock ? 1 : 0)
    res.json({
      success: true,
      key: {
        id: result.lastInsertRowid,
        company_name: companyName.trim(),
        api_key: apiKey,   // 明文仅此处返回一次
        balance,
        status: 'active',
        mock: mock ? 1 : 0
      },
      message: mock
        ? (balance > 0 ? `已创建（测试模式），初始 ${balance} 次` : '已创建（测试模式，余额 0）')
        : (balance > 0 ? `已创建，初始 ${balance} 次` : '已创建（余额 0，需充值）')
    })
  } catch (e) {
    console.error('创建转售客户失败:', e)
    res.status(500).json({ message: '创建失败: ' + e.message })
  }
})

/**
 * 充值（按次计费，最低 100 次起充）
 * POST /api/v1/resale/recharge
 * Body: { keyId, amount }
 */
adminRouter.post('/recharge', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: '仅管理员可操作' })
    }
    const { keyId, amount } = req.body
    const amt = Math.floor(Number(amount) || 0)
    if (!keyId) {
      return res.status(400).json({ message: '缺少 keyId' })
    }
    if (amt < MIN_RECHARGE) {
      return res.status(400).json({ message: `最低充值 ${MIN_RECHARGE} 次起充` })
    }
    const db = getDb()
    const client = db.prepare(`SELECT * FROM api_keys WHERE id = ?`).get(keyId)
    if (!client) {
      return res.status(404).json({ message: '客户不存在' })
    }
    // 单一预算池校验：充值不能超过池剩余（测试模式 key 不占池，跳过校验）
    const pool = getPoolInfo(db)
    if (!client.mock && amt > pool.available) {
      return res.status(400).json({
        message: `超出总配额：剩余可分配 ${pool.available} 次（总配额 ${pool.poolTotal}，用户页已分配 ${pool.allocatedUsers}，API 已分配 ${pool.allocatedApi}）`
      })
    }
    db.prepare(`UPDATE api_keys SET balance = balance + ? WHERE id = ?`).run(amt, keyId)
    const updated = db.prepare(`SELECT * FROM api_keys WHERE id = ?`).get(keyId)
    res.json({
      success: true,
      message: `已充值 ${amt} 次`,
      balance: updated.balance,
      totalCost: amt * RESALE_PRICE
    })
  } catch (e) {
    console.error('充值失败:', e)
    res.status(500).json({ message: '充值失败: ' + e.message })
  }
})

/**
 * 扣减客户 Key 余额（因故减少分配，扣减次数归还配额池）
 * POST /api/v1/resale/deduct
 * Body: { keyId, amount }
 */
adminRouter.post('/deduct', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: '仅管理员可操作' })
    }
    const { keyId, amount } = req.body
    const amt = Math.floor(Number(amount) || 0)
    if (!keyId) {
      return res.status(400).json({ message: '缺少 keyId' })
    }
    if (amt <= 0) {
      return res.status(400).json({ message: '扣减次数必须大于 0' })
    }
    const db = getDb()
    const client = db.prepare(`SELECT * FROM api_keys WHERE id = ?`).get(keyId)
    if (!client) {
      return res.status(404).json({ message: '客户不存在' })
    }
    if (amt > client.balance) {
      return res.status(400).json({ message: `扣减次数 ${amt} 超过当前余额 ${client.balance}` })
    }
    db.prepare(`UPDATE api_keys SET balance = balance - ? WHERE id = ?`).run(amt, keyId)
    const updated = db.prepare(`SELECT * FROM api_keys WHERE id = ?`).get(keyId)
    res.json({
      success: true,
      message: `已扣减 ${amt} 次，归还配额池`,
      balance: updated.balance,
      refunded: amt
    })
  } catch (e) {
    console.error('扣减失败:', e)
    res.status(500).json({ message: '扣减失败: ' + e.message })
  }
})

/**
 * 删除客户 Key（物理删除 + 清理用量记录）
 * POST /api/v1/resale/delete
 * Body: { keyId }
 */
adminRouter.post('/delete', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: '仅管理员可操作' })
    }
    const { keyId } = req.body
    if (!keyId) {
      return res.status(400).json({ message: '缺少 keyId' })
    }
    const db = getDb()
    const client = db.prepare(`SELECT * FROM api_keys WHERE id = ?`).get(keyId)
    if (!client) {
      return res.status(404).json({ message: '客户不存在' })
    }
    // 删除用量记录 + Key（v1.13.144：两删同事务 ⇒ 单次落盘，且不会留下孤儿用量记录）
    db.beginTx()
    try {
      db.prepare(`DELETE FROM api_usage WHERE api_key_id = ?`).run(keyId)
      db.prepare(`DELETE FROM api_keys WHERE id = ?`).run(keyId)
      db.commitTx()
    } catch (e) {
      db.rollbackTx()
      throw e
    }
    res.json({ success: true, message: `已删除 ${client.company_name} 及其用量记录` })
  } catch (e) {
    console.error('删除客户失败:', e)
    res.status(500).json({ message: '删除失败: ' + e.message })
  }
})

/**
 * 启停用客户 Key
 * POST /api/v1/resale/toggle-status
 * Body: { keyId }
 */
adminRouter.post('/toggle-status', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: '仅管理员可操作' })
    }
    const { keyId } = req.body
    if (!keyId) {
      return res.status(400).json({ message: '缺少 keyId' })
    }
    const db = getDb()
    const client = db.prepare(`SELECT * FROM api_keys WHERE id = ?`).get(keyId)
    if (!client) {
      return res.status(404).json({ message: '客户不存在' })
    }
    const newStatus = client.status === 'active' ? 'disabled' : 'active'
    db.prepare(`UPDATE api_keys SET status = ? WHERE id = ?`).run(newStatus, keyId)
    res.json({ success: true, message: newStatus === 'active' ? '已启用' : '已停用', status: newStatus })
  } catch (e) {
    res.status(500).json({ message: '操作失败: ' + e.message })
  }
})

/**
 * 客户列表（含余额）
 * GET /api/v1/resale/keys
 */
adminRouter.get('/keys', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: '仅管理员可操作' })
    }
    const db = getDb()
    const keys = db.prepare(`
      SELECT k.*, (SELECT COUNT(*) FROM api_usage u WHERE u.api_key_id = k.id) AS used
      FROM api_keys k ORDER BY k.created_at DESC
    `).all()
    // v1.13.105 S-M3：列表不下发明文/hash 全串，api_key 字段改为打码展示（完整 Key 仅创建时返回一次）
    res.json({ keys: keys.map(k => ({ ...k, api_key: maskApiKey(k.api_key) })), pool: getPoolInfo(db) })
  } catch (e) {
    res.status(500).json({ message: '查询失败: ' + e.message })
  }
})

/**
 * 用量明细
 * GET /api/v1/resale/usage?keyId=1
 */
adminRouter.get('/usage', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: '仅管理员可操作' })
    }
    const { keyId, limit = 100 } = req.query
    const db = getDb()
    let usage
    if (keyId) {
      usage = db.prepare(`
        SELECT u.*, k.company_name FROM api_usage u
        LEFT JOIN api_keys k ON k.id = u.api_key_id
        WHERE u.api_key_id = ? ORDER BY u.created_at DESC LIMIT ?
      `).all(Number(keyId), Math.min(Number(limit) || 100, 500))
    } else {
      usage = db.prepare(`
        SELECT u.*, k.company_name FROM api_usage u
        LEFT JOIN api_keys k ON k.id = u.api_key_id
        ORDER BY u.created_at DESC LIMIT ?
      `).all(Math.min(Number(limit) || 100, 500))
    }
    res.json({ usage })
  } catch (e) {
    res.status(500).json({ message: '查询失败: ' + e.message })
  }
})

// ===== 核心转售查询接口 =====

/**
 * 人口数据查询（第三方调用，X-Api-Key 认证）
 * POST /api/v1/population
 * Headers: X-Api-Key: <key>
 * Body: {
 *   lng, lat,            // 中心点坐标（GCJ-02）
 *   radius,              // 半径（米），面积须 0.3~80 km²
 *   indicators,          // 业务指标数组，如 ["population","residence","work","hourly_flow","spend"]
 *   cityMonth            // 可选，数据年月 YYYYMM
 * }
 *
 * 计费口径（v1.13.382 起，与内部账号 381 批次一致）：
 *   · 出数据就计 1 次 —— **缓存命中同样扣 1 次**（`fromCache:true, deducted:1`）。
 *     缓存只省平台的上游调用费，⛔ 不是客户的免单凭据。
 *   · 上游失败 / 空数据 ⇒ `deducted:0`、只记流水不扣费。
 *   · 测试模式（mock=1）⇒ 不调上游、不扣费、不占池。
 */
router.post('/', requireApiKey, async (req, res) => {
  const { lng, lat, radius, indicators, cityMonth } = req.body
  const client = req.apiClient

  // 参数校验
  if (!lng || !lat || !radius) {
    return res.status(400).json({ code: 400, message: '缺少必要参数: lng, lat, radius' })
  }
  if (!indicators || !Array.isArray(indicators) || indicators.length === 0) {
    return res.status(400).json({ code: 400, message: '请至少指定一个 indicators' })
  }

  // 业务指标 -> 上游服务号 映射（自有语义，不暴露上游编码）
  const INDICATOR_MAP = {
    population: '1001',      // 人口数量及基础属性
    residence: '1002',       // 居住人口
    work: '1003',            // 工作人口
    visit: '1004',           // 到访人口
    hourly_flow: '1005',     // 每小时段人口流量
    attributes: '1006',      // 人口属性分析
    spend: '1007',           // 消费水平分布
    age: '1008',             // 年龄段分布
    gender: '1009',          // 性别比例
    income: '1010',          // 收入水平分布
    family: '1011',          // 家庭状况分布
    travel: '1012',          // 出行方式分布
    origin: '1013',          // 居住地分布
    workplace: '1014',       // 工作地分布
    weekday: '1015',         // 工作日/周末对比
    heat_daily: '1016',      // 日均人流热度
    heat_monthly: '1017',    // 月均人流热度
    visit_freq: '1018',      // 月到访频次
    origin_outside: '1019',  // 市外来源分布
    origin_province: '1020', // 省内来源分布
    origin_city: '1021',     // 市内来源分布
    stay_duration: '1022',   // 停留时长分布
    full_population: '1023'  // 全量人口
  }

  const services = []
  for (const ind of indicators) {
    const code = INDICATOR_MAP[ind]
    if (!code) {
      return res.status(400).json({ code: 400, message: `未知指标: ${ind}（可用: ${Object.keys(INDICATOR_MAP).join(', ')}）` })
    }
    services.push(code)
  }

  // 余额检查
  if (client.balance < 1) {
    return res.status(402).json({ code: 402, message: '余额不足，请充值' })
  }

  // 面积校验（联通 API 要求 0.3~80 km²）
  const radiusKm = Number(radius) / 1000
  const area = Math.PI * radiusKm * radiusKm
  if (area < 0.3 || area > 80) {
    return res.status(400).json({ code: 400, message: `圆形面积 ${area.toFixed(2)} km² 超出允许范围（0.3~80 km²），请调整半径（建议 0.32~5.0 公里）` })
  }

  const db = getDb()
  initCacheTable(db)

  const cLng = Number(lng)
  const cLat = Number(lat)
  const r = Number(radius)

  // 测试模式（mock）：优先返回已请求过的真实缓存数据，未命中才返回模拟数据（均不调上游、不扣次数）
  if (client.mock) {
    // 宽松匹配：同坐标+半径命中任意缓存记录即可（缓存数据含完整指标集，第三方无需猜指标组合）
    let cachedData = findCache(db, cLng, cLat, r, cityMonth, services)
    if (!cachedData) {
      try {
        const row = cityMonth
          ? db.prepare(`
              SELECT result_data FROM smartsteps_cache
              WHERE center_lng = ? AND center_lat = ? AND radius = ? AND city_month = ?
              ORDER BY id DESC LIMIT 1
            `).get(cLng, cLat, r, cityMonth)
          : db.prepare(`
              SELECT result_data FROM smartsteps_cache
              WHERE center_lng = ? AND center_lat = ? AND radius = ?
              ORDER BY id DESC LIMIT 1
            `).get(cLng, cLat, r)
        if (row) cachedData = JSON.parse(row.result_data)
      } catch (e) {
        // 宽松匹配失败则继续走模拟数据
      }
    }
    if (cachedData) {
      return res.json({
        code: 200,
        success: true,
        mock: true,
        fromCache: true,
        data: cachedData,
        balance: client.balance,
        deducted: 0,
        message: '测试模式：返回历史缓存真实数据（未调用上游，未扣次数）'
      })
    }
    return res.json({
      code: 200,
      success: true,
      mock: true,
      fromCache: false,
      data: buildMockData(services, cLng, cLat, r),
      balance: client.balance,
      deducted: 0,
      message: '测试模式：模拟数据（未命中缓存，未调用上游，未扣次数）'
    })
  }

  try {
    // 0. 上游真实配额门禁（v1.13.105 A1 → v0.9 P0 收敛为统一闸门）：第三方真实调用同样烧同一批
    //    联通配额（admin_quota），校验剩余次数，不足即拒绝——避免 remaining 恒虚高、
    //    超卖内部查询直到上游真实额度耗尽。
    //    ★ 第三方走 X-Api-Key 认证、**无平台用户身份** → 传 isApiKey:true，只校验物理池，
    //      不触发「组织成员授权闸门」（成员闸门对它们无意义），行为与改动前逐字一致。
    //    ★ v1.13.382：闸门**前移到缓存查询之前**。缓存命中同样要扣 1 次（见 chargeUsageAndRecord），
    //      若仍把闸门放在缓存之后，池耗尽时会把 remaining_quota 扣成负数、并让「缓存命中」绕过额度。
    //      mock 分支（上方 return）不占池、不计费，不受本闸门约束。
    const gate = checkQuota(db, null, 1, { isApiKey: true })
    if (!gate.ok) {
      return res.status(429).json({ code: 429, message: '上游数据配额已耗尽，请联系管理员充值后再试' })
    }

    // 1. 查缓存
    const cachedData = findCache(db, cLng, cLat, r, cityMonth, services)
    if (cachedData) {
      // ★ v1.13.382：缓存命中**不再免单** —— 缓存只省平台的上游调用费（60 元/次），
      //   不能当客户的免单凭据，否则任何人踩到别人买过的坐标就能无限白拿真实数据。
      //   与内部账号同一口径：照扣 1 次，并写入客户自己的用量流水（from_cache=1, cost=1）。
      const rec = chargeUsageAndRecord(db, client, {
        services, lng: cLng, lat: cLat, radius: r, cityMonth, fromCache: true
      })
      if (!rec.ok) {
        console.error('转售缓存命中计费失败:', rec.error)
        return res.status(500).json({ code: 500, message: '数据已取到但计费落库失败，请重试' })
      }
      return res.json({
        code: 200,
        success: true,
        fromCache: true,
        data: cachedData,
        balance: rec.balance,
        deducted: 1,
        message: '数据来自平台已有缓存，仍计入 1 次（未调用上游，即时返回）'
      })
    }

    // 2. 调用上游
    const wkt = buildCircleWkt(cLng, cLat, r)
    const requestBody = {
      codes: services.join(','),
      cityMonth: cityMonth || '',
      radius: r,
      polygons: wkt
    }
    const token = await getAuthorization()
    const response = await fetchWithTimeout(`${SMARTSTEPS_CONFIG.baseUrl}/server/openApi/getData`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': token
      },
      body: JSON.stringify(requestBody)
    }, SLOW_HTTP_TIMEOUT_MS)

    let result = null
    let querySuccess = false
    if (!response.ok) {
      const errorText = await response.text()
      console.error('智慧足迹API错误:', response.status, errorText)
      result = { error: `上游调用失败: ${response.status}` }
    } else {
      const apiResponse = await response.json()
      if (apiResponse.code === 200) {
        result = apiResponse.data
        querySuccess = true
      } else {
        result = { error: `上游返回错误码: ${apiResponse.code}` }
        console.error('智慧足迹API返回错误:', apiResponse)
      }
    }

    // 3. 空数据判断：查询失败或空数据不扣次数
    const isEmpty = !querySuccess ? true : checkIfDataIsEmpty(result)

    // 4. 空数据/上游失败：只记流水、不扣费。
    //    单写点（1 次 run ⇒ 1 次落盘），刻意**不开事务** —— 开了反而变成 2 次落盘。
    if (isEmpty) {
      db.prepare(`
        INSERT INTO api_usage (api_key_id, services, center_lng, center_lat, radius, city_month, from_cache, cost)
        VALUES (?, ?, ?, ?, ?, ?, 0, 0)
      `).run(client.id, services.join(','), cLng, cLat, r, cityMonth || null)
      const bal = db.prepare(`SELECT balance FROM api_keys WHERE id = ?`).get(client.id)?.balance
      return res.json({
        code: 200,
        success: false,
        message: '查询成功但无数据（未扣次数）',
        data: result,
        balance: bal,
        deducted: 0
      })
    }

    // 5. 计费 + 记录 + 写缓存：与「缓存命中」共用 chargeUsageAndRecord（单事务，落盘 1 次）
    //    v1.13.105 A1：同一批联通配额双轨扣减——客户 balance 与 admin remaining_quota 同步 -1
    const rec = chargeUsageAndRecord(db, client, {
      services, lng: cLng, lat: cLat, radius: r, cityMonth,
      fromCache: false, resultData: result, writeCache: true
    })
    if (!rec.ok) throw rec.error   // 交给外层 catch ⇒ 500（事务已整体回滚，不会「扣了钱没流水」）

    return res.json({
      code: 200,
      success: true,
      fromCache: false,
      data: result,
      balance: rec.balance,
      deducted: 1
    })
  } catch (e) {
    console.error('转售查询失败:', e)
    res.status(500).json({ code: 500, message: '查询失败: ' + e.message })
  }
})

export default router
export { adminRouter, getPoolInfo }
