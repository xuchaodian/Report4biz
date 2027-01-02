import initSqlJs from 'sql.js'
import bcrypt from 'bcryptjs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import fs from 'fs'
import { AsyncLocalStorage } from 'node:async_hooks'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const dbDir = join(__dirname, '../../database')
// R4B_DB_PATH 支持覆盖库文件路径（S4 测试用临时库，避免加载/污染真实 webgis.db）
const dbPath = process.env.R4B_DB_PATH || join(dbDir, 'webgis.db')

let db = null
let SQL = null
// 事务标志 fallback：无请求上下文（initDatabase / 一次性脚本直接调用事务原语）时使用。
// HTTP 请求内一律走 txAls 的 per-request store（见 createTxScope），杜绝并发请求在
// async handler 的 await 间隙互相覆盖 inTransaction 导致漏写盘/事务边界错乱（A3/S2, v1.13.106）
let inTransaction = false

// 请求级事务上下文（AsyncLocalStorage）：每个请求独立 { inTransaction }，
// beginTx 期间 prepare().run() 抑制逐次全库写盘，
// 由 commitTx/rollbackTx 结束时统一 saveDatabase()（保证磁盘=内存且避免半截状态落盘）
const txAls = new AsyncLocalStorage()

/**
 * 创建一个请求级事务作用域（S2 per-request 化）。
 * 用法（app.js 中间件）：scope.run(next)；请求结束未决事务由 rollbackIfPending() 兜底回滚。
 * 非请求上下文（模块初始化/脚本）不调 run 亦可直接用 beginTx/commitTx，走模块级 fallback 标志。
 */
export function createTxScope() {
  const store = { inTransaction: false }
  return {
    run: (fn) => txAls.run(store, fn),
    rollbackIfPending: () => {
      if (store.inTransaction) {
        try { db && db.exec('ROLLBACK') } catch (e) { /* 连接已释放等情况忽略 */ }
        store.inTransaction = false
      }
    }
  }
}

function getTxFlag() {
  const s = txAls.getStore()
  return s ? s.inTransaction : inTransaction
}
function setTxFlag(on) {
  const s = txAls.getStore()
  if (s) s.inTransaction = on
  else inTransaction = on
}

// 确保数据库目录存在
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true })
}

/**
 * v1.13.463：`smartsteps_cache` 从「全局公共缓存」迁成「按用户归属」。
 *
 * 目标口径（业主 12-07 拍板 C）：同 owner 命中 = 自己付过钱 ⇒ 0 扣费；
 * 跨 owner 命中 = 别人的数据 ⇒ 照扣 1 次。`user_id = 0` 表示「对外 API / 463 之前的遗留行」。
 *
 * 为什么必须重建表：SQLite 改不了 UNIQUE 约束，而唯一键要从
 * `(center_lng, center_lat, radius, city_month, services)` 变成
 * `(user_id, center_lng, center_lat, radius, city_month, services)`。
 *
 * 幂等：PRAGMA 查到 `user_id` 就立刻 return（**避免每次重启都整库重写一次**）。
 * 表还不存在（懒建）时也直接 return —— 之后 initCacheTable 会按新结构建。
 * 失败一律抛出：带病运行会让 findCache 查不存在的列、所有取数 500，宁可让 pm2 起不来。
 */
export function migrateSmartstepsCacheOwner() {
  const tbl = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='smartsteps_cache'`)
  const exists = !!(tbl[0] && tbl[0].values && tbl[0].values.length)
  if (!exists) return          // 新库：还没建，交给 initCacheTable

  const info = db.exec(`PRAGMA table_info(smartsteps_cache)`)
  const cols = (info[0] && info[0].values ? info[0].values : []).map(v => v[1])
  if (cols.includes('user_id')) return   // 已迁移

  const before = db.exec(`SELECT COUNT(*) FROM smartsteps_cache`)
  const rowCount = before[0] && before[0].values ? Number(before[0].values[0][0]) : 0

  db.run('BEGIN')
  try {
    db.run(`
      CREATE TABLE smartsteps_cache_v463 (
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
    // 旧行一律 user_id=0（无法判定当初是谁付的钱 ⇒ 对任何人都不免费，与 v1.13.381 同口径）
    db.run(`
      INSERT INTO smartsteps_cache_v463
        (id, user_id, center_lng, center_lat, radius, city_month, services, result_data, purchase_id, created_at)
      SELECT id, 0, center_lng, center_lat, radius, city_month, services, result_data, NULL,
             COALESCE(created_at, CURRENT_TIMESTAMP)
        FROM smartsteps_cache
    `)
    db.run(`DROP TABLE smartsteps_cache`)
    db.run(`ALTER TABLE smartsteps_cache_v463 RENAME TO smartsteps_cache`)
    db.run(`CREATE INDEX IF NOT EXISTS idx_cache_lookup ON smartsteps_cache(user_id, center_lng, center_lat, radius, city_month, services)`)
    const after = db.exec(`SELECT COUNT(*) FROM smartsteps_cache`)
    const afterCount = after[0] && after[0].values ? Number(after[0].values[0][0]) : 0
    if (afterCount !== rowCount) {
      throw new Error(`行数不一致：迁移前 ${rowCount} / 迁移后 ${afterCount}`)
    }
    db.run('COMMIT')
    console.log(`[migrate] smartsteps_cache: ${rowCount} 行 → user_id=0（含 purchase_id 列）`)
  } catch (e) {
    try { db.run('ROLLBACK') } catch { /* 忽略 */ }
    throw new Error(`smartsteps_cache 归属迁移失败（已回滚）：${e.message}`)
  }
}

