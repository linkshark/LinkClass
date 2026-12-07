// AI 工具集：自然语言速记 / 批量评语 / 班级问答（白名单意图）
// 挂载点：/api/ai-tools（见 server/index.js）
// 设计约束：
//   1) AI 未配置时全部降级为本地规则，功能不能白屏；
//   2) 问答绝不生成 SQL —— 只有白名单 intent，SQL 是本文件里写死的参数化语句；
//   3) 所有 AI 只拿脱敏后的事实清单（复用 profile.js 的 collectFacts），不含家庭/健康/生日；
//   4) 所有写操作都做班级归属校验，跨账号一律 404/400。
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { writeAuthMiddleware } from '../middleware/auth.js'
import { broadcast } from '../realtime.js'
import { resolveAIConfig, chatCompletion } from '../utils/ai.js'
import { collectFacts } from './profile.js'

const router = Router()
const DAY = 24 * 60 * 60 * 1000

const DIMS = ['moral', 'academic', 'physical', 'aesthetic', 'labor']
const DIM_NAMES = {
  moral: '品德',
  academic: '学业',
  physical: '身心',
  aesthetic: '审美',
  labor: '劳动'
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------
function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function ownStudent(studentId, userId) {
  return db.prepare(`
    SELECT s.*, c.name AS class_name
    FROM students s JOIN classes c ON c.id = s.class_id
    WHERE s.id = ? AND c.user_id = ?
  `).get(studentId, userId)
}

// 本班学生（排除演示学生）
function classStudents(classId) {
  return db.prepare(`
    SELECT id, name, student_no, total_points, is_demo
    FROM students WHERE class_id = ? AND COALESCE(is_demo, 0) = 0
    ORDER BY name COLLATE NOCASE ASC, id ASC
  `).all(classId)
}

function truncate(s, max) {
  const str = s == null ? '' : String(s)
  return str.length > max ? str.slice(0, max) : str
}

function isDim(v) {
  return DIMS.indexOf(v) >= 0
}

function normValence(v, fallback = 0) {
  const n = Number(v)
  if (n === 1 || n === -1 || n === 0) return n
  return fallback
}

function aiConfigured() {
  return resolveAIConfig().configured
}

function errText(e, fallback) {
  if (e && e.message) return String(e.message)
  return fallback
}

// 简单并发控制：避免 10 个 AI 调用同时打满额度
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length)
  let cursor = 0
  const workers = new Array(Math.min(limit, list.length || 1)).fill(0).map(async () => {
    while (cursor < list.length) {
      const i = cursor++
      out[i] = await fn(list[i], i)
    }
  })
  await Promise.all(workers)
  return out
}

function extractJsonArray(text) {
  const raw = String(text || '')
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const v = JSON.parse(raw.slice(start, end + 1))
    return Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

function toJsonObject(text) {
  const raw = String(text || '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const v = JSON.parse(raw.slice(start, end + 1))
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// 任务 2：AI 自然语言速记 —— 本地规则解析
// ---------------------------------------------------------------------------
const SPLIT_RE = /[，。；;、,！!？?\n\r]+/

function splitSegments(text) {
  return String(text || '')
    .split(SPLIT_RE)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 40)
}

// 维度关键词（政策口径五维）
const DIM_KEYWORDS = [
  { dim: 'moral', re: /(帮|让|分享|助人|关心|道歉|诚实|礼貌|团结)/ },
  { dim: 'academic', re: /(读|写|答|预习|复习|作业|听讲|发言|提问)/ },
  { dim: 'physical', re: /(跑|跳|操|球|体育|锻炼|队列)/ },
  { dim: 'aesthetic', re: /(画|唱|舞|手工|美术|音乐|表演|作品)/ },
  { dim: 'labor', re: /(扫|擦|值日|拖地|整理|劳动|浇水)/ }
]

const NEG_RE = /(走神|打闹|没交|未交|迟到|吵架|不专心|拖拉|乱扔|欺负)/
const POS_RE = /(主动|认真|进步|积极|帮忙|帮助|分享|表扬|坚持|专注|互相)/

function detectDim(text) {
  const s = String(text || '')
  for (const r of DIM_KEYWORDS) {
    if (r.re.test(s)) return { dim: r.dim, hit: true }
  }
  return { dim: 'moral', hit: false }
}

function detectValence(text) {
  const s = String(text || '')
  if (NEG_RE.test(s)) return -1
  if (POS_RE.test(s)) return 1
  return 0
}

// 姓名匹配：长名优先占位，避免"小明"吃掉"小明华"；返回按出现位置排序的命中
function matchNames(segment, students) {
  const sorted = students
    .filter((s) => String(s.name || '').trim())
    .slice()
    .sort((a, b) => String(b.name).length - String(a.name).length)

  let masked = segment
  const hits = []
  for (const st of sorted) {
    const name = String(st.name).trim()
    const idx = masked.indexOf(name)
    if (idx < 0) continue
    hits.push({ student: st, index: idx })
    // 用等长占位符替换，保证后续 index 与原文一致
    masked = masked.slice(0, idx) + '　'.repeat(name.length) + masked.slice(idx + name.length)
  }
  hits.sort((a, b) => a.index - b.index)
  return hits
}

function cleanContent(s) {
  let out = String(s || '').trim()
  out = out.replace(/^[和与跟、,，:：\s]+/, '')
  out = out.replace(/^[的地得]\s*/, '')
  out = out.replace(/[，,。；;、\s]+$/, '')
  return out.trim()
}

function ruleParse(text, students) {
  const segments = splitSegments(text)
  const items = []
  for (const seg of segments) {
    const hits = matchNames(seg, students)
    if (!hits.length) continue
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i]
      const end = i + 1 < hits.length ? hits[i + 1].index : seg.length
      const nameLen = String(hit.student.name).length
      let content = cleanContent(seg.slice(hit.index + nameLen, end))
      if (!content) content = cleanContent(seg.slice(0, hit.index))
      if (!content) content = cleanContent(seg)
      if (!content) continue

      const dim = detectDim(content)
      items.push({
        studentId: hit.student.id,
        name: hit.student.name,
        dimension: dim.dim,
        valence: detectValence(content),
        content: truncate(content, 200),
        confidence: dim.hit ? 0.8 : 0.6
      })
      if (items.length >= 40) return items
    }
  }
  return items
}

