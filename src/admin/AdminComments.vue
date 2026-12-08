<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface Template {
  id: string
  category: string
  content: string
}

interface Student {
  id: string
  name: string
  studentNo?: string | null
}

interface CommentRecord {
  id: string
  studentId: string
  studentName: string
  period: string
  content: string
  createdAt: number | null
}

interface AttendanceStats {
  present: number
  late: number
  leave: number
  absent: number
  total: number
}

interface GenStats {
  period: string
  totalPoints: number
  level: number
  petName: string | null
  stage: string | null
  weekCount: number
  weekPoints: number
  prevWeekPoints: number
  delta: number
  attendance: AttendanceStats | null
}

interface GenResponse {
  content: string
  sections: {
    base: string[]
    stats: GenStats
  }
}

const CATEGORIES = ['学习', '行为', '性格', '综合']
const PERIODS = ['期末', '学期', '自定义']

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const templates = ref<Template[]>([])
const students = ref<Student[]>([])
const records = ref<CommentRecord[]>([])

const loadingTemplates = ref(false)
const loadingStudents = ref(false)
const loadingRecords = ref(false)
const templatesError = ref('')
const recordsError = ref('')

const newCategory = ref('综合')
const newContent = ref('')
const adding = ref(false)
const removingId = ref('')

const studentId = ref('')
const period = ref('期末')
const generating = ref(false)
const genError = ref('')
const content = ref('')
const stats = ref<GenStats | null>(null)
const saving = ref(false)
const copying = ref(false)

// 错误提示：优先展示后端返回的中文原因
function errText(e: any, fallback: string): string {
  const resp = e && e.response
  if (resp && resp.data && resp.data.error) {
    const msg = String(resp.data.error)
    if (msg === 'guest_readonly') return '游客模式只读，请先输入教师密码'
    return msg
  }
  return fallback
}

async function loadTemplates() {
  if (!currentClassId.value) { templates.value = []; loadingTemplates.value = false; return }
  loadingTemplates.value = true
  templatesError.value = ''
  try {
    const res = await api.get(`/comments/templates/${currentClassId.value}`)
    templates.value = res.data.templates || []
  } catch (e) {
    console.error(e)
    templatesError.value = errText(e, '模板加载失败')
  } finally {
    loadingTemplates.value = false
  }
}

async function loadStudents() {
  if (!currentClassId.value) { students.value = []; loadingStudents.value = false; return }
  loadingStudents.value = true
  try {
    const res = await api.get(`/admin/students/${currentClassId.value}`)
    students.value = res.data.students || []
  } catch (e) {
    console.error(e)
    toast.error(errText(e, '学生列表加载失败'))
  } finally {
    loadingStudents.value = false
  }
}

async function loadRecords() {
  if (!currentClassId.value) { records.value = []; loadingRecords.value = false; return }
  loadingRecords.value = true
  recordsError.value = ''
  try {
    const res = await api.get(`/comments/records/${currentClassId.value}`)
    records.value = res.data.records || []
  } catch (e) {
    console.error(e)
    recordsError.value = errText(e, '评语记录加载失败')
  } finally {
    loadingRecords.value = false
  }
}

async function reloadAll() {
  await Promise.all([loadTemplates(), loadStudents(), loadRecords()])
}

onMounted(async () => {
  await loadClasses()
  if (currentClassId.value) await reloadAll()
  else { loadingTemplates.value = false; loadingStudents.value = false; loadingRecords.value = false }
})

watch(currentClassId, async () => {
  studentId.value = ''
  content.value = ''
  stats.value = null
  genError.value = ''
  await reloadAll()
})

const grouped = computed(() => {
  return CATEGORIES.map((category) => ({
    category,
    items: templates.value.filter((t) => t.category === category)
  }))
})