export async function initDatabase() {
  SQL = await initSqlJs()

  // 加载已有数据库或创建新数据库
  if (fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath)
    db = new SQL.Database(fileBuffer)
  } else {
    db = new SQL.Database()
  }

  // 创建用户表
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT DEFAULT 'user',
      vip_until TEXT,
      company TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)

  // 为已有数据库添加 company 字段（如果不存在）
  try {
    db.run(`ALTER TABLE users ADD COLUMN company TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 为已有数据库添加 delivery_ratio 字段（如果不存在）——门店外卖占比（0-100，NULL=未填，销售预测坪效修正用）
  try {
    db.run(`ALTER TABLE store_sales ADD COLUMN delivery_ratio INTEGER`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 为已有数据库添加 sales_band 字段（如果不存在）——v1.13.186 档位录入。
  // NULL = 精确值录入（sales_amount 即用户所填）；非 NULL = 档位录入
  // （sales_amount 存【区间中点】，仅供下游做量级计算）。
  // 定义表见 `utils/salesBand.js`（与前端 `frontend/src/utils/salesBand.js` 由守卫测试钉死一致）。
  try {
    db.run(`ALTER TABLE store_sales ADD COLUMN sales_band TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 为已有数据库添加 vip_until 字段（如果不存在）——VIP 到期时间（YYYY-MM-DD）
  try {
    db.run(`ALTER TABLE users ADD COLUMN vip_until TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 为已有数据库添加 logo 字段（如果不存在）——自定义报告 Logo（base64 data URL 或路径）
  try {
    db.run(`ALTER TABLE users ADD COLUMN logo TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 为已有数据库添加 quota 字段（如果不存在）
  try {
    db.run(`ALTER TABLE users ADD COLUMN quota INTEGER DEFAULT 0`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 为已有数据库添加 token_version 字段（如果不存在）—— v1.13.150 登录态撤销
  // 语义：每次「改密码/重置密码」+1 ⇒ 该账号此前签发的所有 token 立即失效
  // （JWT 内嵌签发时的版本快照 tv，校验时与库内现值比对，见 utils/tokenAuth.js）
  // ⚠️ 默认值必须是 0：老 token 无 tv 字段时按 0 处理，才能保证上线不踢人
  try {
    db.run(`ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // ==========================================================================
  // 账号「停用」三列（v1.13.216 · 语义 S2）
  //
  // 背景：本库未开 `PRAGMA foreign_keys` ⇒ `DELETE /api/users/:id` **不级联**，
  //   只留孤儿行（生产实测：历史已删 8 个账号 ⇒ markers 754 + competitors 499
  //   = 1253 行孤儿）。故新增**可逆的停用**作为默认动作，物理删除改为「须先停用」。
  //
  // 三列语义：
  //   disabled_at            —— NULL=正常；非空=已停用（ISO 时间串）
  //   disabled_prev_username —— 停用前的原用户名（恢复时还原用）
  //   disabled_prev_email    —— 停用前的原邮箱（恢复时还原用）
  //
  // ⚠️ 为什么必须存 prev 两列：`username` / `email` 在 users 表上都是
  //   `UNIQUE NOT NULL`（见本文件上方 CREATE TABLE users）⇒ 停用要「释放」
  //   这两个标识只能靠**改写**（置 NULL 会被约束直接拒绝），原值不记下来
  //   就再也恢复不回去。
  // ⚠️ 老行默认 NULL ⇒ 等价于「未停用」，上线不改变任何既有账号的行为。
  // ==========================================================================
  try {
    db.run(`ALTER TABLE users ADD COLUMN disabled_at TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  try {
    db.run(`ALTER TABLE users ADD COLUMN disabled_prev_username TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  try {
    db.run(`ALTER TABLE users ADD COLUMN disabled_prev_email TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 两步验证（TOTP）—— v1.13.321
  //
  // 由来（2026-11-06 安全审计遗留 🟠）：admin 账号只有密码一层，
  // 且密码最低 6 位。一旦密码泄露/复用，直接拿到后台（改配额、改角色、删号）。
  //
  // 🔴 totp_secret 是 base32 明文存储，**不加密**：
  //    本项目的威胁模型是「外部攻击者 + 内部人误操作」，不是「拿到磁盘的人」——
  //    后者能直接改 users.role，加密 secret 毫无意义。
  //    若将来要做静态加密，注意备份恢复后旧密钥会全失效。
  // ⚠️ totp_secret 非空但 totp_enabled=0 表示「已生成但还没验证启用」
  //    （setup 与 enable 两步之间），这种状态**登录时不要求验证码**。
  try {
    db.run(`ALTER TABLE users ADD COLUMN totp_secret TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }
  try {
    db.run(`ALTER TABLE users ADD COLUMN totp_enabled INTEGER DEFAULT 0`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // 2FA 恢复码（v1.13.321）
  //
  // 手机丢了/换机没导出 = 永久进不来后台。恢复码是唯一的自救通道，
  // 同时也是 admin 重置之外的第二条路。
  // 🔴 只存 sha256 哈希：与密码同思路，库泄露也不能直接拿去登录。
  // 🔴 used_at 非空 = 已用过，**不删除**（审计上要看得出「用过哪几张」）。
  db.run(`
    CREATE TABLE IF NOT EXISTS totp_recovery_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      code_hash TEXT NOT NULL,
      used_at TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_totp_recovery_user ON totp_recovery_codes(user_id)`)

  // 创建管理员总配额表
  db.run(`
    CREATE TABLE IF NOT EXISTS admin_quota (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      initial_quota INTEGER DEFAULT 0,
      remaining_quota INTEGER DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)

  // 确保有一条配额记录
  try {
    db.run(`INSERT INTO admin_quota (id, initial_quota, remaining_quota) VALUES (1, 0, 0)`)
  } catch (e) {
    // 已存在，忽略
  }

  // 市场地图（城市洞察）评分权重配置
  db.run(`
    CREATE TABLE IF NOT EXISTS market_map_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      weights TEXT DEFAULT '{"marketSize":0.30,"competition":0.25,"brandGap":0.25,"consumption":0.20}',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)
  try {
    db.run(`INSERT INTO market_map_config (id) VALUES (1)`)
  } catch (e) {
    // 已存在，忽略
  }

  // 转售 API 客户表（第三方调用联通人口数据）
  db.run(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_name TEXT NOT NULL,
      api_key TEXT NOT NULL UNIQUE,
      balance INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      mock INTEGER DEFAULT 0
    )
  `)

  // 兼容迁移：老库 api_keys 缺 mock 列时补上（测试模式）
  try {
    const keyCols = db.exec(`PRAGMA table_info(api_keys)`)
    const hasMock = keyCols[0]?.values?.some(v => v[1] === 'mock')
    if (!hasMock) {
      db.run(`ALTER TABLE api_keys ADD COLUMN mock INTEGER DEFAULT 0`)
    }
  } catch (e) {
    console.warn('api_keys mock 列迁移失败:', e.message)
  }

  // 转售 API 调用记录表
  db.run(`
    CREATE TABLE IF NOT EXISTS api_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      api_key_id INTEGER NOT NULL,
      services TEXT,
      center_lng REAL,
      center_lat REAL,
      radius INTEGER,
      city_month TEXT,
      from_cache INTEGER DEFAULT 0,
      cost INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_api_usage_key ON api_usage(api_key_id, created_at)`)

  // v1.13.307：可达范围（驾车/步行）每日探测次数
  // 🔴 为什么不复用 utils/rateLimit.js 的内存窗口：内存清零＝重启即免费用光，
  //   且后台看不到用量。这里是**计费口径**（每探测一次烧 3 次高德调用），必须落库。
  db.run(`
    CREATE TABLE IF NOT EXISTS isochrone_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, day),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_isochrone_usage_day ON isochrone_usage(day)`)

  // v1.13.308：自定义可达范围（把手工微调过的轮廓存下来，下次直接载入）
  // bands 存 JSON：{"5": <GeoJSON Polygon>, "10": ..., "15": ...}
  // ⚠️ 只存多边形，不存人口数字 —— 载入后必须按当前数据重算，
  //    否则数据换了（换年/换城市）客户还在看一年前的数。
  db.run(`
    CREATE TABLE IF NOT EXISTS custom_ranges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'drive',
      center_lat REAL NOT NULL,
      center_lng REAL NOT NULL,
      field_name TEXT,
      bands TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_custom_ranges_user ON custom_ranges(user_id)`)

  // 创建配额分配历史表（记录管理员每次设定/追加配额的变更）
  db.run(`
    CREATE TABLE IF NOT EXISTS quota_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      old_quota INTEGER DEFAULT 0,
      new_quota INTEGER DEFAULT 0,
      change_amount INTEGER DEFAULT 0,
      action TEXT DEFAULT 'set',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  // 为已有用户写入基线历史记录（累计配额以当前配额为起点）
  try {
    db.run(`
      INSERT INTO quota_history (user_id, old_quota, new_quota, change_amount, action)
      SELECT id, 0, quota, quota, 'set' FROM users
      WHERE quota > 0 AND id NOT IN (SELECT DISTINCT user_id FROM quota_history)
    `)
  } catch (e) {
    // 忽略
  }

  // 创建配额采购履历表（v1.13.115）——「池级」采购事件台账，append-only
  // ⚠️ 与 quota_history 严格区分：
  //    quota_history 是「账号级」分配台账（带 user_id），被 purchase.js:86 用
  //    Σ(change_amount) WHERE user_id=? 当作该账号的「累计分配额」；
  //    而「向联通采购」是「池级」事件、没有 user_id —— 混写进 quota_history 会污染
  //    每个账号的累计值，因此必须独立建表。
  //    另一本账 admin_quota 只保留 initial_quota / remaining_quota 两个「当前值」，
  //    没有历史明细，本表正是补上这段缺失的采购履历。
  db.run(`
    CREATE TABLE IF NOT EXISTS quota_purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      amount INTEGER NOT NULL,               -- 本次新增次数（恒 > 0，append-only）
      quota_before INTEGER NOT NULL,         -- 变更前 remaining_quota
      quota_after INTEGER NOT NULL,          -- 变更后 remaining_quota（= before + amount）
      note TEXT,                             -- 备注（批次 / 单价 / 采购渠道）
      created_by INTEGER,                    -- 操作人 users.id
      created_by_name TEXT,                  -- 操作人用户名快照（防改名后查不到）
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_quota_purchases_created ON quota_purchases(created_at DESC)`)

  // 敏感操作审计日志（v1.13.320）
  //
  // 由来（2026-11-06 安全审计）：admin 改配额 / 改角色 / 停用 / 删号 / 重置密码
  // 全站只有 2 处 `console.log('[audit]')`（且都在 store-sales），**没有任何落库**。
  // ⇒ 内部人滥用或 admin 账号被盗后，pm2 日志一轮转就完全无法追溯。
  //
  // 与 quota_history 的分工（⛔ 别混用）：
  //   · quota_history   只记「某账号的配额怎么变的」（业务台账，被 purchase.js 当累计值用）
  //   · quota_purchases 只记「池级采购」（向联通买了多少次）
  //   · audit_log       记「**谁**在什么时间对什么做了什么」（安全审计，append-only，谁都不读它算业务）
  //   ⚠️ 三者互不替代：quota_history 回答"变了多少"，audit_log 回答"谁改的"。
  //
  // 🔴 actor_name / actor_role 是**快照**，不是外键关联的实时值：
  //    操作人被改名/降权/停用后，仍要看得出「当时是谁、当时是不是 admin」。
  // 🔴 本库**未开** PRAGMA foreign_keys ⇒ FOREIGN KEY 只是文档，删除用户不会级联，
  //    actor_id 会悬空 —— 这正是必须存 actor_name 快照的原因。
  db.run(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,                  -- 操作人 users.id；系统自动写入为 NULL
      actor_name TEXT,                   -- 操作人用户名快照（防改名/停用后查不到）
      actor_role TEXT,                   -- 操作时角色快照（降权后仍能看出当时是 admin）
      action TEXT NOT NULL,              -- 动作码，见 utils/auditLog.js 的 AUDIT_ACTIONS
      target_type TEXT,                  -- user / org / city_data / store ...
      target_id TEXT,                    -- 目标标识（TEXT：兼容数字 id 与字符串键）
      detail TEXT,                       -- JSON：变更前后的关键字段（已截断）
      ip TEXT,
      user_agent TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (actor_id) REFERENCES users(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC)`)
  db.run(`CREATE INDEX IF NOT EXISTS idx_audit_log_target ON audit_log(target_type, target_id)`)

  // 密码重置令牌表（v1.13.130）—— 支撑「忘记密码」邮件自助重置
  // ⚠️ 只存令牌的 sha256 哈希，明文令牌仅存在于邮件链接里；即使本表泄露也无法直接使用。
  // ⚠️ expires_at 用 epoch 毫秒（INTEGER）而非 DATETIME：
  //    sql.js 的 CURRENT_TIMESTAMP 是 'YYYY-MM-DD HH:MM:SS' 的 UTC 串、无时区标记，
  //    与 JS 的 ISO 串混用会产生隐式时区错位；直接用 epoch 毫秒可完全规避，比较无歧义。
  db.run(`
    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL,              -- sha256(明文令牌) 的十六进制
      expires_at INTEGER NOT NULL,           -- epoch 毫秒，签发时间 + 30 分钟
      used_at INTEGER,                       -- epoch 毫秒；非空 = 已使用/已作废（一次性）
      requested_ip TEXT,                     -- 申请来源 IP（限流与审计）
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_password_resets_hash ON password_resets(token_hash)`)
  db.run(`CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id, used_at)`)

  // ==========================================================================
  // 已撤销 token 黑名单（v1.13.150 · 登录态撤销之①）
  //
  // 只服务一件事：「退出登录」精确撤销**当前这一枚** token（同账号其他设备不受影响）。
  // 账号级失效（改密码踢全部）走 users.token_version，不经过本表。
  //
  // ⚠️ expires_at 用 epoch 毫秒（INTEGER）而非 DATETIME：与 password_resets 同理，
  //    规避 sql.js 的 CURRENT_TIMESTAMP（UTC 串，无时区标记）与 JS 时间混用造成的隐式错位。
  // ⚠️ 本表按 token 自然过期时间惰性清理（见 utils/tokenAuth.js::revokeToken），
  //    不设定时任务 —— 登出是低频动作，顺手删过期行即可，成本可忽略。
  //    因此表大小上限 ≈ 「最近 7 天内登出过的会话数」，不会无限膨胀。
  // ==========================================================================
  db.run(`
    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti TEXT PRIMARY KEY,                  -- JWT 的 jti（唯一标识，主键即索引）
      user_id INTEGER,                       -- 审计用；不设外键（用户删除后仍需保留到自然过期）
      expires_at INTEGER NOT NULL,           -- epoch 毫秒；到点后本行即可删除
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens(expires_at)`)

  // ==========================================================================
  // 集团 / 子公司数据同步（v0.9 P0 · 设计方案 §5.1）
  // 均为 CREATE TABLE IF NOT EXISTS —— 幂等，生产重启时自动建表，零迁移。
  // 全仓 93 处 `WHERE user_id = ?` 不因本批改动而修改（方案最大价值点）。
  // ==========================================================================

  // 集团（组织）
  db.run(`
    CREATE TABLE IF NOT EXISTS organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,                    -- 集团名称（展示用）
      owner_user_id INTEGER NOT NULL,        -- 集团总部账号
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)

  // ★ v0.9 补：解散集团 = 软删除（立碑），而非物理删除。
  //   理由：quota_grants（配额台账）与 sync_batches（同步审计）都是 append-only 且引用 org_id，
  //   物理删 organizations 行会让台账留下悬空 org_id（本库未开 PRAGMA foreign_keys，不会报错，
  //   只会静默脏掉）。改用墓碑列后：台账引用始终有效、解散留痕（谁/何时/为何）、同名集团可重建。
  try { db.run(`ALTER TABLE organizations ADD COLUMN dissolved_at DATETIME`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE organizations ADD COLUMN dissolved_by INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE organizations ADD COLUMN dissolve_reason TEXT`) } catch (e) { /* 列已存在 */ }

  // 组织成员（子公司账号）
  db.run(`
    CREATE TABLE IF NOT EXISTS org_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL UNIQUE,       -- 一个账号只能属于一个集团
      member_role TEXT DEFAULT 'member',     -- owner | member
      can_receive INTEGER DEFAULT 1,         -- 是否允许接收集团下发/被拉取
      allow_group_pull INTEGER DEFAULT 1,    -- 是否允许集团拉取本账号数据（成员可自行关闭）
      scope_json TEXT,                       -- 管辖范围（集团设定）★只到城市级: {"cities":["上海市"],"brands":[]}
      scope_updated_at DATETIME,             -- 范围最后修改时间（审计）
      consented_at DATETIME,                 -- 成员本人知情确认时间（合规留痕）
      quota_gate_disabled INTEGER DEFAULT 0, -- 【兜底开关】=1 时该成员不启用授权闸门（§3.6 Ⅴ 上线安全阀）
      joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (org_id) REFERENCES organizations(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_org_members_org ON org_members(org_id)`) } catch (e) { /* 已存在 */ }

  // 同步批次（每次"点一下同步"= 一条；审计 + 回滚依据）
  db.run(`
    CREATE TABLE IF NOT EXISTS sync_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      direction TEXT NOT NULL,               -- group_to_member | member_to_group | transfer | scope_change
      source_user_id INTEGER NOT NULL,
      target_user_id INTEGER NOT NULL,
      scope TEXT NOT NULL,                   -- 逗号分隔: markers,competitors,purchases；划拨时=城市列表
      total INTEGER DEFAULT 0,
      inserted INTEGER DEFAULT 0,
      updated INTEGER DEFAULT 0,
      deleted INTEGER DEFAULT 0,
      skipped INTEGER DEFAULT 0,             -- 含"无变化"与"防回环跳过"
      failed INTEGER DEFAULT 0,
      status TEXT DEFAULT 'preview',         -- preview | running | success | partial | failed | rolled_back
      detail TEXT,                           -- JSON: [{kind,action,rowId,originRowId,fields}]
      created_by INTEGER,
      ip TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME
    )
  `)
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_sync_batches_org ON sync_batches(org_id, created_at)`) } catch (e) { /* 已存在 */ }

  // 配额分配台账 ★ 单向、只增、append-only（规则 17）
  // grant_kind 区分"资金来源"：pool_grant=一级分配(池→成员) / org_move=二级再分配(成员→成员)
  db.run(`
    CREATE TABLE IF NOT EXISTS quota_grants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id       INTEGER NOT NULL,
      grant_kind   TEXT NOT NULL DEFAULT 'pool_grant'
                   CHECK (grant_kind IN ('pool_grant','org_move')),
      from_user_id INTEGER NOT NULL,          -- pool_grant→发起人(=组织 owner)｜org_move→转出方(恒为调用者,规则 27)
      to_user_id   INTEGER NOT NULL,          -- 受赠方（必须是本组织成员）
      amount       INTEGER NOT NULL CHECK (amount > 0), -- ★ 恒正：数据库层物理禁止"扣减"
      note         TEXT,
      created_by   INTEGER NOT NULL,          -- 实际操作人（审计）
      ip           TEXT,
      quota_before INTEGER,                   -- 受赠方变更前 users.quota（对账用）
      quota_after  INTEGER,                   -- 受赠方变更后 users.quota
      from_before  INTEGER,                   -- 出资方变更前 users.quota（仅 org_move）
      from_after   INTEGER,                   -- 出资方变更后 users.quota（仅 org_move）
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (org_id) REFERENCES organizations(id),
      FOREIGN KEY (to_user_id) REFERENCES users(id)
    )
  `)
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_quota_grants_org ON quota_grants(org_id, created_at)`) } catch (e) { /* 已存在 */ }
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_quota_grants_to  ON quota_grants(to_user_id)`) } catch (e) { /* 已存在 */ }
  // ★ 刻意不提供任何 UPDATE/DELETE 支撑 —— 台账只追加，历史不可改（规则 17）

  // 既有 quota_history 加来源列（§3.7 F2 / 规则 23）
  //   新 action 取值：'org_grant'（集团分配）、'member_deleted_release'（删除成员释放）
  try { db.run(`ALTER TABLE quota_history ADD COLUMN source_user_id INTEGER`) } catch (e) { /* 列已存在 */ }

  // v1.13.320：补「操作人」两列（安全审计）
  //   由来：quota_history 只回答「某账号的配额变了多少」，**从不记是谁改的** ——
  //   池级 quota_purchases 反而有 created_by，两处不对称（2026-11-06 审计发现）。
  //   ⇒ admin 把某账号配额从 100 改成 100000，台账上只有「变多了」，追不到人。
  // ⚠️ 存**快照**而非外键实时值：操作人被改名/删除后仍要能看出当时是谁。
  // ⚠️ 老记录这两列为 NULL —— 不要回填成某个"默认管理员"，那等于伪造审计。
  try { db.run(`ALTER TABLE quota_history ADD COLUMN operator_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE quota_history ADD COLUMN operator_name TEXT`) } catch (e) { /* 列已存在 */ }

  // 创建点位表 - 门店管理
  db.run(`
    CREATE TABLE IF NOT EXISTS markers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      -- 基础信息
      store_code TEXT,
      brand TEXT,
      name TEXT NOT NULL,
      store_type TEXT DEFAULT '社区店',
      -- 地址信息
      city TEXT,
      district TEXT,
      area_manager TEXT,
      phone1 TEXT,
      store_manager TEXT,
      phone2 TEXT,
      address TEXT,
      -- 经营信息
      open_date TEXT,
      business_hours TEXT,
      area REAL,
      seats INTEGER,
      rent REAL,
      store_category TEXT,
      -- 联系信息
      contact_person TEXT,
      contact_phone TEXT,
      description TEXT,
      -- 系统字段
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      status TEXT DEFAULT '正常',
      icon_color TEXT DEFAULT '#409eff',
      user_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  // 创建索引
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_markers_category ON markers(store_category)`)
    db.run(`CREATE INDEX IF NOT EXISTS idx_markers_status ON markers(status)`)
    db.run(`CREATE INDEX IF NOT EXISTS idx_markers_user ON markers(user_id)`)
  } catch (e) {
    // 索引可能已存在
  }

  // ===== 「我的门店」列表字段偏好（v1.13.455）=====
  // 用户在列表里改字段**显示名 / 隐藏 / 排序**，只影响"看得见什么"：
  //   ⛔ 不动 markers 表结构（下一条 v1.13.536 自定义字段是唯一例外：只加 custom_fields 1 列），
  //   ⛔ 不影响导入（后端仍按固定列名 row.xxx 取值），
  //   ⛔ 不影响任何算法（体检 / 销售预测 / 开点余地 / AI 全按真实列名读）。
  //
  // 🔴 为什么 field_key 存**真实列名**而不是自定义编号：
  //    这样"改名"永远只是换 label —— 不会出现「配置里的 key 与库里列名对不上」这种
  //    改一次配置就整列空白的事故。前端定义的虚字段（如 population＝联通人口年月）
  //    也用固定 key，但后端不校验白名单（只影响自己，且 43 列会持续演进，硬编码必漂移）。
  try {
    db.run(`
      CREATE TABLE IF NOT EXISTS marker_field_prefs (
        user_id INTEGER NOT NULL,
        field_key TEXT NOT NULL,
        label TEXT,
        visible INTEGER DEFAULT 1,
        sort_order INTEGER,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, field_key)
      )
    `)
  } catch (e) { /* 表已存在 */ }

  // ===== 「我的门店」自定义字段定义（v1.13.536）=====
  // 用户自建字段（如「商场名」「26.9月均营业额」）：定义按账号存本表，值按
  //   { "cf_xxxxxxxx": 值 } 存在 markers.custom_fields（JSON 文本，见下一条 ALTER）。
  // 🔴 边界（设计稿 v2 §3/§9）：自定义字段只做记录 / 展示 / 导入 / 导出，
  //    ⛔ 不进体检、销售预测、开点余地、AI，⛔ 不碰联通购买/配额/复用任何环节。
  // 🔴 删除字段 = 软删（deleted_at）：定义不删、markers 行一个不碰，误删可恢复。
  // 🔴 markers.custom_fields 已列入 syncCore.BLACKLIST：值与定义都不跨账号同步。
  try {
    db.run(`
      CREATE TABLE IF NOT EXISTS marker_field_defs (
        user_id INTEGER NOT NULL,
        field_key TEXT NOT NULL,
        label TEXT NOT NULL,
        field_type TEXT NOT NULL DEFAULT 'text',
        options TEXT,
        required INTEGER DEFAULT 0,
        note TEXT,
        deleted_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, field_key)
      )
    `)
  } catch (e) { /* 表已存在 */ }
  // 自定义字段值：markers 第 44 列（唯一新增列）；既有 43 列一个不动。
  try { db.run(`ALTER TABLE markers ADD COLUMN custom_fields TEXT`) } catch (e) { /* 列已存在 */ }

  // ===== markers 建表语句漂移补齐（v1.13.121 · 批次 D）=====
  // ⚠️ 生产 markers 有 41 列，而上面的 CREATE TABLE 只列了 36 列 ——
  //    frontage / store_area / store_status / mall_type / trade_area_type 是历史上
  //    用 ALTER 加上去的，但那段 ALTER 后来从代码里丢了（只留在生产库里）。
  //    后果：**新建的库**（本地测试 / 全新部署）缺这 5 列，而
  //    routes/markers.js 的 INSERT/UPDATE 显式引用了它们 → 一添加门店就 500。
  //    这里补回来，保持「代码 DDL == 生产真库」。
  try { db.run(`ALTER TABLE markers ADD COLUMN frontage REAL`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN store_area REAL`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN store_status TEXT DEFAULT ''`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN mall_type TEXT DEFAULT ''`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN trade_area_type TEXT DEFAULT ''`) } catch (e) { /* 列已存在 */ }

  // ===== markers 来源与归属字段（v0.9 P0 · 集团/子公司同步 §5.2）=====
  // 来源（幂等基石）：origin_user_id 为 NULL ⇒ 本账号自建
  try { db.run(`ALTER TABLE markers ADD COLUMN origin_user_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN origin_row_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN origin_owner TEXT`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN sync_batch_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN sync_readonly INTEGER DEFAULT 0`) } catch (e) { /* 列已存在 */ }
  // 归属与集团批注
  try { db.run(`ALTER TABLE markers ADD COLUMN belong_member_user_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN group_note TEXT`) } catch (e) { /* 列已存在 */ }
  // 城市兜底：导入时 city 为空则按坐标反查补全（否则无法按范围圈定，规则 13）
  try { db.run(`ALTER TABLE markers ADD COLUMN city_source TEXT`) } catch (e) { /* 列已存在 */ }

  // ===== 台账去重：合并标记（v1.13.283）=====
  // 🔴 合并采用**软删**：只写 merged_into 指向保留行，原行不删 ⇒ 可 unmerge 回滚。
  // ⚠️ 因此**统计/分析类查询必须加 `merged_into IS NULL`**，否则合并等于没合并
  //    （计数、竞争分、销售预测都会把重复店再算一遍）。
  // ⚠️ 但**单行读取 / 更新 / 删除 不要加** —— 否则用户看不到、也撤销不了已合并的行。
  try { db.run(`ALTER TABLE markers ADD COLUMN merged_into INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE markers ADD COLUMN merged_at DATETIME`) } catch (e) { /* 列已存在 */ }
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_markers_merged ON markers(user_id, merged_into)`) } catch (e) { /* 索引已存在 */ }
  // 幂等约束：同一目标账号下，(来源账号, 来源行) 唯一（规则 2）
  try {
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS ux_markers_origin
            ON markers(user_id, origin_user_id, origin_row_id)
            WHERE origin_user_id IS NOT NULL`)
  } catch (e) { /* 索引已存在 */ }

  // 创建竞品门店表
  db.run(`
    CREATE TABLE IF NOT EXISTS competitors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      -- 基础信息
      store_code TEXT,
      brand TEXT,
      name TEXT NOT NULL,
      store_type TEXT DEFAULT '竞品',
      store_category TEXT,
      -- 地址信息
      city TEXT,
      district TEXT,
      address TEXT,
      -- 备注
      description TEXT,
      -- 系统字段
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      status TEXT DEFAULT '正常',
      icon_color TEXT DEFAULT '#f56c6c',
      user_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  // 迁移：给已存在的 competitors 表添加 store_category 列（如果不存在）
  try {
    db.run(`ALTER TABLE competitors ADD COLUMN store_category TEXT`)
  } catch (e) { /* 列已存在，忽略 */ }
  // 迁移：添加竞品评分字段
  try { db.run(`ALTER TABLE competitors ADD COLUMN industry TEXT`) } catch (e) {}
  // 迁移：竞品商圈字段（v1.13.88：上传模板 industry→trading_area，industry 保留列不再采集）
  try { db.run(`ALTER TABLE competitors ADD COLUMN trading_area TEXT`) } catch (e) {}
  try { db.run(`ALTER TABLE competitors ADD COLUMN price REAL DEFAULT 0`) } catch (e) {}
  try { db.run(`ALTER TABLE competitors ADD COLUMN rating REAL DEFAULT 0`) } catch (e) {}
  try { db.run(`ALTER TABLE competitors ADD COLUMN reviews INTEGER DEFAULT 0`) } catch (e) {}
  try { db.run(`ALTER TABLE competitors ADD COLUMN taste_score REAL DEFAULT 0`) } catch (e) {}
  try { db.run(`ALTER TABLE competitors ADD COLUMN environment_score REAL DEFAULT 0`) } catch (e) {}
  try { db.run(`ALTER TABLE competitors ADD COLUMN service_score REAL DEFAULT 0`) } catch (e) {}
  // 迁移：移除旧列（SQLite 不支持 DROP COLUMN，只忽略即可，不影响功能）

  // 创建竞品门店索引
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_competitors_user ON competitors(user_id)`)
    db.run(`CREATE INDEX IF NOT EXISTS idx_competitors_status ON competitors(status)`)
  } catch (e) {
    // 索引可能已存在
  }

  // ===== competitors 来源与归属字段（v0.9 P0 · 与 markers 同构，列名完全一致）=====
  // ⚠️ 同步进来的行：period = NULL、snapshot_id = NULL（规则 8：以"手工行"身份存在，
  //    不参与季度快照口径，也不影响开关店监测）
  try { db.run(`ALTER TABLE competitors ADD COLUMN origin_user_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN origin_row_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN origin_owner TEXT`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN sync_batch_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN sync_readonly INTEGER DEFAULT 0`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN belong_member_user_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN group_note TEXT`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN city_source TEXT`) } catch (e) { /* 列已存在 */ }
  try {
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS ux_competitors_origin
            ON competitors(user_id, origin_user_id, origin_row_id)
            WHERE origin_user_id IS NOT NULL`)
  } catch (e) { /* 索引已存在 */ }

  // ===== 竞品季度快照（开关店监测，v1.13.82+）=====
  // competitors 轻量迁移：标记该行所属快照期次与来源快照（NULL=手工/存量基线化前数据）
  try { db.run(`ALTER TABLE competitors ADD COLUMN period TEXT`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitors ADD COLUMN snapshot_id INTEGER`) } catch (e) { /* 列已存在 */ }
  // 快照批次表：每期上传 = 一条批次记录；同 user+brand+period 重传 = 覆盖该期
  db.run(`
    CREATE TABLE IF NOT EXISTS competitor_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      brand TEXT NOT NULL,
      period TEXT NOT NULL,
      period_seq INTEGER NOT NULL,
      source_file TEXT,
      data_version TEXT,
      total_count INTEGER DEFAULT 0,
      open_count INTEGER DEFAULT 0,
      file_hash TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, brand, period)
    )
  `)
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_cs_user_brand ON competitor_snapshots(user_id, brand)`) } catch (e) {}
  // ---- 集团下发镜像列（v1.13.147 · P2/R3）----
  // 快照头表也要能当「镜像行」：集团下发到子公司后，这一期就归集团维护，子公司只读。
  // ⚠️ 明细表 `competitor_snapshot_rows` **刻意不加** user_id/origin_*：
  //    它靠 `snapshot_id` 归属，跟着头表走；给它也加一套溯源列会出现
  //    「头表已脱离同步、明细行还自称镜像」的不一致态。
  try { db.run(`ALTER TABLE competitor_snapshots ADD COLUMN origin_user_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitor_snapshots ADD COLUMN origin_row_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitor_snapshots ADD COLUMN origin_owner TEXT`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitor_snapshots ADD COLUMN sync_batch_id INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitor_snapshots ADD COLUMN sync_readonly INTEGER DEFAULT 0`) } catch (e) { /* 列已存在 */ }
  // 源侧（全国）口径的原值：镜像的 total_count/open_count 被改写为**本辖区**行数，
  // 原始全国数另存两列，否则子公司会以为「全国老乡鸡只有 650 家」（UI 显示「本辖区 650 / 全国 1905」）。
  try { db.run(`ALTER TABLE competitor_snapshots ADD COLUMN origin_total_count INTEGER`) } catch (e) { /* 列已存在 */ }
  try { db.run(`ALTER TABLE competitor_snapshots ADD COLUMN origin_open_count INTEGER`) } catch (e) { /* 列已存在 */ }
  try {
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS ux_cs_origin
            ON competitor_snapshots(user_id, origin_user_id, origin_row_id)
            WHERE origin_user_id IS NOT NULL`)
  } catch (e) { /* 索引已存在 */ }
  // 快照明细表：该期全量门店行（含闭店标记行，溯源用）
  db.run(`
    CREATE TABLE IF NOT EXISTS competitor_snapshot_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id INTEGER NOT NULL,
      store_key TEXT NOT NULL,
      name TEXT NOT NULL,
      city TEXT,
      district TEXT,
      address TEXT,
      latitude REAL,
      longitude REAL,
      status TEXT NOT NULL DEFAULT 'unknown',
      description TEXT,
      extra TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(snapshot_id, store_key),
      FOREIGN KEY (snapshot_id) REFERENCES competitor_snapshots(id) ON DELETE CASCADE
    )
  `)
  try { db.run(`ALTER TABLE competitor_snapshot_rows ADD COLUMN description TEXT`) } catch (e) { /* 老库已建表则补列 */ }
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_csr_snapshot ON competitor_snapshot_rows(snapshot_id)`) } catch (e) {}
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_csr_key ON competitor_snapshot_rows(store_key)`) } catch (e) {}

  // ===== 自有品牌 → 竞品品牌集合（v1.13.344）=====
  // 🔴 头表必须独立：区分「未配置」与「已配置但明确没有竞品」。
  //    只用一个明细表时，查不到行既可能是没配、也可能是真空集，
  //    一退化成全量就会把「无竞品」错判成绿灯（§6.84：缺数据＝未评，⛔ 不变绿灯）。
  // ⛔ 这两张表是「本地消费配置」，不进集团同步候选集（竞品快照是集团只下不上的资产）。
  db.run(`
    CREATE TABLE IF NOT EXISTS brand_competitor_scope (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      my_brand TEXT NOT NULL,
      mode TEXT DEFAULT 'map',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, my_brand)
    )
  `)
  // v1.13.352：mode 列 —— 「显式全量」的落点。
  //   'map'（默认，含所有历史行）＝按 brand_competitor_map 筛选竞品；
  //   'all' ＝ 用户主动选择「这个自有品牌不按映射筛选」。
  // 🔴 为什么需要它：352 之前「全量」只能靠「没配过」表达，于是
  //   「没配过（待配置）」与「我要全量（已决策）」在库里长得一模一样，
  //   349 硬阻断只能把两者都当成待配置反复拦人，或者都放过 ⇒ 口径静默放宽。
  try { db.run(`ALTER TABLE brand_competitor_scope ADD COLUMN mode TEXT DEFAULT 'map'`) } catch (e) { /* 列已存在 */ }
  db.run(`
    CREATE TABLE IF NOT EXISTS brand_competitor_map (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      my_brand TEXT NOT NULL,
      competitor_brand TEXT NOT NULL,
      UNIQUE(user_id, my_brand, competitor_brand)
    )
  `)
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_bcm_user_brand ON brand_competitor_map(user_id, my_brand)`)
  } catch (e) { /* 索引已存在 */ }

  // 创建品牌图标表
  db.run(`
    CREATE TABLE IF NOT EXISTS brand_icons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      brand TEXT NOT NULL,
      filename TEXT NOT NULL,
      original_name TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  // 创建品牌图标索引
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_brand_icons_user ON brand_icons(user_id)`)
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_brand_icons_unique ON brand_icons(user_id, brand)`)
  } catch (e) {
    // 索引可能已存在
  }

  // 创建品牌门店表
  db.run(`
    CREATE TABLE IF NOT EXISTS brand_stores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      store_code TEXT,
      brand TEXT,
      name TEXT NOT NULL,
      store_type TEXT DEFAULT '品牌',
      store_category TEXT,
      city TEXT,
      district TEXT,
      address TEXT,
      description TEXT,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      status TEXT DEFAULT '正常',
      icon_color TEXT DEFAULT '#409eff',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  // 迁移：给已存在的 brand_stores 表添加 store_category 列（如果不存在）
  try {
    db.run(`ALTER TABLE brand_stores ADD COLUMN store_category TEXT`)
  } catch (e) { /* 列已存在，忽略 */ }

  // 创建品牌门店索引
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_brand_stores_user ON brand_stores(user_id)`)
  } catch (e) {
    // 索引可能已存在
  }

  // 创建购物中心表
  // v1.13.479：新增 7 列（202612 期数据）。存量库靠下方 ALTER 循环补齐，新建库直接带列。
  db.run(`
    CREATE TABLE IF NOT EXISTS shopping_centers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      store_code TEXT,
      name TEXT NOT NULL,
      store_category TEXT,
      city TEXT,
      district TEXT,
      trade_area TEXT,
      address TEXT,
      rank_info TEXT,
      brand TEXT,
      comments INTEGER DEFAULT 0,
      comments_202606 INTEGER,
      comments_202512 INTEGER,
      comments_202506 INTEGER,
      open_time TEXT,
      area_wan REAL,
      floor TEXT,
      stars REAL DEFAULT 0,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      status TEXT DEFAULT '正常',
      icon_color TEXT DEFAULT '#67c23a',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  // v1.13.479：存量库补列（幂等，列已存在则忽略）—— 与 brand_stores.store_category 同套路
  // 🔴 新列必须在上面 CREATE TABLE 里也写一份，否则新建库要等 ALTER 才有，且顺序与英文列不一致
  for (const [col, type] of [
    ['trade_area', 'TEXT'],
    ['comments_202606', 'INTEGER'],
    ['comments_202512', 'INTEGER'],
    ['comments_202506', 'INTEGER'],
    ['open_time', 'TEXT'],
    ['area_wan', 'REAL'],
    ['floor', 'TEXT'],
    ['brand', 'TEXT'],   // v1.13.497：202612 期新增「购物中心品牌」（万达/吾悦/华润万象系…），⛔ 不参与列表展示
  ]) {
    try {
      db.run(`ALTER TABLE shopping_centers ADD COLUMN ${col} ${type}`)
    } catch (e) { /* 列已存在，忽略 */ }
  }

  // 创建购物中心索引
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_shopping_centers_user ON shopping_centers(user_id)`)
  } catch (e) {
    // 索引可能已存在
  }

  // 创建 Shapefile 数据表
  db.run(`
    CREATE TABLE IF NOT EXISTS shapefiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      geojson TEXT NOT NULL,
      field_names TEXT,
      feature_count INTEGER DEFAULT 0,
      user_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  // 创建 Shapefile 索引
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_shapefiles_user ON shapefiles(user_id)`)
  } catch (e) {
    // 索引可能已存在
  }

  // 兼容迁移：添加 category 列（用于区分七普人口和其他类型）
  try {
    db.run(`ALTER TABLE shapefiles ADD COLUMN category TEXT DEFAULT 'population'`)
    console.log('[数据库] shapefiles 表已添加 category 列')
  } catch (e) {
    // 列已存在则忽略
  }

  // 兼容迁移：文件级 bbox（v1.13.308）—— calculate-population 用它筛掉不相交的城市文件。
  // ⚠️ 现网这四列是历史遗留的（建表语句里从来没有过），
  //   所以新库/灾备重建的库必须靠这里补上，否则上传写 bbox 与预筛 SQL 都会直接报「no such column」。
  //   空值语义是「拿不准就算相交」，见 utils/shapefileBbox.js。
  for (const col of ['minx', 'miny', 'maxx', 'maxy']) {
    try {
      db.run(`ALTER TABLE shapefiles ADD COLUMN ${col} REAL`)
      console.log(`[数据库] shapefiles 表已添加 ${col} 列`)
    } catch (e) {
      // 列已存在则忽略
    }
  }

  // 兼容迁移：shapefiles.city（v1.13.372）—— 与上面四列同样的「历史遗留、建表里没有」情况。
  // 🔴 现网这列是手工/一次性脚本补的，代码里**从来没有**建它。
  //    后果：`utils/gridPopulation.js::findGridRow` 的 `SELECT id, name, city, ...` 在
  //    **任何新建库**（灾备恢复、新环境、单元测试临时库）上直接抛 `no such column: city`
  //    ⇒ 智能选址一选城市就 500，且 runCoarse 没有 try/catch 兜住。
  //    2026-11-17 排查熔断测试时暴露（生产库有列所以一直没显形）。
  // ⚠️ 空值不影响功能：`resolveGridCity` 会回退到从 name 解析（"上海1km网格人口.zip" → 上海）。
  try {
    db.run(`ALTER TABLE shapefiles ADD COLUMN city TEXT`)
    console.log('[数据库] shapefiles 表已添加 city 列')
  } catch (e) {
    // 列已存在则忽略
  }

  // 创建智慧足迹购买记录表
  db.run(`
    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      store_name TEXT,
      store_type TEXT,
      center_lng REAL,
      center_lat REAL,
      radius INTEGER,
      city_month TEXT,
      quota_used INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active',
      result_data TEXT,
      reuse_source TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)

  // 创建购买记录索引
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_purchases_user ON purchases(user_id)`)
  } catch (e) {
    // 索引可能已存在
  }

  // v1.13.506：跨账号「邻近复用」（utils/nearbyReuse.js）要按 状态+账期+纬度矩形 查 purchases。
  //   此前 purchases 只有 idx_purchases_user(user_id)，带 `user_id != ?` 的跨账号查询用不上 ⇒
  //   每次取数都全表扫一遍（sql.js 在内存里同步扫 1500+ 行 / 265MB 库，撞上 site-select 逐点循环会被放大几十倍）。
  //   本索引只做 (status, city_month, center_lat) 等值+范围定位，命中行本来就只剩同一小块矩形里的少数几条。
  //   ⚠️ 首次启动会建一次索引（此后 IF NOT EXISTS 秒过），索引体积仅几十 KB。
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_purchases_geo ON purchases(status, city_month, center_lat)`)
  } catch (e) {
    // 索引可能已存在
  }

  // 为已有数据库添加门店相关字段
  try {
    db.run(`ALTER TABLE purchases ADD COLUMN store_name TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }
  try {
    db.run(`ALTER TABLE purchases ADD COLUMN store_type TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }
  // v1.13.507：履历行标记「这单数据是不是跨账号邻近复用来的」（v1.13.506 起才有这个概念）。
  //   NULL  = 真调联通上游取的（含 506 之前的所有历史行）；
  //   'near'= 跨账号邻近复用成交（A 买过、B 在容差内复用；照扣 B 1 次、不扣池、不调上游）。
  //   用途：管理端「用户管理」按账号统计复用次数 + 全库合计；⛔ 不用于对外响应（静默复用不变）。
  try {
    db.run(`ALTER TABLE purchases ADD COLUMN reuse_source TEXT`)
  } catch (e) {
    // 字段已存在，忽略
  }

  // ── v1.13.522：旧系统报表 1001「历史库存」独立表 legacy_reports ──
  // 来源：旧系统 2842 份 xlsx 的「商圈数据」1001 块，解析为 2392 个去重圆（清单 legacy_1001_inventory_20261225.json）。
  // 约束：
  //   · 独立表：⛔ 不改 purchases / 不刷购买统计 / 不进配额与履历；
  //   · ⛔ 不加 user_id：库存不归属任何账号（源自旧系统 zensho 账号导出文件，是否跨账号复用由后续接入决定）；
  //   · data 存 {"1001": {小写 76 键}}，与 smartsteps_cache.result_data 同构，可直接被 nearbyReuse.extractServiceData 读取；
  //   · 仅 1001（人口口径），旧报表其余服务码是节选不可完整还原；
  //   · circle_id 唯一（如 202606-500-0123）；导入脚本 scripts/import-legacy-reports.mjs 与本处 DDL 必须同步（测试守卫）。
  db.run(`CREATE TABLE IF NOT EXISTS legacy_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    circle_id TEXT NOT NULL,
    city_month TEXT NOT NULL,
    radius INTEGER NOT NULL,
    store_name TEXT,
    city TEXT,
    city_raw TEXT,
    center_lng REAL,
    center_lat REAL,
    p0_sum INTEGER,
    copies INTEGER DEFAULT 1,
    coord_source TEXT,
    source_file TEXT,
    source_user TEXT,
    shop_id TEXT,
    data TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`)
  try {
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_circle ON legacy_reports(circle_id)`)
  } catch (e) {
    // 索引可能已存在
  }
  try {
    db.run(`CREATE INDEX IF NOT EXISTS idx_legacy_geo ON legacy_reports(city_month, radius, center_lat)`)
  } catch (e) {
    // 索引可能已存在
  }

  // 创建默认管理员账户 (密码: admin123)
  const adminCheck = db.exec("SELECT id FROM users WHERE username = 'admin'")
  if (adminCheck.length === 0 || adminCheck[0].values.length === 0) {
    const hashedPassword = bcrypt.hashSync('admin123', 10)
    db.run(`
      INSERT INTO users (username, email, password, role)
      VALUES (?, ?, ?, ?)
    `, ['admin', 'admin@geomanger.local', hashedPassword, 'admin'])
    console.log('默认管理员账户已创建: admin / admin123')
  }

  // 插入示例门店数据
  const markerCount = db.exec("SELECT COUNT(*) as count FROM markers")
  if (markerCount.length === 0 || markerCount[0].values[0][0] === 0) {
    const sampleStores = [
      {
        store_code: 'BJ001', brand: '星巴克', name: '星巴克国贸店', store_type: '已开业',
        city: '北京市', district: '朝阳区', area_manager: '李明', phone1: '13800138001',
        store_manager: '王芳', phone2: '13800138002', address: '国贸大厦一层',
        open_date: '2023-01-15', business_hours: '07:00-22:00', area: 200, seats: 80,
        rent: 50000, store_category: '商场店', contact_person: '张总', contact_phone: '13900139001',
        description: 'CBD核心区门店，业绩良好', latitude: 39.9088, longitude: 116.4610, status: '正常', icon_color: '#67c23a'
      },
      {
        store_code: 'BJ002', brand: '星巴克', name: '星巴克中关村店', store_type: '已开业',
        city: '北京市', district: '海淀区', area_manager: '李明', phone1: '13800138001',
        store_manager: '赵雪', phone2: '13800138003', address: '中关村大街1号',
        open_date: '2022-06-20', business_hours: '08:00-21:00', area: 150, seats: 60,
        rent: 45000, store_category: '写字楼店', contact_person: '刘总', contact_phone: '13900139002',
        description: '中国硅谷核心区域', latitude: 39.9830, longitude: 116.3120, status: '正常', icon_color: '#67c23a'
      },
      {
        store_code: 'BJ003', brand: '星巴克', name: '星巴克望京候选点', store_type: '重点候选',
        city: '北京市', district: '朝阳区', area_manager: '李明', phone1: '13800138001',
        store_manager: '', phone2: '', address: '望京SOHO T2',
        open_date: '', business_hours: '', area: 180, seats: 70,
        rent: 42000, store_category: '写字楼店', contact_person: '陈总', contact_phone: '13900139003',
        description: '写字楼密集区，人流量大，重点跟进', latitude: 39.9965, longitude: 116.4710, status: '正常', icon_color: '#f56c6c'
      },
      {
        store_code: 'BJ004', brand: '星巴克', name: '星巴克三里屯店', store_type: '已开业',
        city: '北京市', district: '朝阳区', area_manager: '李明', phone1: '13800138001',
        store_manager: '周丽', phone2: '13800138004', address: '三里屯太古里',
        open_date: '2021-09-10', business_hours: '09:00-23:00', area: 250, seats: 100,
        rent: 80000, store_category: '临街店', contact_person: '吴总', contact_phone: '13900139004',
        description: '时尚地标，年轻人聚集地', latitude: 39.9358, longitude: 116.4475, status: '正常', icon_color: '#67c23a'
      },
      {
        store_code: 'BJ005', brand: '星巴克', name: '星巴克通州候选A', store_type: '一般候选',
        city: '北京市', district: '通州区', area_manager: '李明', phone1: '13800138001',
        store_manager: '', phone2: '', address: '通州万达广场',
        open_date: '', business_hours: '', area: 160, seats: 50,
        rent: 28000, store_category: '社区店', contact_person: '孙总', contact_phone: '13900139005',
        description: '新城区，发展潜力一般', latitude: 39.9072, longitude: 116.6560, status: '正常', icon_color: '#e6a23c'
      },
      {
        store_code: 'SH001', brand: '星巴克', name: '星巴克陆家嘴店', store_type: '已开业',
        city: '上海市', district: '浦东新区', area_manager: '王强', phone1: '13800138005',
        store_manager: '李娜', phone2: '13800138006', address: '陆家嘴环路1000号',
        open_date: '2023-03-01', business_hours: '07:30-22:00', area: 300, seats: 120,
        rent: 120000, store_category: '商场店', contact_person: '郑总', contact_phone: '13900139006',
        description: '金融核心区，高端客群', latitude: 31.2399, longitude: 121.4998, status: '正常', icon_color: '#67c23a'
      },
      {
        store_code: 'SH002', brand: '星巴克', name: '星巴克静安候选', store_type: '一般候选',
        city: '上海市', district: '静安区', area_manager: '王强', phone1: '13800138005',
        store_manager: '', phone2: '', address: '静安寺商圈',
        open_date: '', business_hours: '', area: 200, seats: 80,
        rent: 90000, store_category: '临街店', contact_person: '钱总', contact_phone: '13900139007',
        description: '老牌商业区，客流稳定', latitude: 31.2299, longitude: 121.4476, status: '正常', icon_color: '#f56c6c'
      },
      {
        store_code: 'GZ001', brand: '星巴克', name: '星巴克天河城店', store_type: '已开业',
        city: '广州市', district: '天河区', area_manager: '陈静', phone1: '13800138007',
        store_manager: '林美', phone2: '13800138008', address: '天河路208号',
        open_date: '2022-11-20', business_hours: '08:00-22:00', area: 180, seats: 70,
        rent: 60000, store_category: '商场店', contact_person: '黄总', contact_phone: '13900139008',
        description: '华南第一商圈', latitude: 23.1392, longitude: 113.3192, status: '正常', icon_color: '#67c23a'
      }
    ]

    for (const m of sampleStores) {
      db.run(`
        INSERT INTO markers (
          store_code, brand, name, store_type, city, district, area_manager, phone1,
          store_manager, phone2, address, open_date, business_hours, area, seats,
          rent, store_category, contact_person, contact_phone, description,
          latitude, longitude, status, icon_color
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        m.store_code, m.brand, m.name, m.store_type, m.city, m.district, m.area_manager, m.phone1,
        m.store_manager, m.phone2, m.address, m.open_date, m.business_hours, m.area, m.seats,
        m.rent, m.store_category, m.contact_person, m.contact_phone, m.description,
        m.latitude, m.longitude, m.status, m.icon_color
      ])
    }
    console.log(`已插入 ${sampleStores.length} 条示例门店数据`)
  }

  // 创建 AI 用量记录表
  try {
    // 门店月度销售（销售预测数据地基，按用户隔离，同店同月幂等覆盖）
    db.run(`CREATE TABLE IF NOT EXISTS store_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      store_id INTEGER NOT NULL,
      store_name TEXT,
      brand TEXT,
      city TEXT,
      year INTEGER NOT NULL,
      month INTEGER NOT NULL,
      sales_amount REAL NOT NULL DEFAULT 0,
      store_area REAL,
      delivery_ratio INTEGER,
      customer_count INTEGER,
      sales_band TEXT,
      remark TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, store_id, year, month)
    )`)

    db.run(`CREATE TABLE IF NOT EXISTS ai_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`)

    // v1.13.161（L0/L1 解耦）：ai_usage 增加 endpoint 分列 —— AI 额度按「一次问答」计次，
    // 而非按上游调用次数（服务端工具会触发第 2 次上游，记为 chat-followup 只贡献 token）。
    // 历史行 endpoint 为 NULL ⇒ 不计入次数（本次上线即从零起算，是正确的初始状态）。
    try {
      db.run(`ALTER TABLE ai_usage ADD COLUMN endpoint TEXT`)
    } catch (e) {
      // 字段已存在，忽略
    }
    // 额度/日上限/熔断每次请求都要按 (user_id, created_at) 聚合，低基数也要有索引兜底
    db.run(`CREATE INDEX IF NOT EXISTS idx_ai_usage_user_created ON ai_usage(user_id, created_at)`)
    db.run(`CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at)`)

    // 4C-D4：AI 数据外发审计日志——凡将用户数据发送至第三方大模型（火山方舟）时留痕，供合规审计
    db.run(`CREATE TABLE IF NOT EXISTS ai_egress_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      endpoint TEXT NOT NULL,
      payload_chars INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`)

    // v1.13.165：AI 提问留痕 —— 数据驱动 FAQ（「本机操作指引」）的前置。
    // 前端 FAQ 命中在**浏览器本地**直接返回卡片，请求根本到不了服务端 ⇒ 本表记录的
    // 天然是「**FAQ 没拦住的问法**」，正是「该补哪条指引」的候选池（也是漏拦率的分子）。
    //
    // 🔴 隐私边界（本项目最高优先级红线：禁止跨账号数据聚合）：
    //    ① 只存**提问文本**；context 内容（可能含门店/城市等业务数据）只记「有没有」不记内容；
    //    ② 不提供任何跨账号的原文读取接口 —— 汇总分析只用**归并后的问法模式**；
    //    ③ 单条按 AI_QUESTION_MAX_CHARS 截断，防长文本（粘表格）把库撑起来。
    db.run(`CREATE TABLE IF NOT EXISTS ai_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      endpoint TEXT NOT NULL DEFAULT 'chat',
      question_text TEXT NOT NULL,
      question_len INTEGER NOT NULL DEFAULT 0,
      msg_count INTEGER NOT NULL DEFAULT 0,
      has_context INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`)
    // 分析按时间窗（近 7/30 天）与账号分组 ⇒ 两个索引覆盖
    db.run(`CREATE INDEX IF NOT EXISTS idx_ai_questions_created ON ai_questions(created_at)`)
    db.run(`CREATE INDEX IF NOT EXISTS idx_ai_questions_user ON ai_questions(user_id, created_at)`)
  } catch (e) {
    console.warn('创建 ai_usage 表失败:', e.message)
  }

  // VIP 试用申请表（v1.13.205）
  // 普通用户在 /account 提交「体验 VIP 用户」申请，管理员在用户管理页审核；
  // 通过 ⇒ 该账号 role 置为 'trial' 且 vip_until = 今天 + 30 天（到期由 app.js 定时器自动降级）。
  // 幂等零迁移：CREATE TABLE IF NOT EXISTS —— 生产重启即建表，无需手工 ALTER 脚本。
  db.run(`
    CREATE TABLE IF NOT EXISTS vip_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT,
      company TEXT,
      department TEXT,
      contact_name TEXT,
      contact_email TEXT,
      contact_phone TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME,
      reviewed_by INTEGER,
      reviewed_by_name TEXT,
      review_note TEXT
    )
  `)
  // 管理端按「待处理」列表 + 时间倒序 ⇒ (status, created_at) 覆盖
  db.run(`CREATE INDEX IF NOT EXISTS idx_vip_app_status ON vip_applications(status, created_at DESC)`)
  // 申请侧「我有没有待审的」⇒ (user_id, status) 覆盖
  db.run(`CREATE INDEX IF NOT EXISTS idx_vip_app_user ON vip_applications(user_id, status)`)
  // 🔴 同一账号同时只能有 1 条 pending（存储层兜底；路由会先行返回 400 友好提示）
  db.run(`CREATE UNIQUE INDEX IF NOT EXISTS ux_vip_app_pending ON vip_applications(user_id) WHERE status = 'pending'`)

  // 用户意见反馈（v1.13.261）
  // 外部客户自助注册后，在使用中提交「用着有问题 / 有改进建议」；
  // 落库 + 邮件通知内部收件人（config.js::FEEDBACK_NOTIFY_EMAIL）。
  // ⚠️ 一期不做管理后台列表页 —— 量小，直接看邮件处理；status/admin_note 先留着给二期用。
  // 🔴 context 字段（page_path / scene_key / scene_step）是这套设计的核心：
  //    让「用户在引导第 3 步卡住」这种信息自动被记下来，⛔ 不要指望用户自己描述清楚。
  db.run(`
    CREATE TABLE IF NOT EXISTS feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT,
      type TEXT NOT NULL DEFAULT 'bug',
      content TEXT NOT NULL,
      page_path TEXT,
      scene_key TEXT,
      scene_step TEXT,
      user_agent TEXT,
      screen TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      admin_note TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      handled_at DATETIME
    )
  `)
  // 处理侧按「未处理 + 时间倒序」看
  db.run(`CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedbacks(status, created_at DESC)`)
  // 限流与「某人提交过什么」⇒ (user_id, created_at) 覆盖
  db.run(`CREATE INDEX IF NOT EXISTS idx_feedback_user ON feedbacks(user_id, created_at DESC)`)

  // 场景引导完成率埋点（v1.13.264）
  // 只记「谁在哪个场景做了哪一步」，⛔ 不存任何业务数据（门店/地址/评分）。
  // 🔴 step_done 只由真实结果上报（挂在 MapView 的 sceneDone 置位处），⛔ 不挂点击处。
  // ⭐ 服务端 24h 去重 ⇒ 表体积有上界（人数 × 步骤 × 事件 / 天）。
  db.run(`
    CREATE TABLE IF NOT EXISTS scene_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT,
      event TEXT NOT NULL,
      scene TEXT,
      step TEXT,
      step_index INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)
  // 汇总按 (event, scene) 扫，再按 step 聚合
  db.run(`CREATE INDEX IF NOT EXISTS idx_scene_ev_sum ON scene_events(event, scene, step, created_at)`)
  // 去重查询：同人同事件同场景同步骤 + 时间窗
  db.run(`CREATE INDEX IF NOT EXISTS idx_scene_ev_user ON scene_events(user_id, event, scene, step, created_at)`)

  // 配额采购申请单（v1.13.218）
  // 背景（设计文档 §4.4）：用户账号的「联通人口数据」可用次数不足时，页面给出采购引导；
  // 用户填意向单 → 我方商务（jyo@youshi-tech.com）收到内部通知邮件 → 管理员在用户管理页受理。
  // 🔴 决策 3：**受理 ≠ 充值** —— accept 只改本表 status，⛔ 绝不写 users.quota
  //    （回款/签约核对完成后，由管理员在用户管理页「设置累计总配额」单独执行）。
  // 🔴 决策 4：不上屏单价 —— 本表只存「采购次数」，金额属合同条款。
  // 幂等零迁移：CREATE TABLE IF NOT EXISTS —— 生产重启即建表，无需手工 ALTER。
  db.run(`
    CREATE TABLE IF NOT EXISTS quota_purchase_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      org_id INTEGER,                        -- 所属集团（成员查 org_members；总部查 organizations.owner_user_id；独立账号 NULL）
      username TEXT,                         -- 提交时快照
      company TEXT,
      department TEXT,
      contact_name TEXT,
      contact_email TEXT,
      contact_phone TEXT,
      want_amount INTEGER NOT NULL,          -- 采购次数（⛔ 不含单价/金额）
      purpose TEXT,                          -- 用途说明（选填）
      expect_date TEXT,                      -- 期望到货日期（选填）
      status TEXT NOT NULL DEFAULT 'pending',
      review_note TEXT,
      reviewed_by INTEGER,
      reviewed_by_name TEXT,
      reviewed_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)
  // 管理端按「待处理」列表 + 时间倒序 ⇒ (status, created_at) 覆盖
  db.run(`CREATE INDEX IF NOT EXISTS idx_quota_req_status ON quota_purchase_requests(status, created_at DESC)`)
  // 申请人「我的申请」⇒ (user_id, status) 覆盖
  db.run(`CREATE INDEX IF NOT EXISTS idx_quota_req_user ON quota_purchase_requests(user_id, status)`)
  // 🔴 同一账号同时只能有 1 条 pending（存储层兜底；路由会先行返回 400 友好提示）
  db.run(`CREATE UNIQUE INDEX IF NOT EXISTS ux_quota_req_pending ON quota_purchase_requests(user_id) WHERE status = 'pending'`)

  // ===== 候选点位 + 推进流水（v1.13.333 · P1-6 轻量工作流）=====
  // 定位：选址流程里「还没开、正在推」的点。⛔ 不是门店 —— 不进 markers 表。
  // 🔴🔴 为什么不塞进 markers（业主 2026-11-09 拍板「独立表」）：
  //   markers 被门店体检 / 销售预测 / 台账去重 / 集团同步 / 各类统计**全都在读**，
  //   往里塞候选点等于把「读路径铁律」逐条重改一遍（每条统计都要再加一个"非候选"条件），
  //   成本与风险远大于收益。候选点独立成表、地图上单独一层，计算时**复用函数不复用表**。
  // 🔴 `markers.status` 是**经营状态**（正常/关注/暂停/关闭），与推进阶段是两套语义，⛔ 不复用。
  // 四档（业主 2026-11-09 定）：待评估 / 已勘踏 / 立项 / 放弃
  // ⚠️ 这四个字符串是**落库值**，改动要同步改 routes/candidates.js 的 STAGES 与前端 candidateStage.js
  //    （守卫 tests/candidateWorkflow.test.js 会对比三处，改一处就红）。
  // 幂等零迁移：CREATE TABLE IF NOT EXISTS —— 生产重启即建表，无需手工 ALTER。
  db.run(`
    CREATE TABLE IF NOT EXISTS store_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,              -- 归属：只本人可见（与 /api/markers 同口径，admin 也不放大）
      store_code TEXT,                       -- 关联 markers.store_code（v1.13.376）；可空：手工录的点位没有编码
      name TEXT NOT NULL,                    -- 点位名（如"五角场万达 3F 铺位"）
      brand TEXT DEFAULT '',                 -- 拟入驻品牌
      city TEXT DEFAULT '',
      district TEXT DEFAULT '',
      address TEXT DEFAULT '',
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      radius INTEGER DEFAULT 1000,           -- 评估半径（米）
      area REAL,                             -- 铺位面积（㎡）
      rent REAL,                             -- 月租金（元）
      stage TEXT NOT NULL DEFAULT '待评估',   -- 待评估/已勘踏/立项/放弃
      source TEXT DEFAULT '',                -- manual / map / import（来源留痕）
      drop_reason TEXT DEFAULT '',           -- 放弃原因（仅 stage='放弃' 时有值）
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  // 列表默认按「本人 + 阶段」筛、更新时间倒序 ⇒ (user_id, stage, updated_at) 覆盖
  db.run(`CREATE INDEX IF NOT EXISTS idx_cand_user_stage ON store_candidates(user_id, stage, updated_at DESC)`)
  // 地图图层按城市取全部候选点
  db.run(`CREATE INDEX IF NOT EXISTS idx_cand_user_city ON store_candidates(user_id, city)`)

  // 🔴🔴 v1.13.376：store_code 幂等补列（老库必须走 ALTER —— CREATE TABLE IF NOT EXISTS
  //     对已存在的表**完全不执行**，光改建表语句等于只给新库建了列）。
  //     这是 `shapefiles.city` 那个事故的翻版：当时代码没建、现网手工补的列，
  //     结果新库/灾备一选城市就 500（详见记忆附录 §6.129）。
  try { db.run(`ALTER TABLE store_candidates ADD COLUMN store_code TEXT`) } catch (e) { /* 列已存在 */ }
  // 关联查询按 (user_id, store_code)；⚠️ 非唯一索引 —— 历史数据里同一门店可能已经存在多条推进记录，
  // 建唯一索引会让启动直接失败（宁可关联时贪心分配，也不能让服务起不来）
  try { db.run(`CREATE INDEX IF NOT EXISTS idx_cand_user_code ON store_candidates(user_id, store_code)`) } catch (e) { /* 索引已存在 */ }

  // 推进流水：一条 = 一次「谁在什么时候把状态从哪改到哪 + 一句说明」
  // 🔴 备注**只追加不改写**（⛔ 不做可编辑的备注框：选址推进过程要能回溯，改了就失真）
  db.run(`
    CREATE TABLE IF NOT EXISTS candidate_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,              -- 写下这条的人
      from_stage TEXT DEFAULT '',            -- 流转前阶段（纯备注时为空）
      to_stage TEXT DEFAULT '',              -- 流转后阶段（纯备注时为空）
      note TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (candidate_id) REFERENCES store_candidates(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_cand_note_cand ON candidate_notes(candidate_id, created_at)`)

  // ===== 立项报告分享链接（v1.13.392）=====
  // 业主 2026-11-20 拍板：先出链接，再邮件把链接发出去（⛔ 不做 PDF 附件）。
  // 🔴 **存快照，不存引用**：`snapshot_json` 是发出去那一刻纸面上的完整内容
  //    （含联通人口块、商圈画像、facts、口径页脚）。理由：
  //    ① 同事/领导看到的内容必须与作者发出时**完全一致**，不能被后续编辑悄悄改掉；
  //    ② 匿名访客没有取数权限，也负担不起现场重建（商圈 + 联通人口都是付费/受权数据）；
  //    ③ 候选点位被删、人口配额耗尽、联通接口故障，都不该让已发出的链接变成空白。
  // ⚠️ 每个点位**最多保留一条有效分享**：再次分享时覆盖同一条快照并顺延有效期
  //    （业主选的「快照为主，可切最新」——更新靠作者重新分享覆盖，不靠匿名页现场重算）。
  // 🔴 `token` 是 24 字节随机数的 hex（48 字符），**不是**可推导的签名
  //    ⇒ 与 purchase 的 HMAC token 不同，泄露一个推不出别的；代价是必须本表可查、可撤销。
  // 🔴 撤销走 `revoked_at` 软删（⛔ 硬删）：事后要能回答「这条链接谁在什么时候撤的」。
  db.run(`
    CREATE TABLE IF NOT EXISTS report_shares (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL,                   -- 48 位随机 hex，公开页凭此免登录读取
      user_id INTEGER NOT NULL,              -- 发起人（只能看/撤/改自己的）
      candidate_id INTEGER,                  -- 源候选点位；点位被删也留着，快照仍可看
      title TEXT DEFAULT '',                 -- 报告抬头（点位名），列表与邮件标题用
      snapshot_json TEXT NOT NULL,           -- 报告 model 的 JSON 快照（🔴 唯一内容来源）
      map_img TEXT,                          -- 位置示意图 dataURL(JPEG)，可空
      ai_text TEXT DEFAULT '',               -- AI 建议正文，可空
      author_name TEXT DEFAULT '',           -- 发起人显示名（冻结，不随改名变）
      expires_at DATETIME NOT NULL,          -- 有效期（默认 30 天）
      revoked_at DATETIME,                   -- 撤销时间；非空即失效
      view_count INTEGER DEFAULT 0,
      last_viewed_at DATETIME,
      emailed_at DATETIME,                   -- 最近一次邮件发出的时间（留痕用）
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  // token 全表唯一：公开页按 token 单条命中
  db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_share_token ON report_shares(token)`)
  // 弹窗按「本人 + 点位」取当前有效分享
  db.run(`CREATE INDEX IF NOT EXISTS idx_share_user_cand ON report_shares(user_id, candidate_id, updated_at DESC)`)

  // ── v1.13.538：我的叠加图（用户自上传热力图/截图 + 配准；仅本人可见）──────
  // 幂等零迁移：CREATE TABLE IF NOT EXISTS —— 生产重启即建表。
  // 🔴 图片落盘在 backend/data/map-overlays/（不进 nginx /uploads/ 公开目录），
  //    只能经 GET /api/map-overlays/:id/image 鉴权+归属后读取（见 routes/mapOverlays.js 头注释）。
  // bounds 为 GCJ-02 的 north/south/east/west；四项全 NULL ＝ 未配准（前端不渲染）。
  db.run(`
    CREATE TABLE IF NOT EXISTS map_overlays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      file_key TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT 'image/png',
      opacity REAL NOT NULL DEFAULT 0.85,
      visible INTEGER NOT NULL DEFAULT 1,
      north REAL,
      south REAL,
      east REAL,
      west REAL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `)
  db.run(`CREATE INDEX IF NOT EXISTS idx_map_overlays_user ON map_overlays(user_id, id DESC)`)

  // ── v1.13.544：平台热力图层（替代「我的叠加图」用户自上传）──────────────────
  // 一份平台托管资产：admin 用导入脚本上传整城拼好的图（每城一行，重导覆盖＝只留最新一期），
  // 仅 Zensho 集团（泉膳中国 owner+成员）可读，admin 可预览；旧 map_overlays 表保留但不再写入。
  // 🔴 文件落 backend/data/heatmaps/（不进 nginx /uploads/ 公开目录），读图必走鉴权接口。
  // bounds 为 GCJ-02 的 north/south/east/west（系统底图是高德 GCJ-02）。
  db.run(`
    CREATE TABLE IF NOT EXISTS heatmap_layers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      city_name TEXT NOT NULL,
      province TEXT NOT NULL DEFAULT '',
      period TEXT NOT NULL DEFAULT '',
      file_key TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT 'image/webp',
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      bytes INTEGER NOT NULL DEFAULT 0,
      cols INTEGER NOT NULL DEFAULT 1,
      rows INTEGER NOT NULL DEFAULT 1,
      tile_count INTEGER NOT NULL DEFAULT 1,
      north REAL NOT NULL,
      south REAL NOT NULL,
      east REAL NOT NULL,
      west REAL NOT NULL,
      opacity REAL NOT NULL DEFAULT 0.85,
      visible INTEGER NOT NULL DEFAULT 1,
      meta_json TEXT NOT NULL DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)
  // 一城一行：重新导入即覆盖（只留最新一期）
  db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_heatmap_layers_city ON heatmap_layers(city_name)`)

  // ── v1.13.463：smartsteps_cache 加归属列（必须在任何读取缓存之前完成）──
  migrateSmartstepsCacheOwner()

  // 保存数据库
  saveDatabase()

  console.log('数据库初始化完成')
}