// AI 结构化抽取：只把"已切分好的短句 + 花名册"交给模型做归类，不让它自由发挥
async function aiParse(text, students) {
  const cfg = resolveAIConfig()
  if (!cfg.configured) return { ok: false, reason: 'not_configured' }

  const segments = splitSegments(text)
  if (!segments.length) return { ok: false, reason: 'empty' }

  const roster = students.map((s) => `${s.id}|${s.name}`).join('\n')
  const segText = segments.map((s, i) => `${i + 1}. ${s}`).join('\n')

  const result = await chatCompletion({
    cfg,
    temperature: 0,
    maxTokens: 1200,
    system: [
      '你是班主任的速记整理助手。只做结构化抽取，不做任何推测或扩写。',
      '五维取值只能是：moral（品德）、academic（学业）、physical（身心）、aesthetic（审美）、labor（劳动）。',
      'valence 只能是 1（积极）、0（中性）、-1（需关注）。',
      '只允许使用花名册里出现的学生，不得编造学生或学生 ID。'
    ].join('\n'),
    user: [
      '花名册（每行「学生ID|姓名」）：',
      roster,
      '',
      '老师的一句话速记（已按标点切分）：',
      segText,
      '',
      '请把每条短句拆成一条观察记录，只输出 JSON 数组，不要任何解释、不要代码块围栏：',
      '[{"studentId":"花名册里的ID","name":"姓名","dimension":"moral","valence":1,"content":"不超过200字的具体行为描述","confidence":0.9}]',
      '规则：短句里没提到具体学生就丢弃；content 不要包含学生姓名；不好判断 valence 时填 0。'
    ].join('\n')
  })

  if (!result.ok) return { ok: false, reason: result.reason || 'error', error: result.error }

  const arr = extractJsonArray(result.content)
  if (!arr) return { ok: false, reason: 'bad_json', error: 'AI 返回内容不是 JSON 数组' }

  const byId = new Map(students.map((s) => [s.id, s]))
  const byName = new Map(students.map((s) => [String(s.name), s]))
  const items = []
  for (const row of arr) {
    if (!row || typeof row !== 'object') continue
    let student = byId.get(String(row.studentId || ''))
    if (!student) student = byName.get(String(row.name || '').trim())
    if (!student) continue
    let content = String(row.content || '').trim()
    if (!content) continue
    content = truncate(content, 200)
    const dim = isDim(String(row.dimension || '')) ? String(row.dimension) : detectDim(content).dim
    const conf = Number(row.confidence)
    items.push({
      studentId: student.id,
      name: student.name,
      dimension: dim,
      valence: normValence(row.valence, detectValence(content)),
      content,
      confidence: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0.9
    })
    if (items.length >= 40) break
  }
  if (!items.length) return { ok: false, reason: 'empty_result', error: 'AI 没有抽取出有效记录' }
  return { ok: true, items, model: result.model }
}

router.post('/nl-capture', writeAuthMiddleware, async (req, res) => {
  try {
    const body = req.body || {}
    const classId = String(body.classId || '').trim()
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    if (typeof body.text !== 'string' || !body.text.trim()) {
      return res.status(400).json({ error: '请先输入一段速记' })
    }
    const text = String(body.text).trim()
    if (text.length > 1000) return res.status(400).json({ error: '单次速记最多 1000 字，请分几次录入' })

    const students = classStudents(cls.id)
    if (!students.length) {
      return res.json({ items: [], model: 'local', configured: aiConfigured() })
    }

    const configured = aiConfigured()
    if (configured) {
      const ai = await aiParse(text, students)
      if (ai.ok) {
        return res.json({ items: ai.items, model: ai.model || 'ai', configured: true })
      }
      console.warn('[AI-TOOLS] 速记 AI 抽取失败，回退本地规则:', ai.error || ai.reason)
      return res.json({
        items: ruleParse(text, students),
        model: 'local',
        configured: true,
        fallback: true
      })
    }

    return res.json({ items: ruleParse(text, students), model: 'local', configured: false })
  } catch (error) {
    console.error('[AI-TOOLS] 速记解析失败:', error.message)
    res.status(500).json({ error: '速记解析失败' })
  }
})

