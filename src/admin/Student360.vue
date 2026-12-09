<script setup lang="ts">
// 学生全息视图：8 个卡片区（头部 / 五维雷达 / 趋势 / 事件流 / 观察速记 / AI 画像 / 因材施教 / 关系）
// 路由：/admin/students/:studentId（由 lead 在 router 注册）
// 兼容基线：Chromium 60-80，不使用 replaceAll / structuredClone / AbortSignal / Array.at / 可选链赋值
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'
import { getPetLevelImage } from '@/data/pets'
import RadarChart from '@/components/charts/RadarChart.vue'
import TrendChart from '@/components/charts/TrendChart.vue'
import Heatmap from '@/components/charts/Heatmap.vue'
import ProfileEditor from '@/admin/ProfileEditor.vue'

const route = useRoute()
const router = useRouter()
const { api } = useAdmin()
const toast = useToast()

const studentId = computed(() => String((route.params && route.params.studentId) || ''))

// ---------------- 通用小工具 ----------------
function pickStr(o: any, keys: string[]): string {
  if (!o) return ''
  for (let i = 0; i < keys.length; i++) {
    const v = o[keys[i]]
    if (v !== undefined && v !== null && v !== '') return String(v)
  }
  return ''
}

function pickNum(o: any, keys: string[], d: number | null = null): number | null {
  if (!o) return d
  for (let i = 0; i < keys.length; i++) {
    const v = o[keys[i]]
    if (v !== undefined && v !== null && v !== '') {
      const n = Number(v)
      if (isFinite(n)) return n
    }
  }
  return d
}

function errMsg(e: any, fallback: string): string {
  if (e && e.response && e.response.data && e.response.data.error) return String(e.response.data.error)
  if (e && e.message) return String(e.message)
  return fallback
}

// 异步超时：Promise.race（不用 AbortSignal，兼容老 Chromium）
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(label + '超时，请重试')), ms)
    })
  ])
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function ymd(d: Date): string {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

// 周一为一周起点
function weekStart(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  const day = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - day)
  return d.getTime()
}

function fmtMD(ts: number): string {
  const d = new Date(ts)
  return d.getMonth() + 1 + '/' + d.getDate()
}

// ---------------- 五维定义 ----------------
const DIM_META = [
  { key: 'moral', label: '品德', color: '#6366f1' },
  { key: 'academic', label: '学业', color: '#8b5cf6' },
  { key: 'physical', label: '身心', color: '#06b6d4' },
  { key: 'aesthetic', label: '审美', color: '#f59e0b' },
  { key: 'labor', label: '劳动', color: '#10b981' }
]

function dimLabel(key: string): string {
  const hit = DIM_META.find((d) => d.key === key)
  return hit ? hit.label : (key || '')
}

const VALENCE_OPTS = [
  { value: 1, label: '积极', tone: 'text-emerald-600' },
  { value: 0, label: '中性', tone: 'text-slate-600' },
  { value: -1, label: '需关注', tone: 'text-amber-600' }
]

// ---------------- ① 头部 ----------------
const student = ref<any>(null)
const profile = ref<any>(null)
const stats = ref<any>({})
const completeness = ref<any>(null)
const relations = ref<any>(null)

const profileLoading = ref(true)
const profileError = ref('')

const studentName = computed(() => pickStr(student.value, ['name']) || '学生')
const studentNo = computed(() => pickStr(student.value, ['studentNo', 'student_no']) || '—')
const petType = computed(() => pickStr(student.value, ['petType', 'pet_type']))
const petLevel = computed(() => {
  const v = pickNum(student.value, ['level', 'petLevel', 'pet_level'], 1)
  const n = v === null ? 1 : v
  return Math.max(1, Math.min(8, Math.round(n)))
})
const totalPoints = computed(() => {
  const v = pickNum(student.value, ['totalPoints', 'total_points'])
  if (v !== null) return v
  const s = pickNum(stats.value, ['totalPoints', 'total_points'])
  return s === null ? 0 : s
})
const badgeCount = computed(() => {
  const v = pickNum(stats.value, ['badgeCount', 'badge_count'])
  if (v !== null) return v
  const r = pickNum(relations.value, ['badgeCount', 'badge_count'])
  return r === null ? 0 : r
})
const petImg = computed(() => (petType.value ? getPetLevelImage(petType.value, petLevel.value) : ''))

// 老师手填的画像基础字段（有才显示）
const personality = computed(() => pickStr(profile.value, ['personality']))
const oneLiner = computed(() => pickStr(profile.value, ['oneLiner', 'one_liner']))

function filledOf(v: any): number | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return v
  return pickNum(v, ['filled', 'count', 'done'])
}

function totalOf(v: any): number | null {
  if (!v || typeof v !== 'object') return null
  return pickNum(v, ['total', 'all'])
}

const completenessPct = computed(() => {
  const c = completeness.value
  if (!c) return null
  const v = pickNum(c, ['pct', 'percent', 'percentage'])
  if (v === null) return null
  return Math.max(0, Math.min(100, Math.round(v)))
})

const greenFilled = computed(() => filledOf(completeness.value && completeness.value.green))
const greenTotal = computed(() => totalOf(completeness.value && completeness.value.green))
const yellowFilled = computed(() => filledOf(completeness.value && completeness.value.yellow))
const yellowTotal = computed(() => totalOf(completeness.value && completeness.value.yellow))

const pctTone = computed(() => {
  const p = completenessPct.value
  if (p === null) return { bar: 'bg-slate-300', text: 'text-slate-400' }
  if (p >= 80) return { bar: 'bg-emerald-500', text: 'text-emerald-600' }
  return { bar: 'bg-amber-400', text: 'text-amber-600' }
})