export function saveDatabase() {
  if (db) {
    // 诊断开关（v1.13.142）：R4B_TRACE_SAVE=1 时打印每次整库落盘的调用栈。
    // 用于定位「一次请求触发几次全库写盘」——本库 166MB，写放大会直接推高
    // 高阶内存分配，是内核 kcompactd 卡死/整机冻结的触发器。关闭时零开销。
    if (process.env.R4B_TRACE_SAVE) {
      const st = new Error().stack.split('\n').slice(2, 6).map(s => s.trim().replace(/^at /, '')).join('  ←  ')
      console.error('[SAVE-TRACE]', st)
    }
    const data = db.export()
    // R4B_DB_PATH 指向不存在目录时兜底创建（S4 测试用临时库路径）
    const dir = dirname(dbPath)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

    // ── v1.13.142 两项硬化 ────────────────────────────────────────────────
    // ① 零拷贝：原实现 `Buffer.from(data)` 会把整库再复制一份。实测 166MB 库
    //    每次多分配 166MB（process.memoryUsage().external +166MB），而
    //    `Buffer.from(ab, off, len)` 是视图、不复制（实测 +0MB）。
    //    本机（2C/1.6G）上这种反复的大额高阶分配会触发内核 proactive
    //    compaction，已多次导致 kcompactd0 进入 D 状态 240s+ ⇒ 整机冻结、
    //    连 sshd/nginx 都无法完成握手，只能硬重启。砍掉这次拷贝等于砍掉
    //    一半的高阶分配压力。
    // ② 原子写：原实现 `writeFileSync(dbPath, ...)` 直接覆盖生产库文件，
    //    写到一半被中断（OOM/强杀/断电）会留下截断的库。改为先写同目录
    //    临时文件 → fsync → rename（同一文件系统内 rename 是原子操作），
    //    任何时刻 dbPath 要么是旧版本、要么是新版本，不存在中间态。
    const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    const tmpPath = dbPath + '.tmp'
    const fd = fs.openSync(tmpPath, 'w')
    try {
      // writeSync 可能短写（信号中断/磁盘将满），必须循环写满
      let written = 0
      while (written < view.length) {
        written += fs.writeSync(fd, view, written, view.length - written)
      }
      fs.fsyncSync(fd)   // 落盘后再 rename，避免 rename 先于数据落盘导致空库
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmpPath, dbPath)
  }
}

