<script setup lang="ts">
// 家校沟通台账：时间线 + 按学生/状态筛选 + 记一次沟通 + AI 写通知。
// 接口：GET/POST /comms、PUT/DELETE /comms/:id、POST /comms/draft
// 兼容性：只用 ES2017 以内语法与 API，照顾 Chromium 60-80 的老内核。
import { computed, onMounted, ref, watch } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface CommItem {
  id: string
  studentId: string
  studentName: string
  channel: string
  topic: string
  summary: string
  followUp: string
  nextAt: number | null
  status: string
  createdAt: number
  updatedAt: number
}

interface StudentLite {
  id: string
  name: string
}

interface CommForm {
  studentId: string
  channel: string
  topic: string
  summary: string
  followUp: string
  nextAt: string
  status: string
}

const CHANNELS: { key: string; label: string; icon: string }[] = [
  { key: 'wechat', label: '微信', icon: '💬' },
  { key: 'phone', label: '电话', icon: '📞' },
  { key: 'meeting', label: '面谈', icon: '🤝' },
  { key: 'visit', label: '家访', icon: '🏠' },
  { key: 'note', label: '留言', icon: '📝' }
]

const CHANNEL_ICON: Record<string, string> = {
  wechat: '💬',
  phone: '📞',
  meeting: '🤝',
  visit: '🏠',
  note: '📝'
}

const CHANNEL_LABEL: Record<string, string> = {
  wechat: '微信',
  phone: '电话',
  meeting: '面谈',
  visit: '家访',
  note: '留言'
}

const KINDS = ['缺席', '迟到', '进步', '约谈']