async function loadProfile() {
  if (!studentId.value) return
  profileLoading.value = true
  profileError.value = ''
  try {
    const res = await withTimeout(api.get('/profile/' + studentId.value), 15000, '档案加载')
    const d = (res && res.data) || {}
    student.value = d.student || null
    profile.value = d.profile || null
    stats.value = d.stats || {}
    completeness.value = d.completeness || null
    relations.value = d.relations || null
  } catch (e) {
    profileError.value = errMsg(e, '档案加载失败')
  } finally {
    profileLoading.value = false
  }
}

// ---------------- ② 五维雷达 ----------------
const dims = ref<Record<string, any>>({})
const dimsLoading = ref(true)
const dimsError = ref('')

const radarValues = computed(() => {
  return DIM_META.map((m) => {
    const d = dims.value[m.key] || {}
    const count = pickNum(d, ['count'], 0) || 0
    const hasData = d.hasData !== undefined && d.hasData !== null ? !!d.hasData : count > 0
    const score = pickNum(d, ['score'], 0) || 0
    return { label: m.label, score: score, hasData: hasData }
  })
})

const missingDims = computed(() => radarValues.value.filter((v) => !v.hasData).map((v) => v.label))

async function loadDimensions() {
  if (!studentId.value) return
  dimsLoading.value = true
  dimsError.value = ''
  try {
    const res = await withTimeout(api.get('/students/' + studentId.value + '/dimensions', { params: { days: 90 } }), 15000, '维度加载')
    const d = (res && res.data) || {}
    dims.value = d.dimensions || {}
  } catch (e) {
    dimsError.value = errMsg(e, '维度数据加载失败')
  } finally {
    dimsLoading.value = false
  }
}

function focusObservation() {
  const el = document.getElementById('obs-box')
  if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  setTimeout(() => {
    if (obsInput.value) obsInput.value.focus()
  }, 260)
}

// ---------------- ④ 事件流 ----------------
interface TimelineItem {
  id: string
  ts: number
  kind: string
  icon: string
  title: string
  detail: string
  valence: number
  dimension: string
  points: number | null
}

const KIND_META: Record<string, { icon: string; label: string; cls: string }> = {
  eval: { icon: '⭐', label: '评价', cls: 'bg-indigo-50 text-indigo-600' },
  attend: { icon: '📋', label: '考勤', cls: 'bg-sky-50 text-sky-600' },
  comment: { icon: '✍️', label: '评语', cls: 'bg-violet-50 text-violet-600' },
  note: { icon: '📔', label: '记事', cls: 'bg-amber-50 text-amber-700' },
  badge: { icon: '🏅', label: '徽章', cls: 'bg-yellow-50 text-yellow-700' },
  pet: { icon: '🐾', label: '宠物', cls: 'bg-emerald-50 text-emerald-600' },
  obs: { icon: '👀', label: '观察', cls: 'bg-teal-50 text-teal-600' }
}

const KIND_CHIPS = [
  { key: 'all', label: '全部', kinds: [] as string[], sign: 0 },
  { key: 'plus', label: '加分', kinds: ['eval'], sign: 1 },
  { key: 'minus', label: '扣分', kinds: ['eval'], sign: -1 },
  { key: 'obs', label: '观察', kinds: ['obs'], sign: 0 },
  { key: 'comment', label: '评语', kinds: ['comment'], sign: 0 },
  { key: 'note', label: '记事', kinds: ['note'], sign: 0 },
  { key: 'badge', label: '徽章', kinds: ['badge'], sign: 0 }
]

const loaded = ref<TimelineItem[]>([])
const timelineTotal = ref(0)
const hasMore = ref(false)
const page = ref(1)
const pageSize = ref(30)
const activeChip = ref('all')
const attentionOnly = ref(false)
const timelineLoading = ref(true)
const timelineMore = ref(false)
const timelineError = ref('')

const activeChipMeta = computed(() => {
  return KIND_CHIPS.find((c) => c.key === activeChip.value) || KIND_CHIPS[0]
})

// 加分/扣分都映射到 eval，按分数正负在客户端再筛一次
const visibleItems = computed(() => {
  const sign = activeChipMeta.value.sign
  if (!sign) return loaded.value
  return loaded.value.filter((it) => {
    const pts = itemPoints(it)
    return sign > 0 ? pts > 0 : pts < 0
  })
})

function itemPoints(it: TimelineItem): number {
  if (it.points !== null && isFinite(it.points)) return it.points
  const m = /^([+-]\d+)/.exec(String(it.title || '').trim())
  if (m) return Number(m[1])
  if (it.valence > 0) return 1
  if (it.valence < 0) return -1
  return 0
}

function normalizeTs(v: any): number {
  let n = Number(v)
  if (!isFinite(n) || n <= 0) return Date.now()
  // 后端若返回秒级时间戳，统一升到毫秒
  if (n < 100000000000) n = n * 1000
  return n
}

function normalizeItem(raw: any): TimelineItem {
  const kind = String((raw && raw.kind) || 'eval')
  const meta = KIND_META[kind] || KIND_META.eval
  return {
    id: String((raw && raw.id) || 'tl-' + Math.random().toString(36).slice(2, 9)),
    ts: normalizeTs(raw && raw.ts),
    kind: kind,
    // 后端给的是语义名（star/clock/…），图标一律用前端 emoji，别把名字渲染出来
    icon: meta.icon,
    title: String((raw && raw.title) || ''),
    detail: String((raw && raw.detail) || ''),
    valence: Number((raw && raw.valence) || 0),
    dimension: String((raw && raw.dimension) || ''),
    points: raw && raw.points !== undefined && raw.points !== null ? Number(raw.points) : null
  }
}

