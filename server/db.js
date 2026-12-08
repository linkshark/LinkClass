import Database from 'better-sqlite3'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { mkdirSync } from 'fs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// 数据库路径：支持 DB_PATH 环境变量（部署时挂 /data 卷），默认 server/pet-garden.db
const dbPath = process.env.DB_PATH || join(__dirname, 'pet-garden.db')
// 确保目录存在（DB_PATH 指向新挂载卷时）
mkdirSync(dirname(dbPath), { recursive: true })
export const db = new Database(dbPath)

// 初始化数据库表
export function initDb() {
  db.exec(`
    -- 用户表
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      is_guest INTEGER DEFAULT 0,
      created_at INTEGER
    );

    -- 班级表
    CREATE TABLE IF NOT EXISTS classes (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT NOT NULL,
      created_at INTEGER,
      updated_at INTEGER
    );

    -- 学生表
    CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      name TEXT NOT NULL,
      student_no TEXT,
      total_points INTEGER DEFAULT 0,
      pet_type TEXT,
      pet_level INTEGER DEFAULT 1,
      pet_exp INTEGER DEFAULT 0,
      created_at INTEGER,
      FOREIGN KEY (class_id) REFERENCES classes(id)
    );

    -- 徽章表
    CREATE TABLE IF NOT EXISTS badges (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      pet_type TEXT NOT NULL,
      earned_at INTEGER,
      FOREIGN KEY (student_id) REFERENCES students(id)
    );

    -- 家长分享链接（只读、可撤销、可过期）：token 直接暴露给家长，不含任何账号信息
    CREATE TABLE IF NOT EXISTS share_links (
      token TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      class_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked INTEGER DEFAULT 0,
      FOREIGN KEY (student_id) REFERENCES students(id)
    );
    CREATE INDEX IF NOT EXISTS idx_share_student ON share_links(student_id);

    -- 考勤/请假（2026-12-07 班务层 v2）
    CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      date TEXT NOT NULL,              -- YYYY-MM-DD（本地日）
      status TEXT NOT NULL,            -- present / late / leave / absent
      note TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      UNIQUE(class_id, student_id, date)
    );
    CREATE INDEX IF NOT EXISTS idx_att_class_date ON attendance_records(class_id, date);

    -- 评语模板与已生成评语
    CREATE TABLE IF NOT EXISTS comment_templates (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      category TEXT NOT NULL,          -- 学习 / 行为 / 性格 / 综合
      content TEXT NOT NULL,
      created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS comment_records (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      period TEXT NOT NULL,            -- 学期 / 期末 / 自定义
      content TEXT NOT NULL,
      created_at INTEGER
    );

    -- 学期归档（快照 JSON）
    CREATE TABLE IF NOT EXISTS term_archives (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      name TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at INTEGER
    );

    -- 班级记事/工作留痕
    CREATE TABLE IF NOT EXISTS class_notes (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      type TEXT NOT NULL,              -- 班会 / 家访 / 安全教育 / 活动 / 其它
      title TEXT NOT NULL,
      content TEXT,
      date TEXT NOT NULL,              -- YYYY-MM-DD
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_notes_class_date ON class_notes(class_id, date);

    -- 使用行为自检（前端上报的埋点：错误/慢请求/WS重连/功能使用）
    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      ts INTEGER NOT NULL,
      session_id TEXT,
      type TEXT NOT NULL,          -- error / api_slow / ws / action / perf
      name TEXT NOT NULL,
      value TEXT,                  -- 附加信息（JSON 字符串，截断后存储）
      ua TEXT,
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_events(ts);
    CREATE INDEX IF NOT EXISTS idx_usage_type ON usage_events(type, name);

    -- 学生档案主数据（2026-12-07 学生档案与全息视图）
    -- 红绿灯设计：health_flag/psych_flag 只存 0/1 开关，不存诊断内容
    CREATE TABLE IF NOT EXISTS student_profiles (
      id             TEXT PRIMARY KEY,
      student_id     TEXT NOT NULL UNIQUE,
      gender         TEXT,
      birth_date     TEXT,
      nickname       TEXT,
      strengths      TEXT,
      interests      TEXT,
      seat_note      TEXT,
      family_note    TEXT,
      health_flag    INTEGER DEFAULT 0,
      psych_flag     INTEGER DEFAULT 0,
      parent_contact TEXT,
      notes          TEXT,
      updated_at     INTEGER,
      FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
    );

    -- 教师观察速记（档案的喂料口，带五维归属）
    CREATE TABLE IF NOT EXISTS observations (
      id         TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      class_id   TEXT NOT NULL,
      dimension  TEXT NOT NULL,     -- moral|academic|physical|aesthetic|labor
      tag        TEXT,
      content    TEXT NOT NULL,
      valence    INTEGER NOT NULL DEFAULT 0,  -- 1 积极 / 0 中性 / -1 需关注
      source     TEXT DEFAULT 'teacher',      -- teacher|screen
      created_at INTEGER,
      FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_obs_student ON observations(student_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_obs_class ON observations(class_id, created_at);

    -- 评价规则 category → 五维映射
    CREATE TABLE IF NOT EXISTS dimension_mapping (
      category  TEXT PRIMARY KEY,
      dimension TEXT NOT NULL,
      weight    INTEGER DEFAULT 1
    );

    -- AI 画像留痕（教师确认后才写入）
    CREATE TABLE IF NOT EXISTS ai_reports (
      id         TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      class_id   TEXT NOT NULL,
      kind       TEXT NOT NULL,      -- profile|suggestion
      content    TEXT NOT NULL,
      facts_json TEXT,
      model      TEXT,
      created_at INTEGER,
      FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ai_student ON ai_reports(student_id, created_at);

    -- ===== 2026-12-07 平台化：撤销中心 / 沟通台账 / 奖励兑换 / 班委职责 / AI 任务 =====

    -- 操作日志（撤销中心 + 回收站）
    CREATE TABLE IF NOT EXISTS undo_log (
      id TEXT PRIMARY KEY,
      class_id TEXT,
      user_id TEXT,
      actor TEXT,                -- 操作人（子账号时记录实际老师）
      action TEXT NOT NULL,      -- create|update|delete|score|clear|import|restore
      entity TEXT NOT NULL,      -- student|class|evaluation|observation|comms|reward|position
      entity_id TEXT,
      before_json TEXT,
      after_json TEXT,
      created_at INTEGER,
      undone INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_undo_class ON undo_log(class_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_undo_entity ON undo_log(entity, entity_id);

    -- 家校沟通台账
    CREATE TABLE IF NOT EXISTS comms (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      student_id TEXT,
      channel TEXT NOT NULL,     -- wechat|phone|meeting|visit|note
      topic TEXT NOT NULL,
      summary TEXT,
      follow_up TEXT,
      next_at INTEGER,
      status TEXT DEFAULT 'open',-- open|done
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_comms_class ON comms(class_id, created_at);

    -- 奖励兑换商城
    CREATE TABLE IF NOT EXISTS rewards (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      name TEXT NOT NULL,
      cost INTEGER NOT NULL DEFAULT 10,
      stock INTEGER DEFAULT -1,   -- -1 不限
      enabled INTEGER DEFAULT 1,
      description TEXT,
      icon TEXT,
      created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS redemptions (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      reward_id TEXT NOT NULL,
      cost INTEGER NOT NULL,
      status TEXT DEFAULT 'pending', -- pending|done|revoked
      note TEXT,
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_redeem_class ON redemptions(class_id, created_at);

    -- 班委 / 职责（一个学生可多个岗位）
    CREATE TABLE IF NOT EXISTS student_positions (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      position TEXT NOT NULL,     -- 班长/学习委员/组长…
      duty TEXT,                  -- 具体职责说明
      start_date TEXT,
      end_date TEXT,
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_pos_student ON student_positions(student_id);
    CREATE INDEX IF NOT EXISTS idx_pos_class ON student_positions(class_id);

    -- 子账号（多教师协同）：登录后映射到主账号，权责分离
    CREATE TABLE IF NOT EXISTS sub_accounts (
      id TEXT PRIMARY KEY,
      parent_user_id TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT,
      role TEXT DEFAULT 'editor',  -- editor|viewer
      created_at INTEGER
    );

    -- AI 批量任务（评语/速记结果暂存）
    CREATE TABLE IF NOT EXISTS ai_jobs (
      id TEXT PRIMARY KEY,
      class_id TEXT,
      kind TEXT NOT NULL,          -- comments|nl_capture
      status TEXT DEFAULT 'pending',
      payload_json TEXT,
      result_json TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );

    -- 班级噪音事件（只记录音量统计，不含任何音频数据）
    CREATE TABLE IF NOT EXISTS noise_events (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      duration_ms INTEGER DEFAULT 0,
      max_level INTEGER DEFAULT 0,     -- 0-100
      avg_level INTEGER DEFAULT 0,
      threshold INTEGER DEFAULT 0,
      source TEXT DEFAULT 'screen',    -- screen|admin|challenge
      note TEXT,
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_noise_class ON noise_events(class_id, started_at);

    -- 安静挑战记录
    CREATE TABLE IF NOT EXISTS quiet_challenges (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      target_seconds INTEGER NOT NULL,
      over_count INTEGER DEFAULT 0,    -- 超标次数
      max_level INTEGER DEFAULT 0,
      status TEXT DEFAULT 'running',   -- running|done|cancelled
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_quiet_class ON quiet_challenges(class_id, started_at);

    -- 班级集体荣誉（安静挑战达成等，老师确认后记录，不做自动加分）
    CREATE TABLE IF NOT EXISTS class_achievements (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'honor',   -- honor|quiet|activity
      title TEXT NOT NULL,
      note TEXT,
      achieved_at INTEGER NOT NULL,
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_ach_class ON class_achievements(class_id, achieved_at);

    -- 邮箱验证码（注册 / 找回密码）
    CREATE TABLE IF NOT EXISTS email_codes (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      purpose TEXT NOT NULL,          -- register | reset
      expires_at INTEGER NOT NULL,
      attempts INTEGER DEFAULT 0,
      used INTEGER DEFAULT 0,
      created_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_email_codes ON email_codes(email, purpose, created_at);

    -- 配置表（key-value，存等级配置等）
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- 评价规则表
    CREATE TABLE IF NOT EXISTS evaluation_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      points INTEGER NOT NULL,
      category TEXT NOT NULL,
      is_custom INTEGER DEFAULT 0,
      created_at INTEGER
    );

    -- 评价记录表
    CREATE TABLE IF NOT EXISTS evaluation_records (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      points INTEGER NOT NULL,
      reason TEXT NOT NULL,
      category TEXT NOT NULL,
      timestamp INTEGER,
      FOREIGN KEY (class_id) REFERENCES classes(id),
      FOREIGN KEY (student_id) REFERENCES students(id)
    );

    -- 班务层：小组（域 1）—— 只新增，不动任何现有表
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      name TEXT NOT NULL,
      color TEXT,
      created_at INTEGER,
      FOREIGN KEY (class_id) REFERENCES classes(id)
    );
    CREATE INDEX IF NOT EXISTS idx_groups_class ON groups(class_id);

    -- 小组成员（多对多；student_id 引用学生，删学生/删班都要先清）
    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      PRIMARY KEY (group_id, student_id),
      FOREIGN KEY (group_id) REFERENCES groups(id),
      FOREIGN KEY (student_id) REFERENCES students(id)
    );
    -- 主键已覆盖 group_id 前缀查询；按学生反查（删学生级联）需要单独索引
    CREATE INDEX IF NOT EXISTS idx_group_members_student ON group_members(student_id);

    -- 座位表（域 2）：一个班一份，class_id UNIQUE
    CREATE TABLE IF NOT EXISTS seat_layouts (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL UNIQUE,
      rows INTEGER,
      cols INTEGER,
      seats_json TEXT,
      updated_at INTEGER,
      FOREIGN KEY (class_id) REFERENCES classes(id)
    );

    -- 值日方案（域 3）：一个班一份，class_id UNIQUE
    CREATE TABLE IF NOT EXISTS duty_plans (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL UNIQUE,
      groups_json TEXT,
      start_date INTEGER,
      rotate_days INTEGER,
      updated_at INTEGER,
      FOREIGN KEY (class_id) REFERENCES classes(id)
    );

    -- 插入默认评价规则
    INSERT OR IGNORE INTO evaluation_rules (id, name, points, category, is_custom, created_at) VALUES
      ('rule_1', '课堂积极发言', 2, '学习', 0, 1704067200000),
      ('rule_2', '作业完成优秀', 3, '学习', 0, 1704067200000),
      ('rule_3', '帮助同学', 2, '行为', 0, 1704067200000),
      ('rule_4', '遵守纪律', 1, '行为', 0, 1704067200000),
      ('rule_5', '迟到', -1, '行为', 0, 1704067200000),
      ('rule_6', '未完成作业', -2, '学习', 0, 1704067200000),
      ('rule_7', '课堂捣乱', -3, '行为', 0, 1704067200000),
      ('rule_8', '主动打扫卫生', 2, '健康', 0, 1704067200000),
      ('rule_9', '坚持运动', 2, '健康', 0, 1704067200000),
      ('rule_10', '不讲卫生', -1, '健康', 0, 1704067200000);
  `)

  // 默认五维映射（评价规则 category → 政策五维）
  db.exec(`
    INSERT OR IGNORE INTO dimension_mapping (category, dimension, weight) VALUES
      ('学习', 'academic', 1),
      ('行为', 'moral', 1),
      ('纪律', 'moral', 1),
      ('互助', 'moral', 1),
      ('品德', 'moral', 1),
      ('劳动', 'labor', 1),
      ('卫生', 'labor', 1),
      ('文艺', 'aesthetic', 1),
      ('艺术', 'aesthetic', 1),
      ('体育', 'physical', 1),
      ('健康', 'physical', 1);
  `)

  // ---- 增量迁移（幂等，2026-12-07 安全整改）----
  const hasColumn = (table, column) => {
    try {
      return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)
    } catch {
      return false
    }
  }

  // 规则归属：内置规则 user_id 为 NULL（全局）；自定义规则归属创建者
  if (!hasColumn('evaluation_rules', 'user_id')) {
    db.exec('ALTER TABLE evaluation_rules ADD COLUMN user_id TEXT')
    // 历史自定义规则归到 guest（此前只有教师/游客在用），避免升级后规则"消失"
    try {
      const guest = db.prepare("SELECT id FROM users WHERE username = 'guest'").get()
      if (guest) {
        db.prepare('UPDATE evaluation_rules SET user_id = ? WHERE is_custom = 1 AND user_id IS NULL').run(guest.id)
      }
    } catch { /* 忽略 */ }
  }

  // 用户体系：邮箱 / 管理员 / 邮箱已验证（2026-12-08 开放注册 + 找回密码 + 多用户）
  const addUserCol = (col, ddl) => {
    if (!hasColumn('users', col)) {
      try { db.exec(`ALTER TABLE users ADD COLUMN ${ddl}`) } catch { /* 忽略 */ }
    }
  }
  addUserCol('email', 'email TEXT')
  addUserCol('is_admin', 'is_admin INTEGER DEFAULT 0')
  addUserCol('email_verified', 'email_verified INTEGER DEFAULT 0')
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL') } catch { /* 忽略 */ }

  // 学生画像扩展字段（2026-12-07）：性格特点 / 一句话点评，老师手填，AI 分析与全息视图会参考
  if (!hasColumn('student_profiles', 'personality')) {
    db.exec('ALTER TABLE student_profiles ADD COLUMN personality TEXT')
  }
  if (!hasColumn('student_profiles', 'one_liner')) {
    db.exec('ALTER TABLE student_profiles ADD COLUMN one_liner TEXT')
  }

  // 演示/测试学生标记：用字段隔离，取代前端硬编码 /^测试/ 过滤
  if (!hasColumn('students', 'is_demo')) {
    db.exec('ALTER TABLE students ADD COLUMN is_demo INTEGER DEFAULT 0')
    try {
      db.prepare("UPDATE students SET is_demo = 1 WHERE name LIKE '测试%'").run()
    } catch { /* 忽略 */ }
  }
}