function obsCamel(row) {
  return {
    id: row.id,
    studentId: row.student_id,
    classId: row.class_id,
    dimension: row.dimension,
    tag: row.tag ?? null,
    content: row.content,
    valence: Number(row.valence) || 0,
    source: row.source || 'teacher',
    createdAt: row.created_at ?? null
  }
}

router.post('/nl-capture/commit', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const items = Array.isArray(body.items) ? body.items : null
    if (!items) return res.status(400).json({ error: 'items 必须是数组' })
    if (!items.length) return res.status(400).json({ error: '没有可入库的速记' })
    if (items.length > 40) return res.status(400).json({ error: '单次最多入库 40 条' })

    // 先整体校验，避免事务里写一半再回滚
    const prepared = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {}
      const label = `第 ${i + 1} 条`
      const student = ownStudent(String(it.studentId || ''), req.userId)
      if (!student) return res.status(400).json({ error: `${label}：学生不存在或无权访问` })

      const dimension = String(it.dimension || '').trim()
      if (!isDim(dimension)) return res.status(400).json({ error: `${label}：维度必须是品德/学业/身心/审美/劳动之一` })

      if (typeof it.content !== 'string' || !it.content.trim()) {
        return res.status(400).json({ error: `${label}：内容不能为空` })
      }
      const content = it.content.trim()
      if (content.length > 200) return res.status(400).json({ error: `${label}：内容最多 200 字` })

      prepared.push({
        id: randomUUID(),
        studentId: student.id,
        classId: student.class_id,
        dimension,
        content,
        valence: normValence(it.valence, 0),
        now: Date.now()
      })
    }

    const insert = db.prepare(`
      INSERT INTO observations (id, student_id, class_id, dimension, tag, content, valence, source, created_at)
      VALUES (?, ?, ?, ?, NULL, ?, ?, 'teacher', ?)
    `)
    const run = db.transaction((rows) => {
      for (const r of rows) {
        insert.run(r.id, r.studentId, r.classId, r.dimension, r.content, r.valence, r.now)
      }
    })
    run(prepared)

    for (const r of prepared) {
      const row = db.prepare('SELECT * FROM observations WHERE id = ?').get(r.id)
      broadcast('observation_added', {
        classId: r.classId,
        studentId: r.studentId,
        observation: obsCamel(row)
      })
    }

    res.json({ saved: prepared.length })
  } catch (error) {
    console.error('[AI-TOOLS] 速记入库失败:', error.message)
    res.status(500).json({ error: '速记入库失败' })
  }
})

// ---------------------------------------------------------------------------
// 任务 3：AI 批量评语
// ---------------------------------------------------------------------------
const MAX_BATCH = 10

const TONE_PROMPTS = {
  温和: '语气温和、平实，像班主任面对面聊天；先肯定，再提一个可以尝试的小方向。',
  鼓励: '语气积极、有感染力，多肯定进步与努力，对学生有明显的期待和信心。',
  严格: '语气严谨、直接，明确说出需要改进的地方和下学期要求，但不贬低、不贴标签。'
}

function toneOf(v) {
  const t = String(v || '').trim()
  return Object.prototype.hasOwnProperty.call(TONE_PROMPTS, t) ? t : '温和'
}

const COMMENT_FILLERS = {
  温和: [
    '老师期待在新的学期里继续陪着你，遇到困难随时可以来找老师说说。',
    '你身上的这些闪光点老师都记着，希望下学期我们把它保持下去。'
  ],
  鼓励: [
    '老师相信你还有更大的潜力，下学期我们一起挑战一件没做过的事。',
    '只要保持这份劲头，你一定会让更多人看到你的进步。'
  ],
  严格: [
    '老师希望下学期你能更严格要求自己，把已经做好的地方做得更稳定。',
    '新的学期请把注意力放在落实上，说到做到，不拖延。'
  ]
}

// 把文本调整到 120-200 字：不足补语气句，超出按句号截断
function fitComment(text, tone) {
  const fillers = COMMENT_FILLERS[tone] || COMMENT_FILLERS.温和
  let out = String(text || '').trim()
  let i = 0
  while (out.length < 120 && i < fillers.length) {
    out += fillers[i]
    i++
  }
  if (out.length > 200) {
    const cut = out.slice(0, 200)
    const idx = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('；'))
    out = idx >= 120 ? cut.slice(0, idx + 1) : cut
  }
  return out
}