async function loadTimeline(reset: boolean) {
  if (!studentId.value) return
  if (reset) {
    page.value = 1
    timelineLoading.value = true
  } else {
    timelineMore.value = true
  }
  timelineError.value = ''
  const chip = activeChipMeta.value
  const params: Record<string, any> = { page: page.value, pageSize: pageSize.value }
  if (chip.kinds.length) params.kinds = chip.kinds.join(',')
  if (attentionOnly.value) params.valence = -1
  try {
    const res = await withTimeout(
      api.get('/students/' + studentId.value + '/timeline', { params: params }),
      15000,
      '时间线加载'
    )
    const d = (res && res.data) || {}
    const items: TimelineItem[] = Array.isArray(d.items) ? d.items.map(normalizeItem) : []
    loaded.value = reset ? items : loaded.value.concat(items)
    timelineTotal.value = pickNum(d, ['total'], loaded.value.length) || 0
    hasMore.value = !!d.hasMore
  } catch (e) {
    timelineError.value = errMsg(e, '时间线加载失败')
  } finally {
    timelineLoading.value = false
    timelineMore.value = false
  }
}

function loadMore() {
  if (!hasMore.value || timelineLoading.value || timelineMore.value) return
  page.value = page.value + 1
  loadTimeline(false)
}

function pickChip(key: string) {
  if (activeChip.value === key) return
  activeChip.value = key
  loadTimeline(true)
}

function toggleAttention() {
  attentionOnly.value = !attentionOnly.value
  loadTimeline(true)
}

function onPageSizeChange() {
  loadTimeline(true)
}

const weekSummary = computed(() => {
  let plus = 0
  let minus = 0
  let obs = 0
  for (let i = 0; i < loaded.value.length; i++) {
    const it = loaded.value[i]
    const pts = itemPoints(it)
    if (it.kind === 'eval') {
      if (pts > 0) plus += pts
      else if (pts < 0) minus += pts
    }
    if (it.kind === 'obs') obs += 1
  }
  return { plus: plus, minus: minus, obs: obs }
})

// ---------------- ③ 趋势 + 出勤热力 ----------------
const weeklyPoints = computed(() => {
  const base = weekStart(Date.now())
  const buckets: { start: number; value: number }[] = []
  for (let i = 7; i >= 0; i--) {
    buckets.push({ start: base - i * 7 * 86400000, value: 0 })
  }
  for (let i = 0; i < loaded.value.length; i++) {
    const it = loaded.value[i]
    if (it.kind !== 'eval') continue
    const k = weekStart(it.ts)
    for (let j = 0; j < buckets.length; j++) {
      if (buckets[j].start === k) {
        buckets[j].value += itemPoints(it)
        break
      }
    }
  }
  return buckets.map((b) => ({ label: fmtMD(b.start), value: b.value }))
})

const trendPoints = computed(() => weeklyPoints.value)

const thisWeek = computed(() => {
  const v = pickNum(stats.value, ['weekPoints', 'week_points', 'thisWeekPoints', 'this_week_points'])
  if (v !== null) return v
  const w = weeklyPoints.value
  return w.length ? w[w.length - 1].value : 0
})

const lastWeek = computed(() => {
  const v = pickNum(stats.value, ['prevWeekPoints', 'prev_week_points', 'lastWeekPoints', 'last_week_points'])
  if (v !== null) return v
  const w = weeklyPoints.value
  return w.length >= 2 ? w[w.length - 2].value : 0
})

const weekDelta = computed(() => thisWeek.value - lastWeek.value)

const weekDeltaMeta = computed(() => {
  if (weekDelta.value > 0) return { arrow: '▲', text: '本周比上周多 ' + weekDelta.value + ' 分', cls: 'text-emerald-600' }
  if (weekDelta.value < 0) return { arrow: '▼', text: '本周比上周少 ' + Math.abs(weekDelta.value) + ' 分', cls: 'text-rose-500' }
  return { arrow: '—', text: '与上周持平', cls: 'text-slate-400' }
})

const attendItems = computed(() => loaded.value.filter((it) => it.kind === 'attend'))

const heatDays = computed(() => {
  if (!attendItems.value.length) return []
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const startMs = today.getTime() - 29 * 86400000
  const map: Record<string, string> = {}
  for (let i = 0; i < attendItems.value.length; i++) {
    const it = attendItems.value[i]
    const d = new Date(it.ts)
    if (isNaN(d.getTime())) continue
    if (d.getTime() < startMs) continue
    map[ymd(d)] = (it.title || '') + ' ' + (it.detail || '')
  }
  const out: { date: string; status: string }[] = []
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000)
    const key = ymd(d)
    out.push({ date: key, status: map[key] || '' })
  }
  return out
})

// ---------------- ⑤ 观察速记 ----------------
const obsContent = ref('')
const obsDimension = ref('academic')
const obsValence = ref(1)
const obsSaving = ref(false)
const obsInput = ref<HTMLInputElement | null>(null)

function iconForDimension(key: string): string {
  if (key === 'moral') return '🤝'
  if (key === 'academic') return '📖'
  if (key === 'physical') return '🏃'
  if (key === 'aesthetic') return '🎨'
  if (key === 'labor') return '🧹'
  return '👀'
}

async function saveObservation() {
  const content = obsContent.value.trim()
  if (!content) {
    toast.warning('先写一句观察再记')
    return
  }
  if (!studentId.value) return
  if (obsSaving.value) return
  obsSaving.value = true
  const v = obsValence.value
  const tag = v > 0 ? '积极' : v < 0 ? '需关注' : '中性'
  try {
    const res = await withTimeout(
      api.post('/students/' + studentId.value + '/observations', {
        dimension: obsDimension.value,
        tag: tag,
        content: content,
        valence: v
      }),
      15000,
      '观察保存'
    )
    const saved = (res && res.data && (res.data.item || res.data.observation)) || null
    const item = normalizeItem(
      saved || {
        id: 'local-' + Date.now(),
        ts: Date.now(),
        kind: 'obs',
        icon: iconForDimension(obsDimension.value),
        title: content,
        detail: tag,
        valence: v,
        dimension: obsDimension.value
      }
    )
    loaded.value = [item].concat(loaded.value)
    obsContent.value = ''
    toast.success('已记一笔，已进入时间线')
    if (activeChip.value !== 'all' && activeChip.value !== 'obs') {
      activeChip.value = 'all'
    }
  } catch (e) {
    toast.error(errMsg(e, '观察保存失败'))
  } finally {
    obsSaving.value = false
  }
}

