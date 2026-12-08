<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
// 班级记事（工作留痕）：时间线浏览 + 类型筛选 + 搜索 + 新建/编辑弹窗
// 复用 useAdmin（班级上下文 + api）与 useToast，风格对齐 AdminStudents.vue。
import { ref, computed, onMounted, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface Note {
  id: string
  type: string
  title: string
  content: string
  date: string
  createdAt: number | null
}

const TYPES = ['班会', '家访', '安全教育', '活动', '其它']

// 完整类名写在源码里，Tailwind 才能扫到
const TYPE_STYLE: Record<string, string> = {
  班会: 'bg-indigo-50 text-indigo-600',
  家访: 'bg-emerald-50 text-emerald-600',
  安全教育: 'bg-amber-50 text-amber-600',
  活动: 'bg-rose-50 text-rose-600',
  其它: 'bg-slate-100 text-slate-600'
}

const TYPE_DOT: Record<string, string> = {
  班会: 'bg-indigo-400',
  家访: 'bg-emerald-400',
  安全教育: 'bg-amber-400',
  活动: 'bg-rose-400',
  其它: 'bg-slate-300'
}

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const notes = ref<Note[]>([])
const loading = ref(true)
const activeType = ref('')
const q = ref('')
const busy = ref(false)

const showModal = ref(false)
const editingId = ref('')
const form = ref({ type: '班会', date: todayStr(), title: '', content: '' })

const editing = computed(() => Boolean(editingId.value))

const chips = computed(() => {
  const out = [{ value: '', label: '全部' }]
  for (const t of TYPES) out.push({ value: t, label: t })
  return out
})

// 时间线展示用：把 YYYY-MM-DD 拆成月/日/年/周几（不依赖 Date 解析字符串，避免时区漂移）
const items = computed(() =>
  notes.value.map((n) => {
    const d = splitDate(n.date)
    return {
      ...n,
      md: d.md,
      ym: d.ym,
      week: d.week,
      summary: summarize(n.content)
    }
  })
)

const filtered = computed(() => Boolean(q.value.trim()) || Boolean(activeType.value))

function pad2(n: number) {
  return n < 10 ? '0' + n : String(n)
}

function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function splitDate(s: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''))
  if (!m) return { md: s || '—', ym: '', week: '' }
  const y = Number(m[1])
  const mo = Number(m[2])
  const day = Number(m[3])
  const dt = new Date(y, mo - 1, day)
  const week = ['日', '一', '二', '三', '四', '五', '六'][dt.getDay()] || ''
  return { md: `${mo}/${day}`, ym: `${y}`, week }
}

function summarize(s: string) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > 96 ? t.slice(0, 96) + '…' : t
}

function typeClass(t: string) {
  return TYPE_STYLE[t] || TYPE_STYLE['其它']
}

function dotClass(t: string) {
  return TYPE_DOT[t] || TYPE_DOT['其它']
}

function errMsg(e: any, fallback: string) {
  return e?.response?.data?.error || fallback
}

async function load() {
  if (!currentClassId.value) {
    notes.value = []
    loading.value = false
    return
  }
  loading.value = true
  try {
    const params: Record<string, string> = {}
    if (activeType.value) params.type = activeType.value
    if (q.value.trim()) params.q = q.value.trim()
    const res = await api.get(`/notes/${currentClassId.value}`, { params })
    notes.value = res.data.notes || []
  } catch (e) {
    console.error(e)
    toast.error('记事加载失败')
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  try {
    await loadClasses()
  } catch (e) {
    console.error(e)
  }
  await load()
})

watch(currentClassId, () => { load() })
watch(activeType, () => { load() })

let timer: number | undefined
watch(q, () => {
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(load, 250)
})

function clearFilters() {
  q.value = ''
  activeType.value = ''
  load()
}

function openCreate() {
  editingId.value = ''
  form.value = { type: activeType.value || '班会', date: todayStr(), title: '', content: '' }
  showModal.value = true
}

