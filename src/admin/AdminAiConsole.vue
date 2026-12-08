<script setup lang="ts">
// AI 助手：速记解析 / 批量评语 / 班级问答
// 路由：/admin/ai-console（见 src/router/index.ts）
// 兼容基线：Chromium 60-80，不使用 replaceAll / structuredClone / AbortSignal / Array.at
// 兜底原则：AI 未配置时后端全部走本地规则，本页照常可用，不白屏
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

const aiStatus = ref<{ configured: boolean; model: string } | null>(null)

async function loadAiStatus() {
  try {
    const res = await api.get('/ai/config')
    aiStatus.value = { configured: !!res.data?.configured, model: res.data?.model || '' }
  } catch {
    aiStatus.value = null
  }
}

interface Student {
  id: string
  name: string
  studentNo?: string | null
  isDemo?: number
}

interface Candidate {
  key: number
  studentId: string
  dimension: string
  valence: number
  content: string
  confidence: number
}

interface CommentResult {
  studentId: string
  name: string
  content: string
  model: string
  error?: string
}

interface AskRow {
  label: string
  value: string
  studentId?: string
}

interface AskResult {
  intent: string
  answer: string
  rows: AskRow[]
  suggestions: string[]
  model?: string
  configured?: boolean
  dimension?: string | null
}

const router = useRouter()
const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const DIM_OPTS = [
  { value: 'moral', label: '品德' },
  { value: 'academic', label: '学业' },
  { value: 'physical', label: '身心' },
  { value: 'aesthetic', label: '审美' },
  { value: 'labor', label: '劳动' }
]

const VALENCE_OPTS = [
  { value: 1, label: '积极' },
  { value: 0, label: '中性' },
  { value: -1, label: '需关注' }
]

const TONE_OPTS = ['温和', '鼓励', '严格']

const INTENT_LABELS: Record<string, string> = {
  unseen_2w: '近两周未评价',
  top_points: '积分最高',
  low_points: '积分最低',
  dimension_gap: '维度记录不足',
  attendance: '考勤异常',
  student_profile: '学生画像',
  unknown: '未识别'
}

const ASK_EXAMPLES = [
  '近两周谁没有评价记录？',
  '近 30 天积分最高的是谁？',
  '近 30 天积分最低的是谁？',
  '谁品德维度记录不足？',
  '近 30 天考勤情况怎么样？'
]

const MAX_BATCH = 10

const activeTab = ref<'capture' | 'comments' | 'ask'>('capture')
const aiConfigured = ref<boolean | null>(null)

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------
function errMsg(e: any, fallback: string): string {
  if (e && e.response && e.response.data && e.response.data.error) return String(e.response.data.error)
  if (e && e.message) return String(e.message)
  return fallback
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(label + '超时，请重试')), ms)
    })
  ])
}

const configuredText = computed(() => {
  if (aiStatus.value) {
    return aiStatus.value.configured ? `AI 已启用 · ${aiStatus.value.model}` : 'AI 未启用 · 本地规则兜底'
  }
  if (aiConfigured.value === null) return 'AI 状态未知（首次调用后显示）'
  return aiConfigured.value ? '已配置 AI' : '未配置 AI · 本地规则兜底'
})

// ---------------------------------------------------------------------------
// 班级 / 学生
// ---------------------------------------------------------------------------
const students = ref<Student[]>([])
const studentsLoading = ref(false)
const studentsError = ref('')

const hasClass = computed(() => !!currentClassId.value)

async function loadStudents() {
  if (!currentClassId.value) {
    students.value = []
    studentsLoading.value = false
    return
  }
  studentsLoading.value = true
  studentsError.value = ''
  try {
    const res = await withTimeout(api.get('/admin/students/' + currentClassId.value), 15000, '学生列表加载')
    const list = (res && res.data && res.data.students) || []
    students.value = list.filter((s: Student) => !s.isDemo)
  } catch (e) {
    studentsError.value = errMsg(e, '学生列表加载失败')
    students.value = []
  } finally {
    studentsLoading.value = false
  }
}

// 班级切换：清空三个 tab 的临时结果
watch(currentClassId, () => {
  candidates.value = []
  captureText.value = ''
  commentResults.value = []
  selectedIds.value = []
  askResult.value = null
  askQuestion.value = ''
  loadStudents().then(() => initDefaultSelection())
})

function initDefaultSelection() {
  const ids = students.value.map((s) => s.id)
  selectedIds.value = ids.slice(0, MAX_BATCH)
}