// ---------------- ⑥ AI 画像 ----------------
interface AiProfile {
  content: string
  facts: string[]
  model: string
  configured: boolean
}

const aiOpen = ref(false)
const aiLoading = ref(false)
const aiError = ref('')
const aiProfile = ref<AiProfile | null>(null)
const aiConfirming = ref(false)

function normalizeFacts(raw: any): string[] {
  if (!raw) return []
  if (typeof raw === 'string') return [raw]
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const f = raw[i]
    if (f === null || f === undefined) continue
    if (typeof f === 'string') out.push(f)
    else out.push(pickStr(f, ['text', 'content', 'title', 'fact']) || String(f))
  }
  return out
}

async function generateAiProfile() {
  if (!studentId.value || aiLoading.value) return
  aiLoading.value = true
  aiError.value = ''
  try {
    const res = await withTimeout(
      api.post('/students/' + studentId.value + '/ai/profile', {}),
      30000,
      '画像生成'
    )
    const d = (res && res.data) || {}
    aiProfile.value = {
      content: String(d.content || ''),
      facts: normalizeFacts(d.facts),
      model: String(d.model || ''),
      configured: d.configured !== false
    }
    aiOpen.value = true
  } catch (e) {
    aiError.value = errMsg(e, '画像生成失败')
    toast.error(aiError.value)
  } finally {
    aiLoading.value = false
  }
}

function discardAiProfile() {
  aiProfile.value = null
  aiOpen.value = false
}

async function confirmAiProfile() {
  const p = aiProfile.value
  if (!p || aiConfirming.value) return
  aiConfirming.value = true
  try {
    await withTimeout(
      api.post('/students/' + studentId.value + '/ai/confirm', {
        content: p.content,
        model: p.model,
        facts: p.facts
      }),
      20000,
      '存档'
    )
    toast.success('画像已存档')
    aiProfile.value = null
    aiOpen.value = false
    loadTimeline(true)
  } catch (e) {
    toast.error(errMsg(e, '存档失败'))
  } finally {
    aiConfirming.value = false
  }
}

// ---------------- ⑦ 因材施教建议 ----------------
interface Suggestion {
  id: string
  title: string
  action: string
  dimension: string
  evidence: string[]
}

const suggestions = ref<Suggestion[]>([])
const sugLoading = ref(false)
const sugError = ref('')
const sugBusy = ref('')

async function generateSuggestions() {
  if (!studentId.value || sugLoading.value) return
  sugLoading.value = true
  sugError.value = ''
  try {
    const res = await withTimeout(
      api.post('/students/' + studentId.value + '/ai/suggestions', {}),
      30000,
      '建议生成'
    )
    const d = (res && res.data) || {}
    const list: Suggestion[] = Array.isArray(d.suggestions) ? d.suggestions : []
    suggestions.value = list.map((s: any, i: number) => ({
      id: String(s.id || 'sug-' + i),
      title: String(s.title || ''),
      action: String(s.action || ''),
      dimension: String(s.dimension || ''),
      evidence: normalizeFacts(s.evidence)
    }))
    if (!suggestions.value.length) toast.info('暂无新建议')
  } catch (e) {
    sugError.value = errMsg(e, '建议生成失败')
    toast.error(sugError.value)
  } finally {
    sugLoading.value = false
  }
}

async function acceptSuggestion(id: string, dimension?: string, dimensionName?: string, action?: string) {
  if (sugBusy.value) return
  sugBusy.value = id
  try {
    await withTimeout(api.post('/ai/suggestions/' + id + '/accept', {
      dimension: dimension || undefined,
      dimensionName: dimensionName || undefined,
      content: action ? '跟进：' + action : undefined
    }), 15000, '采纳')
    suggestions.value = suggestions.value.filter((s) => s.id !== id)
    toast.success('已采纳，跟进记录可稍后回填到时间线')
    loadTimeline(true)
  } catch (e) {
    toast.error(errMsg(e, '采纳失败'))
  } finally {
    sugBusy.value = ''
  }
}

async function dismissSuggestion(id: string) {
  if (sugBusy.value) return
  sugBusy.value = id
  try {
    await withTimeout(api.post('/ai/suggestions/' + id + '/dismiss', {}), 15000, '忽略')
    suggestions.value = suggestions.value.filter((s) => s.id !== id)
    toast.info('已忽略该建议')
  } catch (e) {
    toast.error(errMsg(e, '操作失败'))
  } finally {
    sugBusy.value = ''
  }
}

// ---------------- ⑧ 关系 ----------------
const groupInfo = computed(() => {
  const r = relations.value || {}
  const g = r.group || (Array.isArray(r.groups) && r.groups.length ? r.groups[0] : null)
  const name = pickStr(g, ['name', 'title']) || pickStr(r, ['groupName', 'group_name'])
  const color = pickStr(g, ['color', 'colorHex', 'color_hex']) || pickStr(r, ['groupColor', 'group_color'])
  return { name: name, color: color }
})