// 本地兜底评语：全部来自系统事实 + 老师手填点评，不推测
function buildLocalComment(student, ctx, tone) {
  const parts = []
  const cnt = ctx.evalAgg?.cnt || 0
  const pts = ctx.evalAgg?.pts || 0
  parts.push(`本学期${student.name}同学共有 ${cnt} 条评价记录、累计 ${pts} 分，另有观察记录 ${ctx.obsCnt} 条。`)

  const dimsWithData = ctx.dimsWithData || []
  if (dimsWithData.length) {
    parts.push(`五个维度中${dimsWithData.map((d) => `${DIM_NAMES[d]} ${ctx.dimInfo.dimensions[d].count} 条`).join('、')}有留痕。`)
  } else {
    parts.push('五个维度的记录还比较少，下学期可以从一次具体的小任务开始留下记录。')
  }

  if (ctx.strongNames) {
    parts.push(`其中${ctx.strongNames}的记录相对较多${ctx.weakNames ? `，${ctx.weakNames}还可以再补充一些具体观察` : ''}。`)
  } else if (ctx.weakNames) {
    parts.push(`${ctx.weakNames}的记录目前都还不足 2 条，可以尝试各安排一次小任务。`)
  }

  if (ctx.personalityText) parts.push(`老师记录的性格特点是「${truncate(ctx.personalityText, 30)}」。`)
  if (ctx.oneLinerText) parts.push(`老师的一句话点评是「${truncate(ctx.oneLinerText, 30)}」。`)
  if (ctx.lastObs) {
    parts.push(`最近一次观察是「${truncate(ctx.lastObs.content, 30)}」，可以作为后续跟进的起点。`)
  }
  if (ctx.nLastEval && ctx.lastEval) {
    parts.push(`最近一条评价为「${truncate(ctx.lastEval.reason, 20)}」。`)
  }

  if (tone === '严格') parts.push('下学期请把已经做好的地方保持住，薄弱的地方按老师的要求逐项落实。')
  else if (tone === '鼓励') parts.push('老师看到了你的努力，下学期继续加油，你会更棒。')
  else parts.push('老师会继续陪着你，一起把这个学期的收获带到下学期。')

  return fitComment(parts.join(''), tone)
}

function anonymizeText(s, name) {
  const n = String(name || '')
  return n ? String(s).split(n).join('S01') : String(s)
}

async function buildRemoteComment(student, ctx, tone) {
  const cfg = resolveAIConfig()
  if (!cfg.configured) throw new Error('未配置 AI 服务')

  const factLines = ctx.facts
    .map((f) => `[${f.n}] ${anonymizeText(f.text, student.name)}`)
    .join('\n')

  const result = await chatCompletion({
    cfg,
    temperature: 0.5,
    maxTokens: 1200,
    system: [
      '你是小学班主任的期末评语写作助手，只负责把系统已记录的事实整理成评语。',
      '硬性规则：',
      '1) 只能引用给定事实，不得推测家庭情况、健康状况；',
      '2) 可以引用事实里标注"老师填写"的性格/点评，但不得据此推测其它性格；',
      '3) 不与其他学生比较、不排名、不贴标签；',
      '4) 描述弱项时用"可以尝试""希望"这类措辞；',
      '5) 直接输出评语正文，不要标题、不要编号、不要解释。'
    ].join('\n'),
    user: [
      '学生编号：S01',
      `语气要求：${TONE_PROMPTS[tone]}`,
      '',
      '可用事实：',
      factLines,
      '',
      '请写一段 120-200 字的期末评语（中文，2-4 句，第二人称"你"）。'
    ].join('\n')
  })

  if (!result.ok) {
    const err = new Error(result.error || 'AI 调用失败')
    err.reason = result.reason
    throw err
  }

  let text = String(result.content || '').trim()
  text = text.replace(/\[n\]/gi, '').replace(/\[\d+\]/g, '')
  if (student.name) text = text.split('S01').join(student.name)
  text = text.replace(/\s+/g, ' ').trim()
  return { content: fitComment(text, tone), model: result.model, notice: result.notice || null }
}

router.post('/batch-comments', writeAuthMiddleware, async (req, res) => {
  try {
    const body = req.body || {}
    const classId = String(body.classId || '').trim()
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const tone = toneOf(body.tone)
    const all = classStudents(cls.id)
    if (!all.length) return res.json({ results: [], model: 'local', configured: aiConfigured() })

    let picked = all
    if (Array.isArray(body.studentIds) && body.studentIds.length) {
      const idSet = new Set(body.studentIds.map((v) => String(v)))
      picked = all.filter((s) => idSet.has(s.id))
      if (!picked.length) return res.status(400).json({ error: '所选学生不在该班级中' })
    }
    // 防超时：单次最多 10 人
    if (picked.length > MAX_BATCH) {
      return res.status(400).json({ error: `单次最多生成 ${MAX_BATCH} 人的评语，请分批生成` })
    }

    const configured = aiConfigured()
    const results = await mapLimit(picked, 3, async (student) => {
      const base = { studentId: student.id, name: student.name, content: '', model: 'local' }
      try {
        const profile = db.prepare('SELECT * FROM student_profiles WHERE student_id = ?').get(student.id)
        const ctx = collectFacts(student, profile)

        if (!configured) {
          return Object.assign({}, base, { content: buildLocalComment(student, ctx, tone) })
        }

        try {
          const remote = await buildRemoteComment(student, ctx, tone)
          return Object.assign({}, base, { content: remote.content, model: remote.model })
        } catch (aiError) {
          console.warn(`[AI-TOOLS] 评语 AI 失败（${student.name}），回退本地:`, aiError.message)
          return Object.assign({}, base, {
            content: buildLocalComment(student, ctx, tone),
            model: 'local',
            error: errText(aiError, 'AI 调用失败')
          })
        }
      } catch (error) {
        console.error(`[AI-TOOLS] 评语生成失败（${student.name}）:`, error.message)
        return Object.assign({}, base, { error: errText(error, '评语生成失败') })
      }
    })

    res.json({ results, model: configured ? 'ai' : 'local', configured, tone })
  } catch (error) {
    console.error('[AI-TOOLS] 批量评语失败:', error.message)
    res.status(500).json({ error: '批量评语失败' })
  }
})