onMounted(async () => {
  await loadAiStatus()
  await loadClasses()
  await loadStudents()
  initDefaultSelection()
})

// ---------------------------------------------------------------------------
// Tab 1：速记解析
// ---------------------------------------------------------------------------
const captureText = ref('')
const capturing = ref(false)
const captureError = ref('')
const committing = ref(false)
const candidates = ref<Candidate[]>([])
let candidateKey = 0

async function parseCapture() {
  if (capturing.value) return
  if (!currentClassId.value) {
    toast.error('请先在右上角选择班级')
    return
  }
  const text = captureText.value.trim()
  if (!text) {
    captureError.value = '请先输入一段速记，例如：张伟帮同学捡文具，李娜上课走神'
    return
  }
  capturing.value = true
  captureError.value = ''
  try {
    const res = await withTimeout(
      api.post('/ai-tools/nl-capture', { classId: currentClassId.value, text }),
      30000,
      '速记解析'
    )
    const d = (res && res.data) || {}
    if (typeof d.configured === 'boolean') aiConfigured.value = d.configured
    const items = Array.isArray(d.items) ? d.items : []
    candidates.value = items.map((it: any) => {
      candidateKey += 1
      return {
        key: candidateKey,
        studentId: String(it.studentId || ''),
        dimension: String(it.dimension || 'moral'),
        valence: it.valence === -1 || it.valence === 1 ? it.valence : 0,
        content: String(it.content || ''),
        confidence: typeof it.confidence === 'number' ? it.confidence : 0.6
      }
    })
    if (!candidates.value.length) {
      captureError.value = '没有识别到本班学生，请确认写的是学生姓名，或换个说法再试'
    }
  } catch (e) {
    captureError.value = errMsg(e, '速记解析失败')
  } finally {
    capturing.value = false
  }
}

function removeCandidate(index: number) {
  candidates.value.splice(index, 1)
}

const validCandidates = computed(() =>
  candidates.value.filter((c) => c.studentId && c.content.trim() && c.content.trim().length <= 200)
)

async function commitCapture() {
  if (committing.value) return
  if (!currentClassId.value) return
  const items = validCandidates.value.map((c) => ({
    studentId: c.studentId,
    dimension: c.dimension,
    valence: c.valence,
    content: c.content.trim()
  }))
  if (!items.length) {
    captureError.value = '没有可入库的条目，请检查学生、维度与文本'
    return
  }
  committing.value = true
  captureError.value = ''
  try {
    const res = await withTimeout(
      api.post('/ai-tools/nl-capture/commit', { items }),
      20000,
      '速记入库'
    )
    const saved = (res && res.data && res.data.saved) || 0
    toast.success('已入库 ' + saved + ' 条观察记录')
    candidates.value = []
    captureText.value = ''
  } catch (e) {
    captureError.value = errMsg(e, '速记入库失败')
  } finally {
    committing.value = false
  }
}

// ---------------------------------------------------------------------------
// Tab 2：批量评语
// ---------------------------------------------------------------------------
const selectedIds = ref<string[]>([])
const tone = ref('温和')
const generating = ref(false)
const generateError = ref('')
const commentResults = ref<CommentResult[]>([])
const genMeta = ref<{ model: string; ms: number } | null>(null)
const savingAll = ref(false)
const savingId = ref('')

const selectedCount = computed(() => selectedIds.value.length)
const overLimit = computed(() => selectedCount.value > MAX_BATCH)
const classOverLimit = computed(() => students.value.length > MAX_BATCH)

function isSelected(id: string): boolean {
  return selectedIds.value.indexOf(id) >= 0
}

function toggleStudent(id: string) {
  const idx = selectedIds.value.indexOf(id)
  if (idx >= 0) {
    selectedIds.value.splice(idx, 1)
    return
  }
  if (selectedIds.value.length >= MAX_BATCH) {
    toast.warning('单次最多 ' + MAX_BATCH + ' 人，请先取消一个再选')
    return
  }
  selectedIds.value.push(id)
}

function selectFirstN() {
  selectedIds.value = students.value.map((s) => s.id).slice(0, MAX_BATCH)
}

function clearSelection() {
  selectedIds.value = []
}