async function addTemplate() {
  const text = newContent.value.trim()
  if (!currentClassId.value) return toast.error('请先选择班级')
  if (!text) return toast.error('模板内容不能为空')
  adding.value = true
  try {
    const res = await api.post('/comments/templates', {
      classId: currentClassId.value,
      category: newCategory.value,
      content: text
    })
    const t = res.data && res.data.template
    if (t) templates.value = templates.value.concat([t])
    newContent.value = ''
    toast.success('模板已添加')
  } catch (e) {
    console.error(e)
    toast.error(errText(e, '模板保存失败'))
  } finally {
    adding.value = false
  }
}

async function removeTemplate(t: Template) {
  if (removingId.value) return
  removingId.value = t.id
  try {
    await api.delete(`/comments/templates/${t.id}`)
    templates.value = templates.value.filter((x) => x.id !== t.id)
    toast.success('模板已删除')
  } catch (e) {
    console.error(e)
    toast.error(errText(e, '模板删除失败'))
  } finally {
    removingId.value = ''
  }
}

async function generate() {
  if (!currentClassId.value) return toast.error('请先选择班级')
  if (!studentId.value) return toast.error('请先选择学生')
  generating.value = true
  genError.value = ''
  try {
    const res = await api.post('/comments/generate', {
      classId: currentClassId.value,
      studentId: studentId.value,
      period: period.value
    })
    const data = res.data as GenResponse
    content.value = data.content || ''
    stats.value = data.sections ? data.sections.stats : null
    if (!templates.value.length) toast.info('本班暂无模板，已使用内置默认句')
  } catch (e) {
    console.error(e)
    genError.value = errText(e, '评语生成失败')
    toast.error(genError.value)
  } finally {
    generating.value = false
  }
}

async function saveRecord() {
  if (!currentClassId.value) return toast.error('请先选择班级')
  if (!studentId.value) return toast.error('请先选择学生')
  const text = content.value.trim()
  if (!text) return toast.error('评语内容不能为空')
  saving.value = true
  try {
    const res = await api.post('/comments/records', {
      classId: currentClassId.value,
      studentId: studentId.value,
      period: period.value,
      content: text
    })
    const rec = res.data && res.data.record
    if (rec) records.value = [rec].concat(records.value)
    toast.success('评语已保存')
  } catch (e) {
    console.error(e)
    toast.error(errText(e, '评语保存失败'))
  } finally {
    saving.value = false
  }
}

async function copyContent() {
  const text = content.value
  if (!text.trim()) return toast.error('评语为空，没有可复制的内容')
  copying.value = true
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      toast.success('已复制到剪贴板')
      return
    }
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
    toast.success('已复制到剪贴板')
  } catch (e) {
    console.error(e)
    toast.error('复制失败，请手动选择文本复制')
  } finally {
    copying.value = false
  }
}

function summary(text: string): string {
  const t = text || ''
  return t.length > 60 ? t.slice(0, 60) + '…' : t
}

function attendanceText(a: AttendanceStats | null): string {
  if (!a) return ''
  return `出勤 ${a.present + a.late} 天`
}

const contentLen = computed(() => content.value.length)
const contentLenClass = computed(() => {
  if (!contentLen.value) return 'text-slate-400'
  return contentLen.value >= 120 && contentLen.value <= 200 ? 'text-emerald-600' : 'text-amber-600'
})
</script>