export function getDb() {
  return {
    // 执行查询并返回结果
    exec: (sql) => {
      return db.exec(sql)
    },
    
    // 执行SQL但不触发磁盘保存（用于批量操作）
    execNoSave: (sql) => {
      return db.exec(sql)
    },
    
    // 强制保存到磁盘
    saveNow: () => {
      saveDatabase()
    },

    // ===== 事务原语（方案A v1.13.86 / per-request 化 v1.13.106）=====
    // 用法：beginTx() → 若干 prepare().run() → commitTx() / rollbackTx()
    // 事务期间 run() 不逐次写盘，结束时统一 saveDatabase()，保证原子持久化
    // 事务标志存于 per-request ALS store（无请求上下文时回退模块级标志）
    beginTx: () => {
      db.exec('BEGIN TRANSACTION')
      setTxFlag(true)
    },
    commitTx: () => {
      db.exec('COMMIT')
      setTxFlag(false)
      try { saveDatabase() } catch (err) { console.error('事务提交后写盘失败(内存已生效):', err) }
    },
    rollbackTx: () => {
      try { db.exec('ROLLBACK') } catch (err) { console.error('事务回滚执行失败:', err) }
      setTxFlag(false)
      try { saveDatabase() } catch (err) { console.error('事务回滚后写盘失败(磁盘可能残留未提交脏页，建议重启后校验):', err) }
    },
    
    // 执行单行查询
    prepare: (sql) => ({
      get: (...params) => {
        const stmt = db.prepare(sql)
        stmt.bind(params)
        if (stmt.step()) {
          const row = stmt.getAsObject()
          stmt.free()
          return row
        }
        stmt.free()
        return undefined
      },
      
      // 执行插入/更新/删除
      run: (...params) => {
        db.run(sql, params)
        // 注意：必须在 saveDatabase() 前取 last_insert_rowid —— sql.js 的 db.export()
        // 会重置连接上的 last_insert_rowid() 为 0（实测 insert 后=658 → export 后=0），
        // 曾导致 register / competitors POST 响应丢失新行 id（响应只含 message）。
        const rowid = db.exec("SELECT last_insert_rowid()")[0]?.values[0][0] || 0
        const affected = db.getRowsModified()
        if (!getTxFlag()) saveDatabase()
        return {
          lastInsertRowid: rowid,
          changes: affected
        }
      },
      
      // 获取所有行
      all: (...params) => {
        const stmt = db.prepare(sql)
        stmt.bind(params)
        const results = []
        while (stmt.step()) {
          results.push(stmt.getAsObject())
        }
        stmt.free()
        return results
      }
    })
  }
}

// 初始化数据库
await initDatabase()