async function generateComments() {
  if (generating.value) return
  if (!currentClassId.value) {
    generateError.value = '请先在右上角选择班级'
    return
  }
  if (!selectedCount.value) {
    generateError.value = '请至少选择一名学生'
    return
  }
  if (overLimit.value) {
    generateError.value = '单次最多 ' + MAX_BATCH + ' 人，请分批生成'
    return
  }
  generating.value = true
  generateError.value = ''
  commentResults.value = []
  try {
    const res = await withTimeout(
      api.post('/ai-tools/batch-comments', {
        classId: currentClassId.value,
        studentIds: selectedIds.value.slice(),
        tone: tone.value
      }),
      120000,
      '批量评语生成'
    )
    const d = (res && res.data) || {}
    if (typeof d.configured === 'boolean') aiConfigured.value = d.configured
    const startedAt = Date.now()
    const list = Array.isArray(d.results) ? d.results : []
    genMeta.value = { model: String(d.model || 'local'), ms: Date.now() - startedAt }
    commentResults.value = list.map((r: any) => ({
      studentId: String(r.studentId || ''),
      name: String(r.name || ''),
      content: String(r.content || ''),
      model: String(r.model || 'local'),
      error: r.error ? String(r.error) : undefined
    }))
    if (!commentResults.value.length) generateError.value = '没有生成结果，请稍后重试'
  } catch (e) {
    generateError.value = errMsg(e, '批量评语生成失败')
  } finally {
    generating.value = false
  }
}

async function saveComments(items: CommentResult[]) {
  if (!currentClassId.value) return
  const payload = items
    .filter((it) => it.content.trim())
    .map((it) => ({ studentId: it.studentId, content: it.content.trim() }))
  if (!payload.length) {
    toast.warning('没有可保存的评语内容')
    return
  }
  const res = await withTimeout(
    api.post('/ai-tools/batch-comments/save', { classId: currentClassId.value, items: payload }),
    30000,
    '评语保存'
  )
  return (res && res.data && res.data.saved) || 0
}

async function saveOne(item: CommentResult) {
  if (savingId.value) return
  if (!item.content.trim()) {
    toast.warning('评语内容不能为空')
    return
  }
  savingId.value = item.studentId
  try {
    const saved = await saveComments([item])
    toast.success('已保存 ' + saved + ' 条评语')
  } catch (e) {
    toast.error(errMsg(e, '评语保存失败'))
  } finally {
    savingId.value = ''
  }
}

async function saveAllComments() {
  if (savingAll.value) return
  if (!commentResults.value.length) return
  savingAll.value = true
  try {
    const saved = await saveComments(commentResults.value)
    toast.success('已保存 ' + saved + ' 条期末评语')
  } catch (e) {
    toast.error(errMsg(e, '评语保存失败'))
  } finally {
    savingAll.value = false
  }
}

// ---------------------------------------------------------------------------
// Tab 3：班级问答
// ---------------------------------------------------------------------------
const askQuestion = ref('')
const asking = ref(false)
const askError = ref('')
const askResult = ref<AskResult | null>(null)

function pickExample(q: string) {
  askQuestion.value = q
  ask()
}

async function ask() {
  if (asking.value) return
  if (!currentClassId.value) {
    askError.value = '请先在右上角选择班级'
    return
  }
  const q = askQuestion.value.trim()
  if (!q) {
    askError.value = '请输入一个问题'
    return
  }
  asking.value = true
  askError.value = ''
  try {
    const res = await withTimeout(
      api.post('/ai-tools/ask', { classId: currentClassId.value, question: q }),
      30000,
      '班级问答'
    )
    const d = (res && res.data) || {}
    if (typeof d.configured === 'boolean') aiConfigured.value = d.configured
    askResult.value = {
      intent: String(d.intent || 'unknown'),
      answer: String(d.answer || ''),
      rows: Array.isArray(d.rows) ? d.rows : [],
      suggestions: Array.isArray(d.suggestions) ? d.suggestions : [],
      model: d.model ? String(d.model) : undefined,
      configured: typeof d.configured === 'boolean' ? d.configured : undefined,
      dimension: d.dimension || null
    }
  } catch (e) {
    askError.value = errMsg(e, '班级问答失败')
    askResult.value = null
  } finally {
    asking.value = false
  }
}

function goStudent(studentId?: string) {
  if (!studentId) return
  router.push('/admin/students/' + studentId)
}

function intentLabel(intent: string): string {
  return INTENT_LABELS[intent] || intent
}
</script>