<template>
  <div class="space-y-4">
    <!-- 空态：还没有班级 -->
    <div v-if="!currentClassId" class="bg-white rounded-2xl p-8 text-center shadow-sm">
      <div class="text-4xl mb-2">📚</div>
      <h3 class="text-base font-bold text-slate-800">还没有班级</h3>
      <p class="mt-1 text-sm text-slate-500">先建一个班级，就能导入学生名单开始用了。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <router-link to="/admin/settings" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去建班级</router-link>
        <router-link to="/" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">看看演示班级</router-link>
      </div>
    </div>

    <div v-else class="grid gap-4 lg:grid-cols-5">
      <!-- 左：模板管理 -->
      <section class="lg:col-span-2 bg-white rounded-2xl p-4 shadow-sm flex flex-col">
        <div class="flex items-center justify-between mb-3">
          <h2 class="font-bold text-slate-800">评语模板</h2>
          <span class="text-xs text-slate-400">{{ templates.length }} 条</span>
        </div>

        <div class="flex flex-wrap gap-1.5 mb-2">
          <button v-for="c in CATEGORIES" :key="c" @click="newCategory = c"
                  class="px-2.5 py-1 rounded-lg text-xs"
                  :class="newCategory === c ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'">
            {{ c }}
          </button>
        </div>

        <textarea v-model="newContent" rows="2" maxlength="200"
                  placeholder="输入模板句，例如：课堂上专注听讲，能主动举手回答问题"
                  class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none"></textarea>
        <div class="flex items-center justify-between mt-2">
          <span class="text-[11px] text-slate-400">{{ newContent.length }}/200</span>
          <button @click="addTemplate" :disabled="adding || !newContent.trim()"
                  class="px-3 py-1.5 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">
            {{ adding ? '添加中…' : '添加模板' }}
          </button>
        </div>

        <div class="mt-4 flex-1 overflow-auto" style="max-height: 440px">
          <div v-if="loadingTemplates" class="text-center text-slate-400 py-10 text-sm">加载中…</div>
          <div v-else-if="templatesError" class="text-center text-red-500 py-10 text-sm">
            {{ templatesError }}
            <button @click="loadTemplates" class="underline ml-1">重试</button>
          </div>
          <div v-else-if="!templates.length" class="text-center text-slate-400 py-10 text-sm leading-6">
            还没有模板。<br />可直接生成评语（会使用内置默认句）。
          </div>
          <div v-else class="space-y-3">
            <div v-for="g in grouped" :key="g.category">
              <div class="text-xs font-medium text-slate-500 mb-1">{{ g.category }}（{{ g.items.length }}）</div>
              <div v-if="!g.items.length" class="text-[11px] text-slate-300 pl-1">暂无</div>
              <ul v-else class="space-y-1">
                <li v-for="t in g.items" :key="t.id"
                    class="flex items-start gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5">
                  <span class="text-xs leading-5 text-slate-700 flex-1">{{ t.content }}</span>
                  <button @click="removeTemplate(t)" :disabled="removingId === t.id"
                          class="text-[11px] text-slate-400 hover:text-red-500 shrink-0 mt-0.5">
                    {{ removingId === t.id ? '…' : '删除' }}
                  </button>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      <!-- 右：生成评语 -->
      <section class="lg:col-span-3 bg-white rounded-2xl p-4 shadow-sm">
        <div class="flex items-center justify-between mb-3">
          <h2 class="font-bold text-slate-800">生成评语</h2>
          <span class="text-xs text-slate-400">数据 + 模板拼装，不调用 AI</span>
        </div>

        <div class="grid sm:grid-cols-2 gap-2">
          <select v-model="studentId"
                  class="border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white">
            <option value="">{{ loadingStudents ? '学生加载中…' : '选择学生' }}</option>
            <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
          <select v-model="period"
                  class="border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white">
            <option v-for="p in PERIODS" :key="p" :value="p">{{ p }}</option>
          </select>
        </div>

        <div v-if="!students.length && !loadingStudents" class="mt-3 rounded-2xl bg-slate-50 p-8 text-center">
          <div class="text-4xl mb-2">👥</div>
          <h3 class="text-base font-bold text-slate-700 mb-1">这个班还没有学生</h3>
          <p class="mt-1 text-sm text-slate-500">把名单导进来（支持 Excel 另存 CSV），或者一个个添加。</p>
          <div class="mt-3 flex flex-wrap items-center justify-center">
            <router-link to="/admin/import" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">导入名单</router-link>
            <router-link to="/admin/students" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">手动添加</router-link>
          </div>
        </div>

        <button @click="generate" :disabled="generating || !studentId"
                class="mt-3 w-full sm:w-auto px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40">
          {{ generating ? '生成中…' : '生成评语' }}
        </button>

        <div v-if="genError" class="mt-2 text-xs text-red-500">{{ genError }}</div>

        <textarea v-model="content" rows="9"
                  placeholder="点「生成评语」，或直接手写后保存 / 复制…"
                  class="mt-3 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm leading-6"></textarea>

        <div class="flex flex-wrap items-center justify-between gap-2 mt-2">
          <span class="text-[11px]" :class="contentLenClass">
            {{ contentLen }} 字（建议 120–200 字）
          </span>
          <div class="flex gap-2">
            <button @click="copyContent" :disabled="copying || !content.trim()"
                    class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600 disabled:opacity-40">
              复制
            </button>
            <button @click="saveRecord" :disabled="saving || !content.trim()"
                    class="px-4 py-2 rounded-lg text-sm bg-emerald-500 text-white disabled:opacity-40">
              {{ saving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>

        <div v-if="stats" class="mt-3 flex flex-wrap gap-1.5 text-[11px] text-slate-600">
          <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-600">积分 {{ stats.totalPoints }}</span>
          <span v-if="stats.petName" class="px-2 py-0.5 rounded bg-slate-100">
            Lv.{{ stats.level }} {{ stats.stage || stats.petName }}
          </span>
          <span class="px-2 py-0.5 rounded bg-slate-100">本周 {{ stats.weekCount }} 条 · {{ stats.weekPoints > 0 ? '+' : '' }}{{ stats.weekPoints }} 分</span>
          <span v-if="stats.delta > 0" class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-600">进步 +{{ stats.delta }}</span>
          <span v-else-if="stats.delta < 0" class="px-2 py-0.5 rounded bg-amber-50 text-amber-600">回落 {{ stats.delta }}</span>
          <span v-else class="px-2 py-0.5 rounded bg-slate-100">与上周持平</span>
          <span v-if="stats.attendance" class="px-2 py-0.5 rounded bg-slate-100">{{ attendanceText(stats.attendance) }}</span>
        </div>
      </section>
    </div>

    <!-- 下：已保存评语 -->
    <section v-if="currentClassId" class="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div class="flex items-center justify-between px-4 py-3">
        <h2 class="font-bold text-slate-800">已保存评语 <span class="text-xs font-normal text-slate-400">（{{ records.length }} 条）</span></h2>
        <button @click="loadRecords" class="text-xs text-slate-500 hover:text-indigo-600">刷新</button>
      </div>
      <div v-if="loadingRecords" class="text-center text-slate-400 py-10 text-sm">加载中…</div>
      <div v-else-if="recordsError" class="text-center text-red-500 py-10 text-sm">
        {{ recordsError }}
        <button @click="loadRecords" class="underline ml-1">重试</button>
      </div>
      <div v-else-if="!records.length" class="text-center text-slate-400 py-10 text-sm">
        还没有保存的评语。生成后点「保存」即可归档到本班。
      </div>
      <table v-else class="w-full text-sm">
        <thead class="bg-slate-50 text-slate-500 text-xs">
          <tr>
            <th class="text-left px-4 py-2">学生</th>
            <th class="text-left px-4 py-2">时间</th>
            <th class="text-left px-4 py-2">周期</th>
            <th class="text-left px-4 py-2">内容摘要</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in records" :key="r.id" class="border-t border-slate-50 hover:bg-slate-50/60">
            <td class="px-4 py-2 font-medium text-slate-800 whitespace-nowrap">{{ r.studentName }}</td>
            <td class="px-4 py-2 text-xs text-slate-400 whitespace-nowrap">{{ fmtDateTime(r.createdAt) }}</td>
            <td class="px-4 py-2">
              <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-600 text-[11px]">{{ r.period }}</span>
            </td>
            <td class="px-4 py-2 text-slate-600">
              <div class="leading-5" :title="r.content">{{ summary(r.content) }}</div>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>
