// @vitest-environment node
// 学生档案 / 观察 / 五维 / 时间线 / 预警 / AI 画像 单测
// 参考 cleanup.test.js：DB_PATH 必须在 db.js 模块加载前设置 → 顶层 await import
// 环境用 node：happy-dom（默认）的 fetch 会做 CORS 校验，打不通本地临时端口
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { unlinkSync } from 'node:fs'
import express from 'express'

const TMP_DB = `/tmp/classanimal-profile-test-${Date.now()}.db`
process.env.DB_PATH = TMP_DB
// AI 默认不联网：确保测试环境走本地画像分支
delete process.env.AI_API_KEY
delete process.env.AI_BASE_URL
delete process.env.AI_MODEL

const { initDb, db } = await import('./db.js')
const { default: profileRouter } = await import('./routes/profile.js')
const { generateToken } = await import('./utils/token.js')
const { deleteStudentCascade } = await import('./utils/cleanup.js')

const DAY = 24 * 60 * 60 * 1000

// 日期必须相对"今天"生成：写死日期会随时间移出"近 7 天"窗口，导致用例隔几天就失败
// （2026-12-09 由 codex 分支的建议文档指出）
function daysAgoStr(n) {
  const d = new Date(Date.now() - n * DAY)
  const pad = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const T1 = generateToken('u1')
const T2 = generateToken('u2')
let server = null
let base = ''

function addStudent(id, classId, name, extra = {}) {
  const now = Date.now()
  db.prepare(`
    INSERT INTO students (id, class_id, name, student_no, total_points, pet_type, pet_level, pet_exp, created_at, is_demo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, classId, name, extra.studentNo ?? id, extra.totalPoints ?? 0,
    extra.petType ?? 'shiba', extra.petLevel ?? 1, extra.petExp ?? 0, now, extra.isDemo ?? 0
  )
}

function addEval(id, classId, studentId, points, category, ts) {
  db.prepare(`
    INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, classId, studentId, points, `${category}记录`, category, ts)
}

function addObs(id, classId, studentId, dimension, content, valence, ts) {
  db.prepare(`
    INSERT INTO observations (id, student_id, class_id, dimension, tag, content, valence, source, created_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?, 'teacher', ?)
  `).run(id, studentId, classId, dimension, content, valence, ts)
}

async function api(path, { method = 'GET', token = T1, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  let json = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { status: res.status, body: json }
}

beforeAll(async () => {
  initDb()
  const now = Date.now()

  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, 0, ?)')
    .run('u1', 'teacher1', '', now)
  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, 0, ?)')
    .run('u2', 'teacher2', '', now)
  db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run('c1', 'u1', '一班', now, now)
  db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run('c2', 'u2', '二班', now, now)

  // ---- 维度覆盖学生：让"学习"维度在班里有 ≥30% 的人在记录，
  //      这样 sug1 的 dimension_missing 才会被判定为"个人缺口"而非"班级采集缺口" ----
  addStudent('cov1', 'c1', '覆盖生一')
  addStudent('cov2', 'c1', '覆盖生二')
  addEval('cov_e1', 'c1', 'cov1', 2, '学习', now - 5000)
  addEval('cov_e2', 'c1', 'cov1', 2, '学习', now - 5100)
  addEval('cov_e3', 'c1', 'cov2', 2, '学习', now - 5200)
  addEval('cov_e4', 'c1', 'cov2', 2, '学习', now - 5300)

  // ---- 时间线专用学生 ----
  addStudent('tl1', 'c1', '时间线生', { petExp: 120 })
  addEval('tl_e1', 'c1', 'tl1', 2, '学习', now - 1000)
  addEval('tl_e2', 'c1', 'tl1', -1, '行为', now - 2000)
  // present 不计入时间线；late / absent 计入
  db.prepare(`
    INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('tl_a_present', 'c1', 'tl1', daysAgoStr(3), 'present', null, now - 3000, now)
  db.prepare(`
    INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('tl_a_late', 'c1', 'tl1', daysAgoStr(2), 'late', '下雨迟到', now - 4000, now)
  db.prepare(`
    INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('tl_a_absent', 'c1', 'tl1', daysAgoStr(1), 'absent', '家长请假未回', now - 5000, now)
  db.prepare(`
    INSERT INTO comment_records (id, class_id, student_id, period, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('tl_c1', 'c1', 'tl1', '期末', '本学期进步明显，乐于帮助同学。'.repeat(5), now - 6000)
  db.prepare(`
    INSERT INTO class_notes (id, class_id, type, title, content, date, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('tl_n1', 'c1', '班会', '时间线生 课堂发言', '记录内容', daysAgoStr(2), now - 7000)
  db.prepare(`
    INSERT INTO class_notes (id, class_id, type, title, content, date, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('tl_n2', 'c1', '活动', '全班大扫除', '与个人无关', daysAgoStr(2), now - 7500)
  db.prepare('INSERT INTO badges (id, student_id, pet_type, earned_at) VALUES (?, ?, ?, ?)')
    .run('tl_b1', 'tl1', 'shiba', now - 8000)
  addObs('tl_o1', 'c1', 'tl1', 'moral', '主动帮同学捡起铅笔', 1, now - 9000)

  // ---- 五维测试学生：先只有 1 条，再加到 3 条 ----
  addStudent('dim1', 'c1', '五维生')
  addEval('dim_e1', 'c1', 'dim1', 3, '学习', now - 1000)

  // ---- 观察 CRUD 学生 ----
  addStudent('obs1', 'c1', '观察生')

  // ---- 级联删除学生 ----
  addStudent('del1', 'c1', '待删生')
  db.prepare(`
    INSERT INTO student_profiles (id, student_id, gender, nickname, updated_at)
    VALUES (?, ?, 'M', '小删', ?)
  `).run('del_p1', 'del1', now)
  addObs('del_o1', 'c1', 'del1', 'labor', '值日认真', 1, now)
  db.prepare(`
    INSERT INTO ai_reports (id, student_id, class_id, kind, content, facts_json, model, created_at)
    VALUES (?, ?, ?, 'profile', '本地画像', '[]', 'local', ?)
  `).run('del_ai1', 'del1', 'c1', now)

  // ---- 档案 PUT 学生 ----
  addStudent('prof1', 'c1', '档案生')

  // ---- 预警学生：近 7 天缺勤 3 次 ----
  addStudent('warn1', 'c1', '预警生')
  for (let i = 0; i < 3; i++) {
    db.prepare(`
      INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'absent', NULL, ?, ?)
    `).run(`warn_a_${i}`, 'c1', 'warn1', daysAgoStr(i), now - i * 1000, now)
  }
  // 演示学生也要有缺勤，但必须被预警排除
  addStudent('demo1', 'c1', '测试演示生', { isDemo: 1 })
  for (let i = 0; i < 3; i++) {
    db.prepare(`
      INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'absent', NULL, ?, ?)
    `).run(`demo_a_${i}`, 'c1', 'demo1', daysAgoStr(i), now - i * 1000, now)
  }

  // ---- AI 学生：档案里塞满敏感字段，验证不会被带出去 ----
  addStudent('ai1', 'c1', 'AI学生')
  addEval('ai_e1', 'c1', 'ai1', 3, '学习', now - 1000)
  addEval('ai_e2', 'c1', 'ai1', 2, '健康', now - 2000)
  addObs('ai_o1', 'c1', 'ai1', 'academic', '课堂上主动举手回答问题', 1, now - 3000)
  db.prepare(`
    INSERT INTO student_profiles
      (id, student_id, gender, birth_date, nickname, strengths, interests, seat_note,
       family_note, health_flag, psych_flag, parent_contact, notes, updated_at)
    VALUES (?, ?, 'F', '2015-03-04', '小A', '表达清晰', '阅读与朗诵', '前排',
            '家长电话13800000000，家庭情况复杂', 1, 1, '13800000000', '需要多鼓励', ?)
  `).run('ai_p1', 'ai1', now)

  // ---- 建议学生：没有任何记录 → 弱项维度最多 ----
  addStudent('sug1', 'c1', '建议生')

  const app = express()
  app.use(express.json())
  app.use('/api', profileRouter)
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${server.address().port}/api`
})

afterAll(() => {
  if (server) server.close()
  try {
    db.close()
  } catch { /* ignore */ }
  try {
    unlinkSync(TMP_DB)
  } catch { /* ignore */ }
})

// ---------------------------------------------------------------------------
// ① 时间线事件数与源表一致
// ---------------------------------------------------------------------------
describe('时间线', () => {
  it('全量事件数与源表一致（present 不计入，note 按姓名过滤）', async () => {
    const { status, body } = await api('/students/tl1/timeline')
    expect(status).toBe(200)
    // eval 2 + attend 2(late/absent) + comment 1 + note 1(姓名命中) + badge 1 + obs 1
    expect(body.total).toBe(8)
    expect(body.items).toHaveLength(8)
    expect(body.page).toBe(1)
    expect(body.pageSize).toBe(30)
    expect(body.hasMore).toBe(false)
    // 统一 ts 倒序
    const tss = body.items.map((i) => i.ts)
    expect(tss).toEqual([...tss].sort((a, b) => b - a))
  })

  it('各来源 kind 与源表条数一致', async () => {
    const expectCount = async (kinds, total) => {
      const { body } = await api(`/students/tl1/timeline?kinds=${kinds}`)
      expect(body.total).toBe(total)
    }
    await expectCount('eval', 2)
    await expectCount('attend', 2)
    await expectCount('comment', 1)
    await expectCount('note', 1)
    await expectCount('badge', 1)
    await expectCount('obs', 1)
    await expectCount('eval,comment', 3)
  })

  it('eval/attend/badge/comment 字段映射正确', async () => {
    const { body: evalBody } = await api('/students/tl1/timeline?kinds=eval')
    const evalItem = evalBody.items.find((i) => i.kind === 'eval' && i.valence === 1)
    expect(evalItem.detail).toBe('+2 学习')
    expect(evalItem.icon).toBe('star')

    const { body: attendBody } = await api('/students/tl1/timeline?kinds=attend')
    expect(attendBody.items.map((i) => i.title).sort()).toEqual(expect.arrayContaining(['迟到', '缺勤']))
    expect(attendBody.items).toHaveLength(2)

    const { body: badgeBody } = await api('/students/tl1/timeline?kinds=badge')
    expect(badgeBody.items[0].title).toBe('获得毕业徽章')
    expect(badgeBody.items[0].detail).toBe('柴犬')

    const { body: commentBody } = await api('/students/tl1/timeline?kinds=comment')
    expect(commentBody.items[0].title).toBe('评语·期末')
    expect(commentBody.items[0].detail.length).toBeLessThanOrEqual(80)

    const { body: noteBody } = await api('/students/tl1/timeline?kinds=note')
    expect(noteBody.items[0].title).toBe('班会')
    expect(noteBody.items[0].detail).toBe('时间线生 课堂发言')
  })

  it('valence 过滤与分页正确', async () => {
    const { body: v1 } = await api('/students/tl1/timeline?kinds=obs&valence=1')
    expect(v1.total).toBe(1)
    const { body: vneg } = await api('/students/tl1/timeline?kinds=attend&valence=-1')
    expect(vneg.total).toBe(1)
    expect(vneg.items[0].title).toBe('缺勤')

    const { body: p1 } = await api('/students/tl1/timeline?page=1&pageSize=3')
    expect(p1.items).toHaveLength(3)
    expect(p1.hasMore).toBe(true)
    const { body: p3 } = await api('/students/tl1/timeline?page=3&pageSize=3')
    expect(p3.items).toHaveLength(2)
    expect(p3.hasMore).toBe(false)

    const { status, body: bad } = await api('/students/tl1/timeline?pageSize=999')
    expect(status).toBe(200)
    expect(bad.pageSize).toBe(100)
  })
})

// ---------------------------------------------------------------------------
// ② 五维 hasData 判定
// ---------------------------------------------------------------------------
describe('五维雷达', () => {
  it('记录 <2 条时 hasData=false、score=0', async () => {
    const { status, body } = await api('/students/dim1/dimensions')
    expect(status).toBe(200)
    expect(body.days).toBe(90)
    expect(body.dimensions.academic.count).toBe(1)
    expect(body.dimensions.academic.hasData).toBe(false)
    expect(body.dimensions.academic.score).toBe(0)
    expect(body.dimensions.moral.hasData).toBe(false)
    expect(body.dimensions.moral.count).toBe(0)
    expect(Array.isArray(body.mapping)).toBe(true)
    expect(body.mapping[0]).toHaveProperty('category')
  })

  it('记录 ≥2 条后 hasData=true 且 score 落在 0-100', async () => {
    const now = Date.now()
    addEval('dim_e2', 'c1', 'dim1', 3, '学习', now - 500)
    addEval('dim_e3', 'c1', 'dim1', 3, '学习', now - 400)
    const { body } = await api('/students/dim1/dimensions?days=30')
    expect(body.days).toBe(30)
    expect(body.dimensions.academic.count).toBe(3)
    expect(body.dimensions.academic.hasData).toBe(true)
    expect(body.dimensions.academic.score).toBeGreaterThan(0)
    expect(body.dimensions.academic.score).toBeLessThanOrEqual(100)
    // 观察也计入维度（1 条观察 → +0.5，但 count=1 <2 → 仍无数据）
    addObs('dim_o1', 'c1', 'dim1', 'labor', '值日认真', 1, now - 300)
    const { body: b2 } = await api('/students/dim1/dimensions')
    expect(b2.dimensions.labor.count).toBe(1)
    expect(b2.dimensions.labor.hasData).toBe(false)
  })

  it('维度映射接口读写正常，非法维度 400', async () => {
    const { status, body } = await api('/dimensions/mapping')
    expect(status).toBe(200)
    expect(body.mapping.length).toBeGreaterThan(0)
    expect(body.mapping.find((m) => m.category === '学习').dimension).toBe('academic')

    const put = await api('/dimensions/mapping', {
      method: 'PUT',
      body: { mapping: [{ category: '劳动', dimension: 'labor', weight: 2 }] }
    })
    expect(put.status).toBe(200)
    expect(put.body.success).toBe(true)
    expect(put.body.mapping.find((m) => m.category === '劳动').weight).toBe(2)

    const bad = await api('/dimensions/mapping', {
      method: 'PUT',
      body: { mapping: [{ category: '劳动', dimension: 'unknown' }] }
    })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// ③ 观察 CRUD
// ---------------------------------------------------------------------------
describe('观察速记 CRUD', () => {
  it('新增 → 列表 → 删除', async () => {
    const created = await api('/students/obs1/observations', {
      method: 'POST',
      body: { dimension: 'moral', tag: '互助', content: '主动扶起摔倒的同学', valence: 1 }
    })
    expect(created.status).toBe(200)
    expect(created.body.success).toBe(true)
    const obs = created.body.observation
    expect(obs.dimension).toBe('moral')
    expect(obs.source).toBe('teacher')
    expect(obs.valence).toBe(1)

    const list = await api('/students/obs1/observations')
    expect(list.status).toBe(200)
    expect(list.body.total).toBe(1)
    expect(list.body.items[0].id).toBe(obs.id)
    expect(list.body.items[0].content).toBe('主动扶起摔倒的同学')

    const del = await api(`/observations/${obs.id}`, { method: 'DELETE' })
    expect(del.status).toBe(200)
    expect(del.body.success).toBe(true)

    const after = await api('/students/obs1/observations')
    expect(after.body.total).toBe(0)
    const delAgain = await api(`/observations/${obs.id}`, { method: 'DELETE' })
    expect(delAgain.status).toBe(404)
  })

  it('校验失败返回 400', async () => {
    const badDim = await api('/students/obs1/observations', {
      method: 'POST',
      body: { dimension: 'unknown', content: 'x', valence: 0 }
    })
    expect(badDim.status).toBe(400)
    expect(badDim.body.error).toBeTruthy()

    const badContent = await api('/students/obs1/observations', {
      method: 'POST',
      body: { dimension: 'moral', content: '', valence: 0 }
    })
    expect(badContent.status).toBe(400)

    const badValence = await api('/students/obs1/observations', {
      method: 'POST',
      body: { dimension: 'moral', content: 'x', valence: 2 }
    })
    expect(badValence.status).toBe(400)

    const tooLong = await api('/students/obs1/observations', {
      method: 'POST',
      body: { dimension: 'moral', content: 'x'.repeat(201), valence: 0 }
    })
    expect(tooLong.status).toBe(400)

    const badSource = await api('/students/obs1/observations', {
      method: 'POST',
      body: { dimension: 'moral', content: 'x', valence: 0, source: 'hacker' }
    })
    expect(badSource.status).toBe(400)
  })
})

// ---------------------------------------------------------------------------
// ④ 删除学生后 3 张新表无残留
// ---------------------------------------------------------------------------
describe('级联删除', () => {
  it('删除学生后 student_profiles / observations / ai_reports 无残留', () => {
    expect(db.prepare('SELECT COUNT(*) c FROM student_profiles WHERE student_id = ?').get('del1').c).toBe(1)
    expect(db.prepare('SELECT COUNT(*) c FROM observations WHERE student_id = ?').get('del1').c).toBe(1)
    expect(db.prepare('SELECT COUNT(*) c FROM ai_reports WHERE student_id = ?').get('del1').c).toBe(1)

    expect(() => deleteStudentCascade('del1')).not.toThrow()

    expect(db.prepare('SELECT COUNT(*) c FROM students WHERE id = ?').get('del1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM student_profiles WHERE student_id = ?').get('del1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM observations WHERE student_id = ?').get('del1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM ai_reports WHERE student_id = ?').get('del1').c).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// ⑤ 跨账号一律 404
// ---------------------------------------------------------------------------
describe('跨账号隔离', () => {
  it('读接口跨账号 404', async () => {
    expect((await api('/profile/tl1', { token: T2 })).status).toBe(404)
    expect((await api('/students/tl1/timeline', { token: T2 })).status).toBe(404)
    expect((await api('/students/tl1/observations', { token: T2 })).status).toBe(404)
    expect((await api('/students/tl1/dimensions', { token: T2 })).status).toBe(404)
    expect((await api('/warnings/class/c1', { token: T2 })).status).toBe(404)
  })

  it('写接口跨账号 404', async () => {
    const put = await api('/profile/tl1', { method: 'PUT', token: T2, body: { nickname: '越权' } })
    expect(put.status).toBe(404)

    const post = await api('/students/tl1/observations', {
      method: 'POST',
      token: T2,
      body: { dimension: 'moral', content: '越权写入', valence: 0 }
    })
    expect(post.status).toBe(404)

    const ai = await api('/students/tl1/ai/profile', { method: 'POST', token: T2 })
    expect(ai.status).toBe(404)

    const sug = await api('/students/tl1/ai/suggestions', { method: 'POST', token: T2 })
    expect(sug.status).toBe(404)
  })

  it('未登录 401 / 游客写 403', async () => {
    expect((await api('/profile/tl1', { token: null })).status).toBe(401)
    const guest = await api('/students/tl1/observations', {
      method: 'POST',
      token: 'guest',
      body: { dimension: 'moral', content: '游客写入', valence: 0 }
    })
    expect([401, 403]).toContain(guest.status)
  })
})

// ---------------------------------------------------------------------------
// 档案读写 + 完整度
// ---------------------------------------------------------------------------
describe('档案读写', () => {
  it('PUT 白名单字段 upsert，完整度按绿 6 / 黄 3 统计', async () => {
    const put = await api('/profile/prof1', {
      method: 'PUT',
      body: {
        gender: 'M',
        birthDate: '2015-03-04',
        nickname: '小档',
        strengths: '动手能力强',
        interests: '阅读',
        seatNote: '靠近讲台',
        familyNote: '家长配合',
        parentContact: '13800000001',
        notes: '需要多鼓励',
        healthFlag: 1,
        psychFlag: 0
      }
    })
    expect(put.status).toBe(200)
    expect(put.body.success).toBe(true)
    expect(put.body.profile.gender).toBe('M')
    expect(put.body.profile.birthDate).toBe('2015-03-04')
    expect(put.body.profile.healthFlag).toBe(1)

    const { body } = await api('/profile/prof1')
    expect(body.profile.nickname).toBe('小档')
    expect(body.completeness.total).toBe(9)
    expect(body.completeness.green.total).toBe(6)
    expect(body.completeness.green.filled).toBe(6)
    expect(body.completeness.yellow.total).toBe(3)
    expect(body.completeness.yellow.filled).toBe(3) // birthDate + familyNote + parentContact
    expect(body.completeness.filled).toBe(9)
    expect(body.completeness.pct).toBe(100)
    expect(body.student.className).toBe('一班')
    expect(body.stats.level).toBeGreaterThanOrEqual(1)
    expect(body.stats.progressPct).toBeGreaterThanOrEqual(0)
    expect(body.relations.groups).toEqual([])
    expect(body.relations.seat).toBeNull()
    expect(body.relations.duty).toEqual([])
    expect(body.relations.shareLink).toBeNull()
  })

  it('非法字段值返回 400', async () => {
    expect((await api('/profile/prof1', { method: 'PUT', body: { gender: 'X' } })).status).toBe(400)
    expect((await api('/profile/prof1', { method: 'PUT', body: { birthDate: '2015-13-40' } })).status).toBe(400)
    expect((await api('/profile/prof1', { method: 'PUT', body: { birthDate: '2015/03/04' } })).status).toBe(400)
    expect((await api('/profile/prof1', { method: 'PUT', body: { nickname: 'x'.repeat(21) } })).status).toBe(400)
    expect((await api('/profile/prof1', { method: 'PUT', body: { notes: 'x'.repeat(1001) } })).status).toBe(400)
    expect((await api('/profile/prof1', { method: 'PUT', body: { healthFlag: 2 } })).status).toBe(400)
    expect((await api('/profile/prof1', { method: 'PUT', body: { parentContact: 123 } })).status).toBe(400)
  })
})

// ---------------------------------------------------------------------------
// 关注预警
// ---------------------------------------------------------------------------
describe('关注预警', () => {
  it('缺勤 ≥3 触发 high，演示学生被排除', async () => {
    const { status, body } = await api('/warnings/class/c1')
    expect(status).toBe(200)
    const warn = body.warnings.find((w) => w.studentId === 'warn1' && w.code === 'absent_3d')
    expect(warn).toBeTruthy()
    expect(warn.level).toBe('high')
    expect(warn.name).toBe('预警生')
    expect(warn.evidence).toContain('3')
    expect(body.warnings.some((w) => w.studentId === 'demo1')).toBe(false)
  })

  it('无记录学生触发 unseen_2w 与 dimension_missing', async () => {
    const { body } = await api('/warnings/class/c1')
    const unseen = body.warnings.find((w) => w.studentId === 'sug1' && w.code === 'unseen_2w')
    expect(unseen).toBeTruthy()
    expect(unseen.level).toBe('mid')
    const missing = body.warnings.find((w) => w.studentId === 'sug1' && w.code === 'dimension_missing')
    expect(missing).toBeTruthy()
    // 降噪后：只提示"班级里别人在记录、这个孩子没被记录"的维度（学习），
    // 全班都没采集的维度（如劳动）不归到个人头上
    expect(missing.evidence).toContain('学业')
    expect(missing.evidence).not.toContain('劳动')
  })
})

// ---------------------------------------------------------------------------
// AI 画像（默认不联网）+ 建议（纯规则）
// ---------------------------------------------------------------------------
describe('AI 画像与建议', () => {
  it('未配置密钥走本地画像，120-200 字且每句带引用', async () => {
    const { status, body } = await api('/students/ai1/ai/profile', { method: 'POST' })
    expect(status).toBe(200)
    expect(body.configured).toBe(false)
    expect(body.model).toBe('local')
    expect(Array.isArray(body.facts)).toBe(true)
    expect(body.facts.length).toBeGreaterThanOrEqual(3)
    expect(body.facts[0]).toHaveProperty('n', 1)
    expect(typeof body.facts[0].text).toBe('string')
    expect(body.content.length).toBeGreaterThanOrEqual(120)
    expect(body.content.length).toBeLessThanOrEqual(200)
    expect(body.content).toContain('[1]')

    // 敏感字段绝不外泄（本地分支同样不带家庭/健康/心理/生日）
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain('13800000000')
    expect(serialized).not.toContain('家庭情况复杂')
    expect(serialized).not.toContain('2015-03-04')
    expect(serialized).not.toContain('psychFlag')
    expect(serialized).not.toContain('healthFlag')
  })

  it('确认画像写入 ai_reports 留痕', async () => {
    const gen = await api('/students/ai1/ai/profile', { method: 'POST' })
    const confirm = await api('/students/ai1/ai/confirm', {
      method: 'POST',
      body: { content: gen.body.content, model: gen.body.model, facts: gen.body.facts }
    })
    expect(confirm.status).toBe(200)
    expect(confirm.body.success).toBe(true)
    expect(confirm.body.id).toBeTruthy()

    const row = db.prepare('SELECT * FROM ai_reports WHERE id = ?').get(confirm.body.id)
    expect(row.kind).toBe('profile')
    expect(row.student_id).toBe('ai1')
    expect(row.model).toBe('local')
    expect(row.facts_json).toBeTruthy()

    const empty = await api('/students/ai1/ai/confirm', { method: 'POST', body: { content: '' } })
    expect(empty.status).toBe(400)
  })

  it('规则建议 2-3 条，id 稳定；采纳写观察，忽略幂等', async () => {
    const gen = await api('/students/sug1/ai/suggestions', { method: 'POST' })
    expect(gen.status).toBe(200)
    const suggestions = gen.body.suggestions
    expect(suggestions.length).toBeGreaterThanOrEqual(2)
    expect(suggestions.length).toBeLessThanOrEqual(3)
    for (const s of suggestions) {
      expect(s.id).toBe(`sug_sug1_${s.dimension}`)
      expect(s.title).toBeTruthy()
      expect(s.action).toBeTruthy()
      expect(s.evidence).toBeTruthy()
      expect(['moral', 'academic', 'physical', 'aesthetic', 'labor']).toContain(s.dimension)
    }
    // 稳定 hash：同学生两次生成 id 一致
    const gen2 = await api('/students/sug1/ai/suggestions', { method: 'POST' })
    expect(gen2.body.suggestions.map((s) => s.id)).toEqual(suggestions.map((s) => s.id))

    const first = suggestions[0]
    const accept = await api(`/ai/suggestions/${first.id}/accept`, {
      method: 'POST',
      body: { dimension: first.dimension, dimensionName: '测试维度', content: first.action }
    })
    expect(accept.status).toBe(200)
    expect(accept.body.success).toBe(true)
    expect(accept.body.observation.source).toBe('suggestion')
    expect(accept.body.observation.dimension).toBe(first.dimension)
    expect(accept.body.observation.tag).toBe('测试维度')

    const list = await api('/students/sug1/observations')
    expect(list.body.total).toBe(1)

    const dismiss = await api(`/ai/suggestions/${first.id}/dismiss`, { method: 'POST' })
    expect(dismiss.status).toBe(200)
    expect(dismiss.body.success).toBe(true)

    const bad = await api('/ai/suggestions/not-a-suggestion/accept', {
      method: 'POST',
      body: { dimension: 'moral', content: 'x' }
    })
    expect(bad.status).toBe(400)
  })
})