const { api, currentClassId, currentClass, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const errorMsg = ref('')
const items = ref<CommItem[]>([])
const students = ref<StudentLite[]>([])

const statusFilter = ref('')
const studentFilter = ref('')

const showForm = ref(false)
const editingId = ref('')
const saving = ref(false)
const form = ref<CommForm>(emptyForm())

const showDraft = ref(false)
const draftStudentId = ref('')
const draftKind = ref('缺席')
const draftText = ref('')
const draftSource = ref('')
const drafting = ref(false)
const savingDraft = ref(false)

const className = computed(() => (currentClass.value ? currentClass.value.name : ''))

const overdueCount = computed(() => {
  const now = Date.now()
  let n = 0
  for (const i of items.value) {
    if (i.status === 'open' && i.nextAt && i.nextAt < now) n++
  }
  return n
})

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function emptyForm(): CommForm {
  return {
    studentId: '',
    channel: 'wechat',
    topic: '',
    summary: '',
    followUp: '',
    nextAt: '',
    status: 'open'
  }
}

// 毫秒时间戳 → datetime-local 输入值（本地时区）
function toLocalInput(ts: number | null): string {
  if (!ts) return ''
  const d = new Date(ts)
  if (isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

function fromLocalInput(v: string): number | null {
  if (!v) return null
  const t = new Date(v).getTime()
  return isNaN(t) ? null : t
}

function isOverdue(item: CommItem): boolean {
  return item.status === 'open' && !!item.nextAt && item.nextAt < Date.now()
}

async function loadStudents() {
  if (!currentClassId.value) return
  try {
    const res = await api.get('/admin/students/' + currentClassId.value)
    const list = (res.data && res.data.students) || []
    students.value = list.map((s: any) => ({ id: String(s.id), name: String(s.name || '') }))
  } catch (e) {
    console.error('学生名单加载失败:', e)
    students.value = []
  }
}

async function load() {
  if (!currentClassId.value) {
    loading.value = false
    items.value = []
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const params: Record<string, string> = { limit: '100' }
    if (statusFilter.value) params.status = statusFilter.value
    if (studentFilter.value) params.studentId = studentFilter.value
    const res = await api.get('/comms/' + currentClassId.value, { params })
    const list = (res.data && res.data.items) || []
    items.value = list.map((i: any) => ({
      id: String(i.id),
      studentId: String(i.studentId || ''),
      studentName: String(i.studentName || '（全班）'),
      channel: String(i.channel || 'note'),
      topic: String(i.topic || ''),
      summary: String(i.summary || ''),
      followUp: String(i.followUp || ''),
      nextAt: i.nextAt ? Number(i.nextAt) : null,
      status: String(i.status || 'open'),
      createdAt: Number(i.createdAt) || 0,
      updatedAt: Number(i.updatedAt) || 0
    }))
  } catch (e) {
    console.error(e)
    errorMsg.value = '沟通记录加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

function openCreate() {
  editingId.value = ''
  form.value = emptyForm()
  if (studentFilter.value) form.value.studentId = studentFilter.value
  showForm.value = true
}

function openEdit(item: CommItem) {
  editingId.value = item.id
  form.value = {
    studentId: item.studentId,
    channel: item.channel,
    topic: item.topic,
    summary: item.summary,
    followUp: item.followUp,
    nextAt: toLocalInput(item.nextAt),
    status: item.status
  }
  showForm.value = true
}

async function submitForm() {
  if (!currentClassId.value) return
  const topic = form.value.topic.trim()
  if (!topic) {
    toast.error('请填写沟通主题')
    return
  }
  if (topic.length > 40) {
    toast.error('沟通主题最多 40 个字')
    return
  }
  const payload = {
    classId: currentClassId.value,
    studentId: form.value.studentId || '',
    channel: form.value.channel,
    topic,
    summary: form.value.summary.trim(),
    followUp: form.value.followUp.trim(),
    nextAt: fromLocalInput(form.value.nextAt),
    status: form.value.status
  }
  saving.value = true
  try {
    if (editingId.value) await api.put('/comms/' + editingId.value, payload)
    else await api.post('/comms', payload)
    toast.success(editingId.value ? '已保存修改' : '已记录这次沟通')
    showForm.value = false
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '保存失败')
  } finally {
    saving.value = false
  }
}

async function markDone(item: CommItem) {
  try {
    await api.put('/comms/' + item.id, { status: 'done' })
    toast.success('已标记闭环')
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '操作失败')
  }
}

async function removeItem(item: CommItem) {
  if (!confirm('确定删除「' + item.topic + '」这条沟通记录吗？')) return
  try {
    await api.delete('/comms/' + item.id)
    toast.success('已删除')
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '删除失败')
  }
}

function openDraft() {
  draftStudentId.value = studentFilter.value || (students.value.length ? students.value[0].id : '')
  draftKind.value = '缺席'
  draftText.value = ''
  draftSource.value = ''
  showDraft.value = true
}

async function generateDraft() {
  if (!currentClassId.value) return
  if (!draftStudentId.value) {
    toast.error('请选择学生')
    return
  }
  drafting.value = true
  draftText.value = ''
  try {
    const res = await api.post('/comms/draft', {
      classId: currentClassId.value,
      studentId: draftStudentId.value,
      kind: draftKind.value
    })
    draftText.value = String((res.data && res.data.text) || '')
    draftSource.value = String((res.data && res.data.source) || 'template')
    if (!draftText.value) toast.error('没有生成内容，请重试')
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '生成失败')
  } finally {
    drafting.value = false
  }
}

function copyDraft() {
  const text = draftText.value
  if (!text) return
  const ok = () => toast.success('已复制，可直接发微信')
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(ok).catch(() => fallbackCopy(text, ok))
  } else {
    fallbackCopy(text, ok)
  }
}

function fallbackCopy(text: string, done: () => void) {
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
    done()
  } catch (e) {
    console.error('复制失败:', e)
    toast.error('复制失败，请手动选择文字复制')
  }
}

async function saveDraftAsRecord() {
  if (!currentClassId.value || !draftText.value) return
  savingDraft.value = true
  try {
    await api.post('/comms', {
      classId: currentClassId.value,
      studentId: draftStudentId.value,
      channel: 'wechat',
      topic: 'AI 通知 · ' + draftKind.value,
      summary: draftText.value,
      followUp: '',
      nextAt: null,
      status: 'open'
    })
    toast.success('已保存为沟通记录')
    showDraft.value = false
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '保存失败')
  } finally {
    savingDraft.value = false
  }
}

onMounted(async () => {
  try {
    await loadClasses()
  } catch (e) {
    console.error('班级加载失败:', e)
  }
  await loadStudents()
  await load()
})

watch(currentClassId, async () => {
  studentFilter.value = ''
  await loadStudents()
  await load()
})

watch([statusFilter, studentFilter], load)
</script>