const seatText = computed(() => {
  const r = relations.value || {}
  const s = r.seat || null
  let label = pickStr(s, ['label', 'name']) || pickStr(r, ['seatLabel', 'seat_label', 'seatNo', 'seat_no'])
  if (!label && s) {
    const row = pickNum(s, ['row'], 0) || 0
    const col = pickNum(s, ['col', 'column'], 0) || 0
    if (row && col) label = row + ' 排 ' + col + ' 座'
  }
  return label
})

const dutyList = computed<string[]>(() => {
  const r = relations.value || {}
  const raw = r.duty || r.duties || r.dutyPosts || r.duty_posts || null
  if (Array.isArray(raw)) {
    return raw
      .map((x: any) => {
        if (typeof x === 'string') return x
        const post = pickStr(x, ['post', 'name', 'title'])
        const day = pickStr(x, ['day', 'weekday', 'when'])
        if (post && day) return post + '·' + day
        return post || day
      })
      .filter((s: string) => !!s)
  }
  const one = pickStr(r, ['dutyPost', 'duty_post', 'duty'])
  return one ? [one] : []
})

const shareInfo = computed<{ status: string; text: string; url: string }>(() => {
  const r = relations.value || {}
  const raw = r.shareLink || r.share_link || r.reportLink || r.report_link || r.share || null
  if (!raw) {
    const st = pickStr(r, ['shareStatus', 'share_status'])
    if (st === 'active' || st === 'valid') return { status: 'active', text: '有效', url: '' }
    if (st === 'expired') return { status: 'expired', text: '已过期', url: '' }
    return { status: 'none', text: '未生成', url: '' }
  }
  if (typeof raw === 'string') {
    const expired = raw === 'expired' || raw === 'invalid'
    return {
      status: expired ? 'expired' : 'active',
      text: expired ? '已过期' : '有效',
      url: expired ? '' : raw
    }
  }
  const revoked = !!raw.revoked
  const expiresAt = pickNum(raw, ['expiresAt', 'expires_at', 'expire_at'], 0) || 0
  const expired = revoked || (expiresAt > 0 && expiresAt < Date.now())
  const token = pickStr(raw, ['token'])
  const url = pickStr(raw, ['url', 'link']) || (token ? '/report/' + token : '')
  return {
    status: expired ? 'expired' : 'active',
    text: expired ? '已过期' : '有效',
    url: expired ? '' : url
  }
})

const shareTone = computed(() => {
  if (shareInfo.value.status === 'active') return 'bg-emerald-50 text-emerald-600'
  if (shareInfo.value.status === 'expired') return 'bg-amber-50 text-amber-600'
  return 'bg-slate-100 text-slate-400'
})

// ---------------- 弹窗 / 生命周期 ----------------
const showEditor = ref(false)
const petImgBroken = ref(false)

function onProfileSaved(p: Record<string, any>) {
  profile.value = Object.assign({}, profile.value || {}, p)
  loadProfile()
}

function goBack() {
  router.push('/admin/students')
}

function reloadAll() {
  loaded.value = []
  loadProfile()
  loadDimensions()
  loadTimeline(true)
}

onMounted(() => {
  reloadAll()
})