router.post('/batch-comments/save', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const classId = String(body.classId || '').trim()
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const items = Array.isArray(body.items) ? body.items : null
    if (!items) return res.status(400).json({ error: 'items 必须是数组' })
    if (!items.length) return res.status(400).json({ error: '没有可保存的评语' })
    if (items.length > MAX_BATCH) return res.status(400).json({ error: `单次最多保存 ${MAX_BATCH} 条评语` })

    const prepared = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {}
      const label = `第 ${i + 1} 条`
      const student = db.prepare('SELECT * FROM students WHERE id = ? AND class_id = ?')
        .get(String(it.studentId || ''), cls.id)
      if (!student) return res.status(400).json({ error: `${label}：学生不存在或不属于该班` })

      if (typeof it.content !== 'string' || !it.content.trim()) {
        return res.status(400).json({ error: `${label}：评语内容不能为空` })
      }
      const content = it.content.trim()
      if (content.length > 1000) return res.status(400).json({ error: `${label}：评语最多 1000 字` })

      prepared.push({
        id: randomUUID(),
        classId: cls.id,
        studentId: student.id,
        period: '期末',
        content,
        now: Date.now()
      })
    }

    const insert = db.prepare(`
      INSERT INTO comment_records (id, class_id, student_id, period, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    const run = db.transaction((rows) => {
      for (const r of rows) insert.run(r.id, r.classId, r.studentId, r.period, r.content, r.now)
    })
    run(prepared)

    for (const r of prepared) {
      broadcast('comment_added', { classId: r.classId, studentId: r.studentId, period: r.period })
    }

    res.json({ saved: prepared.length })
  } catch (error) {
    console.error('[AI-TOOLS] 评语保存失败:', error.message)
    res.status(500).json({ error: '评语保存失败' })
  }
})

// ---------------------------------------------------------------------------
// 任务 4：AI 班级问答（白名单意图；SQL 全部写死，模型只做归类）
// ---------------------------------------------------------------------------
const ASK_EXAMPLES = [
  '近两周谁没有评价记录？',
  '近 30 天积分最高的是谁？',
  '谁品德维度记录不足？',
  '近 30 天考勤情况怎么样？',
  '小明最近表现怎么样？'
]

function hasAny(q, list) {
  for (let i = 0; i < list.length; i++) {
    if (q.indexOf(list[i]) >= 0) return true
  }
  return false
}

function findDimInQuestion(q) {
  const map = [
    { dim: 'moral', words: ['品德', '品行', '道德', '行为习惯'] },
    { dim: 'academic', words: ['学业', '学习', '成绩', '课堂'] },
    { dim: 'physical', words: ['身心', '体质', '体育', '健康'] },
    { dim: 'aesthetic', words: ['审美', '艺术', '美术', '音乐'] },
    { dim: 'labor', words: ['劳动', '值日', '卫生'] }
  ]
  for (const m of map) {
    for (const w of m.words) {
      if (q.indexOf(w) >= 0) return m.dim
    }
  }
  return null
}

function findStudentInQuestion(q, students) {
  let best = null
  for (const s of students) {
    const name = String(s.name || '').trim()
    if (!name) continue
    if (q.indexOf(name) < 0) continue
    if (!best || name.length > String(best.name).length) best = s
  }
  return best
}

// 规则意图识别（关键词 + 正则）。返回 { intent, dim, student }
function detectIntent(question, students) {
  const q = String(question || '').replace(/\s+/g, '')
  if (!q) return { intent: 'unknown' }

  const student = findStudentInQuestion(q, students)
  const dim = findDimInQuestion(q)

  // ① 问某个学生怎么样
  if (student && /(怎么样|怎样|如何|表现|评价|介绍|情况|了解|画像|最近)/.test(q) && !/(考勤|迟到|请假|缺勤|积分|分数)/.test(q)) {
    return { intent: 'student_profile', student }
  }

  // ② 考勤
  if (/(迟到|请假|缺勤|出勤|考勤|旷课|缺席)/.test(q)) {
    return { intent: 'attendance', student }
  }

  // ③ 近两周没有评价记录
  const lacks = /(没有|没|未|无|缺)/.test(q)
  const records = /(评价|记录|观察|留痕|关注)/.test(q)
  const timeHint = /(14|十四|两|2|二|半)/.test(q) && /(天|周|月)/.test(q)
  if (lacks && records && (timeHint || /(久|长期|一直)/.test(q) || /(谁|哪些|哪些人)/.test(q))) {
    return { intent: 'unseen_2w' }
  }

  // ④ 维度记录不足
  if (dim && /(不足|不够|少|缺|没有|低)/.test(q)) {
    return { intent: 'dimension_gap', dim }
  }
  if (/(维度|五维)/.test(q) && /(不足|不够|少|缺|没有)/.test(q)) {
    return { intent: 'dimension_gap', dim: dim }
  }

  // ⑤ 近 30 天积分高低
  const pointWord = /(积分|得分|分数|表现)/.test(q)
  if (pointWord && /(最高|最多|最好|领先|前几|排名)/.test(q)) {
    return { intent: 'top_points' }
  }
  if (pointWord && /(最低|最少|最少|落后|倒数|排名)/.test(q)) {
    return { intent: 'low_points' }
  }
  if (/(谁|哪些)/.test(q) && /(积分|分数)/.test(q)) {
    return { intent: 'top_points' }
  }

  // ⑥ 兜底：提到某个学生就当作看这个学生
  if (student) return { intent: 'student_profile', student }

  return { intent: 'unknown' }
}

async function classifyByAI(question) {
  const cfg = resolveAIConfig()
  if (!cfg.configured) return null
  const result = await chatCompletion({
    cfg,
    temperature: 0,
    maxTokens: 200,
    system: '你是意图分类器，只输出 JSON，不要解释。',
    user: [
      '把老师的问题归到下列意图之一：',
      'unseen_2w（近两周没有评价记录的学生）、top_points（近30天积分最高）、low_points（近30天积分最低）、dimension_gap（某维度记录不足2条）、attendance（考勤迟到请假缺勤）、student_profile（问某个学生怎么样）、unknown（都不匹配）。',
      `问题：${question}`,
      '只输出：{"intent":"..."}'
    ].join('\n')
  })
  if (!result.ok) return null
  const obj = toJsonObject(result.content)
  const intent = obj ? String(obj.intent || '') : ''
  const allowed = ['unseen_2w', 'top_points', 'low_points', 'dimension_gap', 'attendance', 'student_profile']
  return allowed.indexOf(intent) >= 0 ? intent : null
}

const SUGGESTION_POOL = {
  unseen_2w: ['近 30 天积分最高的是谁？', '谁品德维度记录不足？'],
  top_points: ['近 30 天积分最低的是谁？', '近两周谁没有评价记录？'],
  low_points: ['近 30 天积分最高的是谁？', '小明最近表现怎么样？'],
  dimension_gap: ['近 30 天考勤情况怎么样？', '近两周谁没有评价记录？'],
  attendance: ['近两周谁没有评价记录？', '近 30 天积分最高的是谁？'],
  student_profile: ['他近 30 天考勤怎么样？', '近两周谁没有评价记录？'],
  unknown: ASK_EXAMPLES.slice(0, 3)
}

function suggestionsFor(intent) {
  const pool = SUGGESTION_POOL[intent] || ASK_EXAMPLES
  return pool.slice(0, 3)
}

// 近 30 天五维记录数（观察 + 评价映射），返回 Map<sid, Map<dim, count>>
function dimCountsOf(classId, since) {
  const evalAgg = db.prepare(`
    SELECT er.student_id AS sid, dm.dimension AS dim, COUNT(*) AS cnt
    FROM evaluation_records er
    JOIN dimension_mapping dm ON dm.category = er.category
    WHERE er.class_id = ? AND er.timestamp >= ?
    GROUP BY er.student_id, dm.dimension
  `).all(classId, since)
  const obsAgg = db.prepare(`
    SELECT student_id AS sid, dimension AS dim, COUNT(*) AS cnt
    FROM observations WHERE class_id = ? AND created_at >= ?
    GROUP BY student_id, dimension
  `).all(classId, since)

  const out = new Map()
  const add = (r) => {
    if (!out.has(r.sid)) out.set(r.sid, new Map())
    const m = out.get(r.sid)
    m.set(r.dim, (m.get(r.dim) || 0) + (Number(r.cnt) || 0))
  }
  for (const r of evalAgg) add(r)
  for (const r of obsAgg) add(r)
  return out
}

function buildAnswer(intent, data) {
  const parts = []
  switch (intent) {
    case 'unseen_2w':
      parts.push(`近 14 天没有评价记录的学生共 ${data.total} 人。`)
      parts.push(data.total ? data.rows.map((r) => `${r.label}（${r.value}）`).join('；') + '。' : '全班都有记录，保持得不错。')
      if (data.total > data.rows.length) parts.push(`下方表格仅展示前 ${data.rows.length} 人。`)
      parts.push('【数据口径】统计 evaluation_records 表，时间窗为最近 14 天；不含演示学生。')
      break
    case 'top_points':
      parts.push(
        data.rows.length
          ? '近 30 天累计积分最高的 5 位是：' + data.rows.map((r) => `${r.label} ${r.value}`).join('、') + '。'
          : '近 30 天全班都还没有积分记录。'
      )
      parts.push('【数据口径】evaluation_records 近 30 天 points 求和，仅用于发现正向趋势，不构成排名或评价。')
      break
    case 'low_points':
      parts.push(
        data.rows.length
          ? '近 30 天累计积分最低的 5 位是：' + data.rows.map((r) => `${r.label} ${r.value}`).join('、') + '。'
          : '近 30 天全班都还没有积分记录。'
      )
      parts.push('【数据口径】evaluation_records 近 30 天 points 求和，仅作提醒，不代表学生整体表现。')
      break
    case 'dimension_gap':
      if (data.dim) {
        parts.push(`近 30 天${DIM_NAMES[data.dim]}维度记录不足 2 条的学生共 ${data.total} 人。`)
        parts.push(data.total ? data.rows.map((r) => `${r.label}（${r.value}）`).join('；') + '。' : '全班该维度记录都比较充分。')
        if (data.total > data.rows.length) parts.push(`下方表格仅展示前 ${data.rows.length} 人。`)
      } else {
        parts.push('近 30 天各维度记录不足 2 条的人数：' + data.rows.map((r) => `${r.label} ${r.value}`).join('、') + '。')
      }
      parts.push('【数据口径】observations 条数 + evaluation_records 按 dimension_mapping 折算，时间窗最近 30 天。')
      break
    case 'attendance':
      parts.push(
        data.rows.length
          ? '近 30 天考勤异常：' + data.rows.map((r) => `${r.label}（${r.value}）`).join('；') + '。'
          : '近 30 天没有迟到/请假/缺勤记录。'
      )
      parts.push('【数据口径】attendance_records 中 status 为 late/leave/absent 的记录，时间窗最近 30 天。')
      break
    case 'student_profile':
      parts.push(`${data.name} 近 30 天五维记录：${data.dimRows.map((r) => `${r.label} ${r.value}`).join('、')}。`)
      if (data.recent.length) {
        parts.push('最近 3 条记录：' + data.recent.map((r) => `${r.label}（${r.value}）`).join('；') + '。')
      } else {
        parts.push('该生最近没有观察记录，可以先用"速记"补一条具体行为。')
      }
      parts.push('【数据口径】五维 = 近 30 天 observations 与 evaluation_records 折算；最近记录取 observations 最新 3 条。')
      break
    default:
      parts.push('这个问题我还不能自动回答。可以试试下面这些问法：')
      parts.push(ASK_EXAMPLES.map((e) => '· ' + e).join('\n'))
      parts.push('【数据口径】问答只支持：近两周未评价、近 30 天积分高低、某维度记录不足、近 30 天考勤、单个学生画像。')
  }
  return parts.join('\n')
}

router.post('/ask', writeAuthMiddleware, async (req, res) => {
  try {
    const body = req.body || {}
    const classId = String(body.classId || '').trim()
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const question = typeof body.question === 'string' ? body.question.trim() : ''
    if (!question) return res.status(400).json({ error: '请输入一个问题' })
    if (question.length > 200) return res.status(400).json({ error: '问题最多 200 字' })

    const students = classStudents(cls.id)
    const byId = new Map(students.map((s) => [s.id, s]))
    let detected = detectIntent(question, students)
    let intent = detected.intent

    // 规则认不出时才让模型归类（模型只输出意图名，不写 SQL）
    if (intent === 'unknown' && aiConfigured()) {
      try {
        const aiIntent = await classifyByAI(question)
        if (aiIntent) {
          intent = aiIntent
          detected = { intent: aiIntent, student: findStudentInQuestion(question, students), dim: findDimInQuestion(question) }
        }
      } catch (e) {
        console.warn('[AI-TOOLS] 意图归类失败，按 unknown 处理:', e.message)
      }
    }

    const now = Date.now()
    let rows = []
    let data = {}
    let model = 'local'
    let configured = aiConfigured()

    if (intent === 'unseen_2w') {
      const since = now - 14 * DAY
      const lastMap = new Map()
      db.prepare(`
        SELECT student_id AS sid, MAX(timestamp) AS last_ts
        FROM evaluation_records WHERE class_id = ? GROUP BY student_id
      `).all(cls.id).forEach((r) => lastMap.set(r.sid, Number(r.last_ts) || 0))

      const all = students.filter((s) => {
        const last = lastMap.get(s.id) || 0
        return last < since
      }).map((s) => {
        const last = lastMap.get(s.id) || 0
        const days = last ? Math.floor((now - last) / DAY) : null
        return { label: s.name, value: days === null ? '从未有评价记录' : `最后一条 ${days} 天前`, studentId: s.id }
      })
      rows = all.slice(0, 20)
      data = { rows, total: all.length }
    } else if (intent === 'top_points' || intent === 'low_points') {
      const since = now - 30 * DAY
      const agg = db.prepare(`
        SELECT student_id AS sid, COALESCE(SUM(points), 0) AS pts
        FROM evaluation_records WHERE class_id = ? AND timestamp >= ?
        GROUP BY student_id
      `).all(cls.id, since)
      const ptsMap = new Map(agg.map((r) => [r.sid, Number(r.pts) || 0]))
      const ranked = students.map((s) => ({ s, pts: ptsMap.get(s.id) || 0 }))
      ranked.sort((a, b) => (intent === 'top_points' ? b.pts - a.pts : a.pts - b.pts) || String(a.s.name).localeCompare(String(b.s.name), 'zh'))
      // "最高"里全是 0 分的学生没有信息量：有非零分时只列非零分
      const pool = intent === 'top_points'
        ? ranked.filter((r) => r.pts !== 0)
        : ranked
      rows = pool.slice(0, 5).map((r) => ({ label: r.s.name, value: `${r.pts} 分`, studentId: r.s.id }))
      data = { rows }
    } else if (intent === 'dimension_gap') {
      const since = now - 30 * DAY
      const counts = dimCountsOf(cls.id, since)
      const dim = detected.dim
      if (dim) {
        const all = students.map((s) => {
          const m = counts.get(s.id) || new Map()
          const cnt = m.get(dim) || 0
          return { s, cnt }
        }).filter((r) => r.cnt < 2)
          .map((r) => ({ label: r.s.name, value: `${DIM_NAMES[dim]} ${r.cnt} 条`, studentId: r.s.id }))
        rows = all.slice(0, 20)
        data = { rows, total: all.length, dim }
      } else {
        rows = DIMS.map((d) => {
          const lack = students.filter((s) => ((counts.get(s.id) || new Map()).get(d) || 0) < 2).length
          return { label: DIM_NAMES[d], value: `${lack} 人不足 2 条` }
        })
        data = { rows, total: students.length, dim: null }
      }
    } else if (intent === 'attendance') {
      const since = now - 30 * DAY
      const studentFilter = detected.student ? detected.student.id : null
      const params = [cls.id, since]
      let sql = `
        SELECT student_id AS sid,
               SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) AS late,
               SUM(CASE WHEN status = 'leave' THEN 1 ELSE 0 END) AS leave_cnt,
               SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absent
        FROM attendance_records
        WHERE class_id = ? AND status <> 'present'
          AND COALESCE(created_at, CAST(strftime('%s', date) AS INTEGER) * 1000) >= ?
      `
      if (studentFilter) {
        sql += ' AND student_id = ?'
        params.push(studentFilter)
      }
      sql += ' GROUP BY student_id'
      const agg = db.prepare(sql).all(...params)
      const attMap = new Map(agg.map((r) => [r.sid, r]))
      const target = studentFilter ? students.filter((s) => s.id === studentFilter) : students
      rows = target.map((s) => {
        const r = attMap.get(s.id) || { late: 0, leave_cnt: 0, absent: 0 }
        const parts = []
        if (Number(r.late)) parts.push(`迟到 ${r.late}`)
        if (Number(r.leave_cnt)) parts.push(`请假 ${r.leave_cnt}`)
        if (Number(r.absent)) parts.push(`缺勤 ${r.absent}`)
        return { label: s.name, value: parts.length ? parts.join(' / ') : '无异常', studentId: s.id }
      }).filter((r) => r.value !== '无异常')
      data = { rows }
    } else if (intent === 'student_profile') {
      const student = detected.student && byId.get(detected.student.id)
      if (!student) {
        intent = 'unknown'
      } else {
        const since = now - 30 * DAY
        const counts = dimCountsOf(cls.id, since)
        const m = counts.get(student.id) || new Map()
        const dimRows = DIMS.map((d) => ({ label: DIM_NAMES[d], value: `${m.get(d) || 0} 条` }))
        const recent = db.prepare(`
          SELECT content, dimension, valence, created_at FROM observations
          WHERE student_id = ? ORDER BY created_at DESC LIMIT 3
        `).all(student.id).map((r) => ({
          label: DIM_NAMES[r.dimension] || r.dimension,
          value: truncate(r.content, 40),
          studentId: student.id
        }))
        rows = dimRows.map((r) => Object.assign({ studentId: student.id }, r))
        data = { rows, dimRows, recent, name: student.name }
      }
    }

    if (intent === 'unknown') {
      rows = []
      data = {}
    }

    const answer = buildAnswer(intent, data)
    const payload = {
      intent,
      answer,
      rows,
      suggestions: suggestionsFor(intent),
      model: intent === 'unknown' ? 'local' : model,
      configured
    }
    if (intent === 'student_profile' && detected.student) payload.studentId = detected.student.id
    if (intent === 'dimension_gap') payload.dimension = data.dim || null
    res.json(payload)
  } catch (error) {
    console.error('[AI-TOOLS] 班级问答失败:', error.message)
    res.status(500).json({ error: '班级问答失败' })
  }
})

export default router