<template>
  <div class="space-y-4">
    <!-- 顶部 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex-1 min-w-[180px]">
          <h2 class="text-base font-bold text-slate-800">家校沟通</h2>
          <p class="text-xs text-slate-400 mt-1">
            {{ className || '未选择班级' }} · 共 {{ items.length }} 条
            <span v-if="overdueCount" class="text-rose-500 font-medium">· {{ overdueCount }} 条待跟进已逾期</span>
          </p>
        </div>
        <button
          @click="openDraft"
          :disabled="!currentClassId"
          class="px-4 py-2 rounded-xl text-sm border border-indigo-200 text-indigo-600 bg-indigo-50 disabled:opacity-40"
        >✦ AI 写通知</button>
        <button
          @click="openCreate"
          :disabled="!currentClassId"
          class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40 hover:bg-indigo-600"
        >+ 记一次沟通</button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          v-for="opt in [{ value: '', label: '全部' }, { value: 'open', label: '待跟进' }, { value: 'done', label: '已闭环' }]"
          :key="opt.value"
          @click="statusFilter = opt.value"
          class="px-3 py-1.5 rounded-lg text-xs"
          :class="statusFilter === opt.value ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
        >{{ opt.label }}</button>

        <select
          v-model="studentFilter"
          class="ml-auto border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white max-w-[200px]"
        >
          <option value="">全部学生</option>
          <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </div>
    </div>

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

    <div v-else-if="errorMsg" class="bg-white rounded-2xl p-6 shadow-sm text-center">
      <p class="text-rose-500 text-sm mb-3">{{ errorMsg }}</p>
      <button @click="load" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">重试</button>
    </div>

    <div v-else-if="loading" class="bg-white rounded-2xl shadow-sm text-center text-slate-400 py-16">加载中…</div>

    <div v-else-if="!items.length" class="bg-white rounded-2xl p-8 shadow-sm text-center">
      <div class="text-4xl mb-2">💬</div>
      <h3 class="text-base font-bold text-slate-800">{{ (statusFilter || studentFilter) ? '没有符合筛选条件的沟通记录' : '还没有沟通记录' }}</h3>
      <p class="mt-1 text-sm text-slate-500">点「记一次沟通」把家访、电话、微信沟通留个痕，后续跟进不漏。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <button type="button" @click="openCreate" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">记一次沟通</button>
      </div>
    </div>

    <!-- 时间线 -->
    <div v-else class="space-y-2">
      <div
        v-for="item in items"
        :key="item.id"
        class="bg-white rounded-2xl p-4 shadow-sm border"
        :class="isOverdue(item) ? 'border-rose-200 bg-rose-50/40' : 'border-slate-100'"
      >
        <div class="flex items-start gap-3">
          <span class="w-9 h-9 rounded-xl bg-slate-50 flex items-center justify-center text-lg shrink-0">
            {{ CHANNEL_ICON[item.channel] || '📝' }}
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span class="font-bold text-slate-800">{{ item.topic }}</span>
              <span class="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                {{ CHANNEL_LABEL[item.channel] || item.channel }}
              </span>
              <span class="text-xs text-slate-400">{{ item.studentName }}</span>
              <span
                v-if="item.status === 'open'"
                class="text-[11px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-600"
              >待跟进</span>
              <span v-else class="text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600">已闭环</span>
              <span v-if="isOverdue(item)" class="text-[11px] px-1.5 py-0.5 rounded bg-rose-500 text-white">
                已逾期 {{ fmtDateTime(item.nextAt) }}
              </span>
            </div>

            <p v-if="item.summary" class="mt-1.5 text-sm text-slate-600 leading-relaxed whitespace-pre-line">{{ item.summary }}</p>
            <p v-if="item.followUp" class="mt-1 text-xs text-slate-500">下一步：{{ item.followUp }}</p>

            <div class="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
              <span>记录于 {{ fmtDateTime(item.createdAt) }}</span>
              <span v-if="item.nextAt && item.status === 'open'">计划跟进 {{ fmtDateTime(item.nextAt) }}</span>
            </div>
          </div>

          <div class="flex flex-col items-end gap-1 shrink-0">
            <button
              v-if="item.status === 'open'"
              @click="markDone(item)"
              class="text-xs text-emerald-600 hover:underline"
            >标记闭环</button>
            <button @click="openEdit(item)" class="text-xs text-slate-400 hover:text-indigo-500">编辑</button>
            <button @click="removeItem(item)" class="text-xs text-slate-300 hover:text-rose-500">删除</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 记一次沟通 -->
    <div v-if="showForm" class="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 max-h-[92vh] overflow-y-auto">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-base font-bold text-slate-800">{{ editingId ? '编辑沟通记录' : '记一次沟通' }}</h3>
          <button @click="showForm = false" class="text-slate-400 hover:text-slate-600">✕</button>
        </div>

        <div class="space-y-3">
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-xs text-slate-500 mb-1">学生（可不选）</label>
              <select v-model="form.studentId" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white">
                <option value="">全班 / 不指定</option>
                <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            <div>
              <label class="block text-xs text-slate-500 mb-1">渠道</label>
              <select v-model="form.channel" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white">
                <option v-for="c in CHANNELS" :key="c.key" :value="c.key">{{ c.icon }} {{ c.label }}</option>
              </select>
            </div>
          </div>

          <div>
            <label class="block text-xs text-slate-500 mb-1">主题（必填，≤40 字）</label>
            <input
              v-model="form.topic"
              maxlength="40"
              placeholder="例如：近两周进步反馈"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label class="block text-xs text-slate-500 mb-1">摘要（≤1000 字）</label>
            <textarea
              v-model="form.summary"
              rows="4"
              maxlength="1000"
              placeholder="聊了什么、家长怎么反馈"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            ></textarea>
          </div>

          <div>
            <label class="block text-xs text-slate-500 mb-1">下一步跟进（≤1000 字，可留空）</label>
            <textarea
              v-model="form.followUp"
              rows="2"
              maxlength="1000"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            ></textarea>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-xs text-slate-500 mb-1">计划跟进时间</label>
              <input
                v-model="form.nextAt"
                type="datetime-local"
                class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
              />
            </div>
            <div>
              <label class="block text-xs text-slate-500 mb-1">状态</label>
              <select v-model="form.status" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white">
                <option value="open">待跟进</option>
                <option value="done">已闭环</option>
              </select>
            </div>
          </div>
        </div>

        <div class="mt-5 flex justify-end gap-2">
          <button @click="showForm = false" class="px-4 py-2 rounded-xl text-sm border border-slate-200 text-slate-600">取消</button>
          <button
            @click="submitForm"
            :disabled="saving"
            class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40"
          >{{ saving ? '保存中…' : '保存' }}</button>
        </div>
      </div>
    </div>

    <!-- AI 写通知 -->
    <div v-if="showDraft" class="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 max-h-[92vh] overflow-y-auto">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-base font-bold text-slate-800">AI 写通知</h3>
          <button @click="showDraft = false" class="text-slate-400 hover:text-slate-600">✕</button>
        </div>

        <div class="space-y-3">
          <div>
            <label class="block text-xs text-slate-500 mb-1">学生</label>
            <select v-model="draftStudentId" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white">
              <option v-if="!students.length" value="">（本班还没有学生）</option>
              <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>

          <div>
            <label class="block text-xs text-slate-500 mb-1">类型</label>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="k in KINDS"
                :key="k"
                @click="draftKind = k"
                class="px-3 py-1.5 rounded-lg text-xs"
                :class="draftKind === k ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
              >{{ k }}</button>
            </div>
          </div>

          <div v-if="draftText" class="rounded-xl bg-slate-50 border border-slate-100 p-3">
            <div class="flex items-center justify-between mb-1">
              <span class="text-[11px]" :class="draftSource === 'ai' ? 'text-indigo-500' : 'text-amber-500'">
                {{ draftSource === 'ai' ? 'AI 生成' : '模板生成（未配置 AI 或调用失败）' }}
              </span>
              <button @click="copyDraft" class="text-xs text-indigo-600 hover:underline">复制</button>
            </div>
            <p class="text-sm text-slate-700 leading-relaxed whitespace-pre-line">{{ draftText }}</p>
          </div>

          <p v-else class="text-xs text-slate-400">
            生成后会得到一段可以直接发微信的话：100 字以内、只讲事实、不评价性格、不带其他学生信息。
          </p>
        </div>

        <div class="mt-5 flex flex-wrap justify-end gap-2">
          <button @click="showDraft = false" class="px-4 py-2 rounded-xl text-sm border border-slate-200 text-slate-600">关闭</button>
          <button
            @click="generateDraft"
            :disabled="drafting || !draftStudentId"
            class="px-4 py-2 rounded-xl text-sm border border-indigo-200 text-indigo-600 bg-indigo-50 disabled:opacity-40"
          >{{ drafting ? '生成中…' : (draftText ? '重新生成' : '生成') }}</button>
          <button
            v-if="draftText"
            @click="saveDraftAsRecord"
            :disabled="savingDraft"
            class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40"
          >{{ savingDraft ? '保存中…' : '保存为沟通记录' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