watch(studentId, () => {
  reloadAll()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 缺少学生 ID -->
    <div v-if="!studentId" class="bg-white rounded-2xl p-8 text-center text-slate-400 text-sm">
      缺少学生 ID，请从「学生管理」列表进入。
      <button class="ml-2 text-indigo-500" @click="goBack">返回列表</button>
    </div>

    <template v-else>
      <!-- ① 头部 -->
      <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
        <div v-if="profileLoading" class="flex items-center gap-4 animate-pulse">
          <div class="w-16 h-16 rounded-2xl bg-slate-100"></div>
          <div class="flex-1 space-y-2">
            <div class="h-4 w-40 bg-slate-100 rounded"></div>
            <div class="h-3 w-64 bg-slate-100 rounded"></div>
          </div>
        </div>

        <div v-else-if="profileError" class="flex items-center justify-between">
          <span class="text-sm text-rose-500">{{ profileError }}</span>
          <button class="text-sm text-indigo-500" @click="loadProfile">重试</button>
        </div>

        <div v-else class="flex flex-wrap items-start gap-4">
          <!-- 宠物头像 -->
          <div class="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-indigo-50 flex items-center justify-center overflow-hidden shrink-0">
            <img v-if="petImg && !petImgBroken" :src="petImg" class="w-full h-full object-contain" alt="" @error="petImgBroken = true" />
            <span v-else class="text-3xl">🐾</span>
          </div>

          <div class="flex-1 min-w-[220px]">
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="text-xl font-black text-slate-800">{{ studentName }}</h1>
              <span v-if="petType" class="text-[11px] px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-600">Lv.{{ petLevel }}</span>
              <span class="text-xs text-slate-400">学号 {{ studentNo }}</span>
            </div>
            <div class="flex flex-wrap items-center gap-4 mt-2 text-sm">
              <span class="text-slate-700">积分 <b class="text-indigo-600">{{ totalPoints }}</b></span>
              <span class="text-slate-700">徽章 <b class="text-amber-600">{{ badgeCount }}</b></span>
              <span class="text-slate-400 text-xs">{{ profile && (profile.nickname || profile.strengths) ? (profile.nickname ? '“' + profile.nickname + '”' : '') : '' }}</span>
            </div>

            <!-- 老师手填：一句话点评 + 性格特点（有才显示） -->
            <div v-if="oneLiner || personality" class="mt-2 space-y-0.5">
              <p v-if="oneLiner" class="text-sm font-semibold text-indigo-600">“{{ oneLiner }}”</p>
              <p v-if="personality" class="text-[11px] text-slate-500 leading-relaxed">
                <span class="text-slate-400">性格特点：</span>{{ personality }}
              </p>
            </div>

            <!-- 档案完整度 -->
            <div class="mt-3 max-w-lg">
              <div class="flex items-center justify-between text-[11px]">
                <span class="text-slate-400">档案完整度</span>
                <span :class="pctTone.text" class="font-semibold">
                  {{ completenessPct === null ? '—' : completenessPct + '%' }}
                </span>
              </div>
              <div class="h-1.5 mt-1 rounded-full bg-slate-100 overflow-hidden">
                <div class="h-full rounded-full transition-all"
                     :class="pctTone.bar"
                     :style="{ width: (completenessPct === null ? 0 : completenessPct) + '%' }"></div>
              </div>
              <div class="flex flex-wrap items-center gap-3 mt-1 text-[10px] text-slate-400">
                <span v-if="greenFilled !== null" class="flex items-center gap-1">
                  <i class="inline-block w-2 h-2 rounded-full bg-emerald-500"></i>
                  绿字段 {{ greenFilled }}<template v-if="greenTotal !== null">/{{ greenTotal }}</template>
                </span>
                <span v-if="yellowFilled !== null" class="flex items-center gap-1">
                  <i class="inline-block w-2 h-2 rounded-full bg-amber-400"></i>
                  黄字段 {{ yellowFilled }}<template v-if="yellowTotal !== null">/{{ yellowTotal }}</template>
                </span>
                <span v-if="completenessPct !== null && completenessPct < 80" class="text-amber-500">建议补全档案后再看画像</span>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <router-link
              :to="'/admin/students/' + studentId + '/report'"
              class="px-3 py-2 rounded-lg text-sm bg-emerald-500 text-white"
            >🖨 成长报告</router-link>
            <button class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white" @click="showEditor = true">编辑档案</button>
            <button class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600" @click="goBack">返回列表</button>
          </div>
        </div>
      </section>

      <!-- ② 雷达 + ③ 趋势/出勤 -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <!-- 雷达 -->
        <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
          <div class="flex items-start justify-between">
            <div>
              <h2 class="font-bold text-slate-800 text-sm">五维发展</h2>
              <p class="text-[11px] text-slate-400 mt-0.5">与全班对比的百分位，不排名</p>
            </div>
            <span class="text-[10px] text-slate-300">近 90 天</span>
          </div>

          <div v-if="dimsLoading" class="h-56 flex items-center justify-center text-xs text-slate-400">加载中…</div>
          <div v-else-if="dimsError" class="h-56 flex flex-col items-center justify-center gap-2">
            <span class="text-xs text-rose-500">{{ dimsError }}</span>
            <button class="text-xs text-indigo-500" @click="loadDimensions">重试</button>
          </div>
          <template v-else>
            <RadarChart :values="radarValues" :size="290" />
            <div v-if="missingDims.length" class="mt-1 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400">
              <span>{{ missingDims.join('、') }}：数据不足</span>
              <button class="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-600" @click="focusObservation">去补观察</button>
            </div>
          </template>
        </section>

        <!-- 趋势 + 出勤 -->
        <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
          <div class="flex items-start justify-between">
            <div>
              <h2 class="font-bold text-slate-800 text-sm">增值趋势（近 8 周）</h2>
              <p class="text-[11px] text-slate-400 mt-0.5">与自己比，看进步程度</p>
            </div>
            <span class="text-xs font-semibold" :class="weekDeltaMeta.cls">
              {{ weekDeltaMeta.arrow }} 本周 {{ thisWeek > 0 ? '+' : '' }}{{ thisWeek }}
            </span>
          </div>

          <div class="mt-2">
            <TrendChart :points="trendPoints" unit="分" />
          </div>
          <p class="text-[11px] mt-1" :class="weekDeltaMeta.cls">{{ weekDeltaMeta.text }}</p>

          <div class="mt-3 pt-3 border-t border-slate-100">
            <div class="flex items-center justify-between">
              <h3 class="text-xs font-bold text-slate-600">出勤热力（近 30 天）</h3>
              <span v-if="!attendItems.length" class="text-[10px] text-slate-300">暂无考勤记录</span>
            </div>
            <div class="mt-2">
              <Heatmap :days="heatDays" />
            </div>
          </div>
        </section>
      </div>

      <!-- ⑤ 观察速记（位于时间线顶部） -->
      <section id="obs-box" class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
        <div class="flex items-center justify-between mb-2">
          <h2 class="font-bold text-slate-800 text-sm">观察速记</h2>
          <span class="text-[11px] text-slate-400">
            随手一记，直接进五维与时间线 ·
            <span class="text-emerald-600">「进步/亮点」会进家长周报</span>，
            <span class="text-amber-600">「需关注」不会</span>
          </span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <select v-model="obsDimension" class="border border-slate-200 rounded-lg px-2 py-2 text-sm bg-white">
            <option v-for="d in DIM_META" :key="d.key" :value="d.key">{{ d.label }}</option>
          </select>
          <div class="flex items-center rounded-lg border border-slate-200 overflow-hidden">
            <button v-for="v in VALENCE_OPTS" :key="v.value" type="button"
                    class="px-3 py-2 text-xs"
                    :class="obsValence === v.value ? 'bg-indigo-500 text-white' : 'bg-white text-slate-500'"
                    @click="obsValence = v.value">{{ v.label }}</button>
          </div>
          <input ref="obsInput" v-model="obsContent" maxlength="200"
                 placeholder="例：主动帮同学捡文具，还提醒同桌坐好"
                 class="flex-1 min-w-[200px] border border-slate-200 rounded-lg px-3 py-2 text-sm"
                 @keyup.enter="saveObservation" />
          <button class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
                  :disabled="obsSaving || !obsContent.trim()" @click="saveObservation">
            {{ obsSaving ? '记录中…' : '记一笔' }}
          </button>
        </div>
      </section>

      <!-- ④ 事件流时间线 -->
      <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="font-bold text-slate-800 text-sm">成长事件流</h2>
          <span class="text-[11px] text-slate-400">
            共 {{ timelineTotal }} 条
            <template v-if="loaded.length">· 已展示 +{{ weekSummary.plus }}/{{ weekSummary.minus }}、观察 {{ weekSummary.obs }} 条</template>
          </span>

          <div class="ml-auto flex items-center gap-2">
            <label class="flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer select-none">
              <input type="checkbox" :checked="attentionOnly" @change="toggleAttention" />
              只看需关注
            </label>
            <select v-model.number="pageSize" class="border border-slate-200 rounded-lg px-2 py-1.5 text-[11px] bg-white" @change="onPageSizeChange">
              <option :value="20">每页 20</option>
              <option :value="30">每页 30</option>
              <option :value="50">每页 50</option>
              <option :value="100">每页 100</option>
            </select>
          </div>
        </div>

        <!-- 筛选 chips -->
        <div class="flex flex-wrap gap-1.5 mt-3">
          <button v-for="c in KIND_CHIPS" :key="c.key"
                  class="px-2.5 py-1 rounded-lg text-xs"
                  :class="activeChip === c.key ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
                  @click="pickChip(c.key)">{{ c.label }}</button>
        </div>

        <!-- 列表 -->
        <div v-if="timelineLoading" class="py-12 text-center text-xs text-slate-400">时间线加载中…</div>
        <div v-else-if="timelineError" class="py-12 text-center">
          <p class="text-xs text-rose-500">{{ timelineError }}</p>
          <button class="mt-2 text-xs text-indigo-500" @click="loadTimeline(true)">重试</button>
        </div>
        <div v-else-if="!visibleItems.length" class="py-12 text-center text-xs text-slate-400">
          <template v-if="attentionOnly">没有「需关注」记录，很好。</template>
          <template v-else>该筛选条件下还没有记录，先用上方「观察速记」记一笔。</template>
        </div>
        <ul v-else class="mt-3 divide-y divide-slate-50">
          <li v-for="it in visibleItems" :key="it.id" class="py-2.5 flex items-start gap-3">
            <span class="w-7 h-7 rounded-lg flex items-center justify-center text-sm shrink-0"
                  :class="(KIND_META[it.kind] || KIND_META.eval).cls">
              {{ it.icon || (KIND_META[it.kind] || KIND_META.eval).icon }}
            </span>
            <div class="flex-1 min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-[11px] text-slate-400">{{ fmtDateTime(it.ts) }}</span>
                <span class="text-[10px] px-1.5 py-0.5 rounded"
                      :class="(KIND_META[it.kind] || KIND_META.eval).cls">{{ (KIND_META[it.kind] || KIND_META.eval).label }}</span>
                <span v-if="it.dimension" class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">{{ dimLabel(it.dimension) }}</span>
                <span v-if="it.kind === 'eval'" class="text-[11px] font-semibold"
                      :class="itemPoints(it) >= 0 ? 'text-emerald-600' : 'text-rose-500'">
                  {{ itemPoints(it) > 0 ? '+' : '' }}{{ itemPoints(it) }}
                </span>
              </div>
              <p class="text-sm text-slate-700 mt-0.5 break-words">{{ it.title }}</p>
              <p v-if="it.detail" class="text-[11px] text-slate-400 mt-0.5 break-words">{{ it.detail }}</p>
            </div>
          </li>
        </ul>

        <div v-if="hasMore && !timelineLoading" class="mt-3 text-center">
          <button class="px-4 py-2 rounded-lg text-xs border border-slate-200 text-slate-600 disabled:opacity-40"
                  :disabled="timelineMore" @click="loadMore">{{ timelineMore ? '加载中…' : '加载更多' }}</button>
        </div>
      </section>

      <!-- ⑥ AI 画像 + ⑦ 因材施教 -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <!-- AI 画像 -->
        <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
          <div class="flex items-start justify-between">
            <div>
              <h2 class="font-bold text-slate-800 text-sm">
                {{ aiProfile && !aiProfile.configured ? '本地画像（未开启 AI）' : 'AI 画像' }}
              </h2>
              <p class="text-[11px] text-slate-400 mt-0.5">只汇总已有记录，教师确认后才存档</p>
            </div>
            <button class="px-3 py-1.5 rounded-lg text-xs bg-indigo-500 text-white disabled:opacity-40"
                    :disabled="aiLoading" @click="generateAiProfile">
              {{ aiLoading ? '生成中…' : (aiProfile ? '重新生成' : '生成画像') }}
            </button>
          </div>

          <div v-if="aiError" class="mt-3 text-xs text-rose-500">{{ aiError }}</div>

          <div v-if="aiLoading" class="mt-4 space-y-2 animate-pulse">
            <div class="h-3 bg-slate-100 rounded w-full"></div>
            <div class="h-3 bg-slate-100 rounded w-5/6"></div>
            <div class="h-3 bg-slate-100 rounded w-2/3"></div>
          </div>

          <div v-else-if="aiProfile && aiOpen" class="mt-3">
            <p class="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">{{ aiProfile.content }}</p>

            <div v-if="aiProfile.facts.length" class="mt-3 rounded-xl bg-slate-50 p-3">
              <div class="text-[11px] font-semibold text-slate-500 mb-1">引用事实（{{ aiProfile.facts.length }} 条，可溯源）</div>
              <ul class="space-y-0.5">
                <li v-for="(f, i) in aiProfile.facts" :key="'fact-' + i" class="text-[11px] text-slate-500 leading-relaxed">
                  <span class="text-slate-400 mr-1">[{{ i + 1 }}]</span>{{ f }}
                </li>
              </ul>
            </div>

            <div class="flex items-center gap-2 mt-3">
              <button class="px-3 py-1.5 rounded-lg text-xs bg-emerald-500 text-white disabled:opacity-40"
                      :disabled="aiConfirming" @click="confirmAiProfile">
                {{ aiConfirming ? '存档中…' : '确认存档' }}
              </button>
              <button class="px-3 py-1.5 rounded-lg text-xs bg-slate-100 text-slate-600" :disabled="aiConfirming" @click="discardAiProfile">放弃</button>
              <span v-if="aiProfile.model" class="text-[10px] text-slate-300 ml-auto">{{ aiProfile.model }}</span>
            </div>
          </div>

          <div v-else class="mt-4 rounded-xl border border-dashed border-slate-200 py-8 text-center text-[11px] text-slate-400">
            点「生成画像」，AI 只会整理已有记录；确认前不会存档，也不会展示给学生/家长。
          </div>
        </section>

        <!-- 因材施教建议 -->
        <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
          <div class="flex items-start justify-between">
            <div>
              <h2 class="font-bold text-slate-800 text-sm">因材施教建议</h2>
              <p class="text-[11px] text-slate-400 mt-0.5">采纳后生成跟进待办，不做自动标签</p>
            </div>
            <button class="px-3 py-1.5 rounded-lg text-xs bg-indigo-500 text-white disabled:opacity-40"
                    :disabled="sugLoading" @click="generateSuggestions">
              {{ sugLoading ? '生成中…' : '生成建议' }}
            </button>
          </div>

          <div v-if="sugError" class="mt-3 text-xs text-rose-500">{{ sugError }}</div>

          <div v-if="sugLoading" class="mt-4 space-y-2 animate-pulse">
            <div class="h-14 bg-slate-100 rounded-xl"></div>
            <div class="h-14 bg-slate-100 rounded-xl"></div>
          </div>

          <ul v-else-if="suggestions.length" class="mt-3 space-y-2">
            <li v-for="s in suggestions" :key="s.id" class="rounded-xl border border-slate-100 p-3">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <p class="text-sm text-slate-700 font-medium">{{ s.title }}</p>
                  <p v-if="s.action" class="text-[11px] text-slate-500 mt-1">{{ s.action }}</p>
                  <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
                    <span v-if="s.dimension" class="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600">{{ dimLabel(s.dimension) }}</span>
                    <span v-for="(e, i) in s.evidence" :key="'ev-' + i" class="text-[10px] text-slate-400">· {{ e }}</span>
                  </div>
                </div>
                <div class="flex flex-col gap-1 shrink-0">
                  <button class="px-2.5 py-1 rounded-md text-[11px] bg-emerald-50 text-emerald-600 disabled:opacity-40"
                          :disabled="sugBusy === s.id" @click="acceptSuggestion(s.id, s.dimension, dimLabel(s.dimension), s.action)">采纳</button>
                  <button class="px-2.5 py-1 rounded-md text-[11px] bg-slate-100 text-slate-500 disabled:opacity-40"
                          :disabled="sugBusy === s.id" @click="dismissSuggestion(s.id)">忽略</button>
                </div>
              </div>
            </li>
          </ul>

          <div v-else class="mt-4 rounded-xl border border-dashed border-slate-200 py-8 text-center text-[11px] text-slate-400">
            点「生成建议」，会结合五维弱项与档案兴趣给出 2-3 条可执行建议。
          </div>
        </section>
      </div>

      <!-- ⑧ 关系卡 -->
      <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
        <h2 class="font-bold text-slate-800 text-sm mb-3">关系与安排</h2>
        <div v-if="profileLoading" class="h-16 flex items-center justify-center text-xs text-slate-400">加载中…</div>
        <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <!-- 小组 -->
          <div class="rounded-xl border border-slate-100 p-3">
            <div class="text-[11px] text-slate-400 mb-1">小组</div>
            <div v-if="groupInfo.name" class="flex items-center gap-2">
              <i class="inline-block w-2.5 h-2.5 rounded-full"
                 :style="{ backgroundColor: groupInfo.color || '#a5b4fc' }"></i>
              <span class="text-sm text-slate-700">{{ groupInfo.name }}</span>
            </div>
            <span v-else class="text-sm text-slate-400">未分组</span>
          </div>

          <!-- 座位 -->
          <div class="rounded-xl border border-slate-100 p-3">
            <div class="text-[11px] text-slate-400 mb-1">座位号</div>
            <span class="text-sm" :class="seatText ? 'text-slate-700' : 'text-slate-400'">{{ seatText || '未排座' }}</span>
          </div>

          <!-- 值日 -->
          <div class="rounded-xl border border-slate-100 p-3">
            <div class="text-[11px] text-slate-400 mb-1">值日岗位</div>
            <div v-if="dutyList.length" class="flex flex-wrap gap-1">
              <span v-for="(d, i) in dutyList" :key="'duty-' + i" class="text-[11px] px-1.5 py-0.5 rounded bg-sky-50 text-sky-600">{{ d }}</span>
            </div>
            <span v-else class="text-sm text-slate-400">未安排</span>
          </div>

          <!-- 家长周报链接 -->
          <div class="rounded-xl border border-slate-100 p-3">
            <div class="text-[11px] text-slate-400 mb-1">家长周报链接</div>
            <div class="flex items-center gap-2">
              <span class="text-[11px] px-1.5 py-0.5 rounded" :class="shareTone">{{ shareInfo.text }}</span>
              <a v-if="shareInfo.url" :href="shareInfo.url" target="_blank" class="text-[11px] text-indigo-500">打开</a>
            </div>
          </div>
        </div>
      </section>
    </template>

    <!-- 档案编辑弹窗 -->
    <ProfileEditor
      v-if="showEditor && studentId"
      :student-id="studentId"
      :student-name="studentName"
      :profile="profile"
      @close="showEditor = false"
      @saved="onProfileSaved"
    />
  </div>
</template>