function openEdit(n: Note) {
  editingId.value = n.id
  form.value = { type: n.type, date: n.date, title: n.title, content: n.content || '' }
  showModal.value = true
}

function closeModal() {
  if (busy.value) return
  showModal.value = false
}

async function save() {
  if (busy.value) return
  const title = form.value.title.trim()
  if (!title) return toast.warning('标题不能为空')
  if (!form.value.date) return toast.warning('请选择日期')

  busy.value = true
  try {
    if (editing.value) {
      await api.put(`/notes/${editingId.value}`, {
        type: form.value.type,
        date: form.value.date,
        title,
        content: form.value.content
      })
      toast.success('已保存')
    } else {
      await api.post('/notes', {
        classId: currentClassId.value,
        type: form.value.type,
        date: form.value.date,
        title,
        content: form.value.content
      })
      toast.success('已新建记录')
    }
    showModal.value = false
    await load()
  } catch (e) {
    toast.error(errMsg(e, editing.value ? '保存失败' : '新建失败'))
  } finally {
    busy.value = false
  }
}

async function removeNote() {
  if (!editingId.value || busy.value) return
  if (!(await confirmUi({ message: '确定删除这条记录？删除后不可恢复。', danger: true, confirmText: '删除' }))) return
  busy.value = true
  try {
    await api.delete(`/notes/${editingId.value}`)
    toast.success('已删除')
    showModal.value = false
    await load()
  } catch (e) {
    toast.error(errMsg(e, '删除失败'))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- 顶部：类型 chips + 搜索 + 新建 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm">
      <div class="flex flex-wrap items-center gap-2">
        <button
          v-for="c in chips"
          :key="c.value"
          @click="activeType = c.value"
          class="px-3 py-1.5 rounded-lg text-sm transition"
          :class="activeType === c.value ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'"
        >{{ c.label }}</button>

        <div class="flex-1"></div>

        <div class="relative">
          <input
            v-model="q"
            type="text"
            placeholder="搜索标题或正文"
            class="w-48 sm:w-64 border border-slate-200 rounded-lg pl-8 pr-3 py-1.5 text-sm focus:outline-none focus:border-indigo-400"
          />
          <span class="absolute left-2.5 top-1.5 text-slate-400 text-sm">🔍</span>
        </div>

        <button
          @click="openCreate"
          class="px-4 py-1.5 rounded-lg text-sm bg-indigo-500 text-white hover:bg-indigo-600"
        >新建记录</button>
      </div>

      <div class="mt-3 flex items-center gap-2 text-xs text-slate-400">
        <span>共 {{ items.length }} 条</span>
        <span v-if="filtered" class="text-indigo-500">· 已筛选</span>
        <button v-if="filtered" @click="clearFilters" class="text-indigo-500 hover:underline">清除筛选</button>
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

    <!-- 主体：时间线 -->
    <div v-else class="bg-white rounded-2xl shadow-sm p-4 sm:p-6">
      <div v-if="loading" class="text-center text-slate-400 py-16">加载中…</div>

      <div v-else-if="!items.length" class="text-center py-16">
        <div class="text-4xl mb-2">📔</div>
        <h3 class="text-base font-bold text-slate-800">{{ filtered ? '没有符合条件的记录' : '还没有班级记事' }}</h3>
        <p class="mt-1 text-sm text-slate-500">
          {{ filtered ? '换个关键词或类型再试试。' : '记录班会、家访、安全教育等，期末评优 / 督导检查时可作留痕。' }}
        </p>
        <div class="mt-4 flex flex-wrap items-center justify-center">
          <button
            v-if="filtered"
            type="button"
            @click="clearFilters"
            class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200"
          >查看全部</button>
          <button
            v-else
            type="button"
            @click="openCreate"
            class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600"
          >新建记录</button>
        </div>
      </div>

      <div v-else class="relative">
        <!-- 时间线主轴 -->
        <div class="hidden sm:block absolute left-[55px] top-3 bottom-3 w-px bg-slate-100"></div>

        <div v-for="n in items" :key="n.id" class="flex items-start gap-2 sm:gap-3 py-1.5">
          <!-- 左：日期 -->
          <div class="w-14 shrink-0 text-center pt-2.5">
            <div class="text-base font-bold text-slate-700 leading-none">{{ n.md }}</div>
            <div class="text-[11px] text-slate-400 mt-1">{{ n.ym }}</div>
          </div>

          <!-- 中：轴点 -->
          <div class="hidden sm:flex w-3 shrink-0 justify-center pt-4">
            <span class="w-2.5 h-2.5 rounded-full ring-4 ring-white" :class="dotClass(n.type)"></span>
          </div>

          <!-- 右：内容卡片 -->
          <button
            @click="openEdit(n)"
            class="flex-1 min-w-0 text-left bg-slate-50/70 hover:bg-indigo-50/50 border border-transparent hover:border-indigo-100 rounded-xl px-3 py-2.5 transition"
          >
            <div class="flex items-center gap-2">
              <span class="shrink-0 px-1.5 py-0.5 rounded text-[11px]" :class="typeClass(n.type)">{{ n.type }}</span>
              <span class="font-medium text-slate-800 truncate">{{ n.title }}</span>
              <span class="shrink-0 text-[11px] text-slate-400 ml-auto">周{{ n.week }}</span>
            </div>
            <div v-if="n.summary" class="text-xs text-slate-500 mt-1 leading-relaxed line-clamp-2">{{ n.summary }}</div>
            <div v-else class="text-xs text-slate-300 mt-1">（无正文）</div>
          </button>
        </div>
      </div>
    </div>

    <!-- 弹窗：新建 / 编辑 -->
    <div
      v-if="showModal"
      class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"
      @click.self="closeModal"
    >
      <div class="bg-white rounded-2xl p-6 w-full max-w-lg max-h-[90vh] overflow-auto">
        <div class="flex items-center justify-between mb-4">
          <h3 class="font-bold">{{ editing ? '编辑记录' : '新建记录' }}</h3>
          <button class="text-slate-400 text-xl leading-none hover:text-slate-600" @click="closeModal">×</button>
        </div>

        <div class="mb-3">
          <div class="text-xs text-slate-500 mb-1.5">类型</div>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="t in TYPES"
              :key="t"
              @click="form.type = t"
              class="px-2.5 py-1 rounded-lg text-xs"
              :class="form.type === t ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
            >{{ t }}</button>
          </div>
        </div>

        <div class="mb-3">
          <div class="text-xs text-slate-500 mb-1">日期</div>
          <input
            v-model="form.date"
            type="date"
            class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-400"
          />
        </div>

        <div class="mb-3">
          <div class="text-xs text-slate-500 mb-1">标题</div>
          <input
            v-model="form.title"
            type="text"
            maxlength="60"
            placeholder="如：防溺水主题班会 / 走访李同学家"
            class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-400"
          />
        </div>

        <div class="mb-4">
          <div class="text-xs text-slate-500 mb-1">正文</div>
          <textarea
            v-model="form.content"
            rows="8"
            placeholder="记录时间、地点、参与人、过程与结论，便于期末归档。"
            class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm leading-relaxed focus:outline-none focus:border-indigo-400"
          ></textarea>
          <div class="text-[11px] text-slate-400 mt-1 text-right">{{ form.content.length }} 字</div>
        </div>

        <div class="flex items-center justify-between">
          <button
            v-if="editing"
            @click="removeNote"
            :disabled="busy"
            class="px-3 py-2 rounded-lg text-sm text-red-500 bg-red-50 hover:bg-red-100 disabled:opacity-40"
          >删除</button>
          <span v-else></span>

          <div class="flex gap-2">
            <button @click="closeModal" class="px-4 py-2 rounded-lg text-sm bg-slate-100 text-slate-600">取消</button>
            <button
              @click="save"
              :disabled="busy"
              class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-40"
            >{{ busy ? '保存中…' : '保存' }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