<template>
  <div class="space-y-4">
    <!-- 顶部说明 -->
    <section class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 class="text-lg font-black text-slate-800">AI 助手</h1>
          <p class="text-[11px] text-slate-400 mt-1">速记自动拆成观察记录 · 批量生成期末评语 · 用大白话问班级数据</p>
        </div>
        <div class="flex flex-col items-end gap-1">
          <span class="text-[11px] px-2 py-1 rounded-md"
                :class="aiConfigured === false ? 'bg-amber-50 text-amber-600' : 'bg-indigo-50 text-indigo-600'">
            {{ configuredText }}
          </span>
          <span class="text-[10px] text-slate-300">所有回答都带数据口径说明</span>
        </div>
      </div>

      <!-- Tab 切换 -->
      <div class="mt-4 flex flex-wrap gap-2">
        <button class="px-3 py-1.5 rounded-lg text-sm"
                :class="activeTab === 'capture' ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
                @click="activeTab = 'capture'">速记</button>
        <button class="px-3 py-1.5 rounded-lg text-sm"
                :class="activeTab === 'comments' ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
                @click="activeTab = 'comments'">批量评语</button>
        <button class="px-3 py-1.5 rounded-lg text-sm"
                :class="activeTab === 'ask' ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
                @click="activeTab = 'ask'">问答</button>
      </div>
    </section>

    <!-- 未选班级 -->
    <section v-if="!hasClass" class="bg-white rounded-2xl p-8 text-center text-sm text-slate-400">
      还没有选择班级，请先在右上角选择班级后再使用。
    </section>

    <!-- 学生列表加载中 -->
    <section v-else-if="studentsLoading" class="bg-white rounded-2xl p-6 shadow-sm">
      <div class="animate-pulse space-y-2">
        <div class="h-4 w-32 bg-slate-100 rounded"></div>
        <div class="h-16 w-full bg-slate-50 rounded-xl"></div>
        <div class="h-10 w-40 bg-slate-50 rounded"></div>
      </div>
    </section>

    <section v-else-if="studentsError" class="bg-white rounded-2xl p-6 shadow-sm">
      <p class="text-sm text-rose-500">{{ studentsError }}</p>
      <button class="mt-2 text-sm text-indigo-500" @click="loadStudents">重试</button>
    </section>

    <section v-else-if="!students.length" class="bg-white rounded-2xl p-8 text-center text-sm text-slate-400">
      这个班还没有学生，先到「学生管理」添加学生吧。
    </section>

    <template v-else>
      <!-- ================= Tab 1：速记 ================= -->
      <section v-if="activeTab === 'capture'" class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
        <div>
          <h2 class="text-sm font-bold text-slate-800">自然语言速记</h2>
          <p class="text-[11px] text-slate-400 mt-0.5">
            一句话可以写多个学生，按「，。；、」自动拆成多条；识别出学生后可以逐条修改再入库
          </p>
        </div>

        <textarea v-model="captureText" rows="3" maxlength="1000"
                  placeholder="例：张伟帮同学捡文具，李娜上课走神，王芳主动回答问题"
                  class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
                  :disabled="capturing"></textarea>

        <div class="flex flex-wrap items-center gap-2">
          <button class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
                  :disabled="capturing || !captureText.trim()" @click="parseCapture">
            {{ capturing ? '解析中…' : '解析' }}
          </button>
          <button class="px-3 py-2 rounded-lg text-sm bg-slate-100 text-slate-600"
                  :disabled="capturing" @click="captureText = ''; candidates = []; captureError = ''">清空</button>
          <span class="text-[11px] text-slate-400">{{ captureText.length }} / 1000 字</span>
        </div>

        <p v-if="captureError" class="text-xs text-rose-500">{{ captureError }}</p>

        <!-- 解析中骨架 -->
        <div v-if="capturing" class="space-y-2 animate-pulse">
          <div class="h-16 w-full bg-slate-50 rounded-xl"></div>
          <div class="h-16 w-full bg-slate-50 rounded-xl"></div>
        </div>

        <!-- 候选列表 -->
        <div v-else-if="candidates.length" class="space-y-2">
          <div v-for="(c, i) in candidates" :key="c.key"
               class="rounded-xl border border-slate-100 bg-slate-50/40 p-3 space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <select v-model="c.studentId"
                      class="border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white">
                <option value="" disabled>选择学生</option>
                <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
              <select v-model="c.dimension"
                      class="border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white">
                <option v-for="d in DIM_OPTS" :key="d.value" :value="d.value">{{ d.label }}</option>
              </select>
              <select v-model.number="c.valence"
                      class="border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white">
                <option v-for="v in VALENCE_OPTS" :key="v.value" :value="v.value">{{ v.label }}</option>
              </select>
              <span class="text-[10px] text-slate-400">置信度 {{ Math.round(c.confidence * 100) }}%</span>
              <button class="ml-auto text-[11px] text-slate-400 hover:text-rose-500" @click="removeCandidate(i)">删除</button>
            </div>
            <input v-model="c.content" maxlength="200" placeholder="这条观察的具体行为"
                   class="w-full border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white" />
          </div>

          <div class="flex flex-wrap items-center gap-2 pt-1">
            <button class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
                    :disabled="committing || !validCandidates.length" @click="commitCapture">
              {{ committing ? '入库中…' : '确认入库（' + validCandidates.length + ' 条）' }}
            </button>
            <span class="text-[11px] text-slate-400">入库后按「老师」来源写入观察记录，并实时同步到全息视图</span>
          </div>
        </div>

        <!-- 空态 -->
        <div v-else class="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-400">
          先写一句速记，点「解析」看看能拆成几条观察
        </div>
      </section>

      <!-- ================= Tab 2：批量评语 ================= -->
      <section v-if="activeTab === 'comments'" class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-4">
        <div>
          <h2 class="text-sm font-bold text-slate-800">批量期末评语</h2>
          <p class="text-[11px] text-slate-400 mt-0.5">
            依据画像事实生成 120-200 字评语，单次最多 {{ MAX_BATCH }} 人（防超时）；生成后可逐条修改再保存
          </p>
        </div>

        <div>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-[11px] text-slate-500">
              已选 <b class="text-indigo-600">{{ selectedCount }}</b> / 全班 {{ students.length }} 人
            </span>
            <div class="flex items-center gap-2">
              <button class="px-2.5 py-1 rounded-lg text-[11px] bg-slate-100 text-slate-600" @click="selectFirstN">
                选前 {{ MAX_BATCH }} 人
              </button>
              <button class="px-2.5 py-1 rounded-lg text-[11px] bg-slate-100 text-slate-600" @click="clearSelection">
                清空
              </button>
            </div>
          </div>
          <div v-if="classOverLimit" class="mt-1 text-[10px] text-amber-500">
            本班超过 {{ MAX_BATCH }} 人，默认已选前 {{ MAX_BATCH }} 人，请分批生成
          </div>
          <div class="mt-2 max-h-48 overflow-auto rounded-xl border border-slate-100 p-2 flex flex-wrap gap-1.5">
            <button v-for="s in students" :key="s.id"
                    class="px-2.5 py-1 rounded-lg text-xs border"
                    :class="isSelected(s.id) ? 'bg-indigo-500 text-white border-indigo-500' : 'bg-white text-slate-600 border-slate-200'"
                    @click="toggleStudent(s.id)">
              {{ s.name }}
            </button>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <span class="text-[11px] text-slate-500">语气</span>
          <button v-for="t in TONE_OPTS" :key="t"
                  class="px-3 py-1.5 rounded-lg text-xs border"
                  :class="tone === t ? 'bg-indigo-500 text-white border-indigo-500' : 'bg-white text-slate-600 border-slate-200'"
                  @click="tone = t">{{ t }}</button>
          <button class="ml-auto px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
                  :disabled="generating || !selectedCount || overLimit" @click="generateComments">
            {{ generating ? '生成中…（最多可能需要几十秒）' : '生成评语' }}
          </button>
        </div>

        <p v-if="generateError" class="text-xs text-rose-500">{{ generateError }}</p>

        <div v-if="generating" class="space-y-2 animate-pulse">
          <div class="h-24 w-full bg-slate-50 rounded-xl"></div>
          <div class="h-24 w-full bg-slate-50 rounded-xl"></div>
        </div>

        <div v-else-if="commentResults.length" class="space-y-3">
          <div v-for="item in commentResults" :key="item.studentId"
               class="rounded-xl border border-slate-100 p-3 space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-bold text-slate-800">{{ item.name }}</span>
              <span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                {{ item.model === 'local' ? '本地规则' : 'AI 生成' }}
              </span>
              <span v-if="item.content" class="text-[10px] text-slate-400">{{ item.content.length }} 字</span>
              <button class="ml-auto px-2.5 py-1 rounded-lg text-[11px] bg-indigo-50 text-indigo-600 disabled:opacity-40"
                      :disabled="savingId === item.studentId"
                      @click="saveOne(item)">
                {{ savingId === item.studentId ? '保存中…' : '保存本条' }}
              </button>
            </div>
            <p v-if="item.error" class="text-[11px] text-amber-600">{{ item.error }}</p>
            <textarea v-model="item.content" rows="4" maxlength="1000"
                      class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"></textarea>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
                    :disabled="savingAll" @click="saveAllComments">
              {{ savingAll ? '保存中…' : '全部保存（' + commentResults.length + ' 条）' }}
            </button>
            <span class="text-[11px] text-slate-400">保存到「期末」评语记录，可在评语库查看</span>
          </div>
        </div>

        <div v-else class="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-400">
          选好学生和语气，点「生成评语」；每人失败不影响其他人
        </div>
      </section>

      <!-- ================= Tab 3：问答 ================= -->
      <section v-if="activeTab === 'ask'" class="bg-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
        <div>
          <h2 class="text-sm font-bold text-slate-800">班级问答</h2>
          <p class="text-[11px] text-slate-400 mt-0.5">
            只回答白名单问题（未评价 / 积分高低 / 维度缺口 / 考勤 / 单个学生），不会让模型自由查库
          </p>
        </div>

        <div class="flex flex-wrap gap-1.5">
          <button v-for="q in ASK_EXAMPLES" :key="q"
                  class="px-2.5 py-1 rounded-lg text-[11px] bg-slate-100 text-slate-600 hover:bg-indigo-50 hover:text-indigo-600"
                  :disabled="asking" @click="pickExample(q)">{{ q }}</button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <input v-model="askQuestion" maxlength="200" placeholder="用大白话问，例如：近两周谁没有评价记录？"
                 class="flex-1 min-w-[220px] border border-slate-200 rounded-lg px-3 py-2 text-sm"
                 :disabled="asking" @keyup.enter="ask" />
          <button class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
                  :disabled="asking || !askQuestion.trim()" @click="ask">
            {{ asking ? '查询中…' : '提问' }}
          </button>
        </div>

        <p v-if="askError" class="text-xs text-rose-500">{{ askError }}</p>

        <div v-if="asking" class="space-y-2 animate-pulse">
          <div class="h-4 w-40 bg-slate-100 rounded"></div>
          <div class="h-24 w-full bg-slate-50 rounded-xl"></div>
        </div>

        <template v-else-if="askResult">
          <div class="rounded-xl border border-slate-100 p-3 space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-[11px] px-2 py-0.5 rounded-md"
                    :class="askResult.intent === 'unknown' ? 'bg-slate-100 text-slate-500' : 'bg-indigo-50 text-indigo-600'">
                {{ intentLabel(askResult.intent) }}
              </span>
              <span v-if="askResult.dimension" class="text-[10px] text-slate-400">
                维度：{{ askResult.dimension === 'moral' ? '品德' : askResult.dimension === 'academic' ? '学业' : askResult.dimension === 'physical' ? '身心' : askResult.dimension === 'aesthetic' ? '审美' : '劳动' }}
              </span>
              <span class="text-[10px] text-slate-300">{{ askResult.configured ? 'AI 辅助归类' : '本地意图匹配' }}</span>
            </div>
            <p class="text-sm text-slate-700 whitespace-pre-line leading-relaxed">{{ askResult.answer }}</p>
          </div>

          <div v-if="askResult.rows.length" class="overflow-auto rounded-xl border border-slate-100">
            <table class="w-full text-sm">
              <thead class="bg-slate-50 text-slate-500 text-[11px]">
                <tr>
                  <th class="text-left px-3 py-2 font-medium">姓名 / 项目</th>
                  <th class="text-left px-3 py-2 font-medium">数值</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, i) in askResult.rows" :key="i" class="border-t border-slate-50">
                  <td class="px-3 py-2">
                    <button v-if="r.studentId" class="text-indigo-600 hover:underline" @click="goStudent(r.studentId)">
                      {{ r.label }}
                    </button>
                    <span v-else class="text-slate-700">{{ r.label }}</span>
                  </td>
                  <td class="px-3 py-2 text-slate-600">{{ r.value }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="text-[11px] text-slate-400">这次没有需要列出的数据行，答案里已经写清楚了。</p>

          <div v-if="askResult.suggestions.length" class="flex flex-wrap items-center gap-1.5">
            <span class="text-[10px] text-slate-400">接着问：</span>
            <button v-for="s in askResult.suggestions" :key="s"
                    class="px-2 py-0.5 rounded-md text-[11px] bg-slate-100 text-slate-600 hover:bg-indigo-50 hover:text-indigo-600"
                    @click="pickExample(s)">{{ s }}</button>
          </div>
        </template>

        <div v-else class="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-400">
          点上面的快捷问题，或自己输入一句；回答都会带数据口径说明
        </div>
      </section>
    </template>
  </div>
</template>
