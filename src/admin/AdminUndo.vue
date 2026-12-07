<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
// 撤销中心（回收站）：看最近操作 → 一键还原 / 删除日志
// 依赖后端 GET/POST/DELETE /api/undo；支持的类型由后端判定，不支持的会返回中文提示。
import { computed, onMounted, ref, watch } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface UndoItem {
  id: string
  action: string
  entity: string
  entityId: string | null
  summary: string
  createdAt: number
  undone: boolean
}

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const items = ref<UndoItem[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
// 默认只看本班；班级被删后本班查不到，切「全部班级」还能从回收站里找回
const scopeAll = ref(false)
const busyId = ref('')

const scopeLabel = computed(() => (scopeAll.value ? '全部班级' : '本班'))

function entityIcon(entity: string): string {
  if (entity === 'student') return '👤'
  if (entity === 'evaluation') return '⭐'
  if (entity === 'class') return '🏫'
  return '📌'
}

function actionLabel(action: string, undone: boolean): string {
  if (undone) return '已撤销'
  if (action === 'delete') return '删除'
  if (action === 'create') return '新建'
  if (action === 'update') return '修改'
  if (action === 'clear') return '清空'
  return action
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const params: Record<string, string | number> = { limit: 50 }
    if (!scopeAll.value && currentClassId.value) params.classId = currentClassId.value
    const res = await api.get('/undo', { params })
    items.value = res.data.items || []
    total.value = Number(res.data.total) || 0
  } catch (e: any) {
    const status = e?.response?.status
    const msg = e?.response?.data?.error
    if (status === 404) {
      // 本班已不存在（刚被删除）：引导切到全部班级
      items.value = []
      total.value = 0
      error.value = '当前班级不存在，切换到「全部班级」可从回收站找回。'
    } else {
      error.value = msg || '加载操作日志失败'
    }
  } finally {
    loading.value = false
  }
}

async function revert(item: UndoItem) {
  if (item.undone || busyId.value) return
  if (!await confirmUi(`撤销「${item.summary}」？`)) return
  busyId.value = item.id
  try {
    const res = await api.post('/undo/' + item.id + '/revert')
    toast.success(res.data.summary || '已撤销')
    // 班级被恢复后，后台的班级列表要刷新
    if (item.entity === 'class') {
      await loadClasses(true)
    }
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '撤销失败')
  } finally {
    busyId.value = ''
  }
}

async function removeLog(item: UndoItem) {
  if (busyId.value) return
  if (!await confirmUi('只删除这条日志记录，不会改动任何数据。确定删除？')) return
  busyId.value = item.id
  try {
    await api.delete('/undo/' + item.id)
    toast.success('日志已删除')
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '删除失败')
  } finally {
    busyId.value = ''
  }
}

function toggleScope() {
  scopeAll.value = !scopeAll.value
}

watch(currentClassId, () => {
  if (!scopeAll.value) load()
})

onMounted(async () => {
  try {
    await loadClasses(true)
  } catch (e) {
    // 班级加载失败不阻塞日志加载（会退化为全部班级视图）
  }
  await load()
})
</script>

<template>
  <div class="space-y-4">
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-3">
      <div class="flex-1 min-w-0">
        <h2 class="font-black text-slate-800">撤销中心</h2>
        <p class="text-xs text-slate-400 mt-0.5">
          最近 50 条写操作留痕。支持一键撤销：删学生 / 改学生 / 加分 / 撤回评价 / 删班级 / 清空学生。
        </p>
      </div>
      <span class="text-xs text-slate-400">{{ scopeLabel }} · 共 {{ total }} 条</span>
      <button
        class="px-3 py-1.5 rounded-lg text-sm bg-slate-100 hover:bg-slate-200 text-slate-600 font-medium"
        @click="toggleScope(); load()"
      >
        {{ scopeAll ? '只看本班' : '全部班级' }}
      </button>
      <button
        class="px-3 py-1.5 rounded-lg text-sm bg-indigo-50 hover:bg-indigo-100 text-indigo-600 font-medium disabled:opacity-50"
        :disabled="loading"
        @click="load()"
      >{{ loading ? '刷新中…' : '刷新' }}</button>
    </div>

    <div v-if="error" class="bg-amber-50 border border-amber-200 text-amber-700 text-sm rounded-xl px-4 py-3">
      {{ error }}
    </div>

    <div v-if="loading && !items.length" class="bg-white rounded-2xl p-10 text-center text-slate-400 shadow-sm">
      加载中…
    </div>

    <div v-else-if="!items.length" class="bg-white rounded-2xl p-10 text-center shadow-sm">
      <div class="text-4xl mb-2">🗑️</div>
      <div class="text-slate-500 font-medium">回收站是空的</div>
      <div class="text-xs text-slate-400 mt-1">删除学生、撤回评价、清空学生等操作会出现在这里，可以一键还原。</div>
    </div>

    <div v-else class="bg-white rounded-2xl shadow-sm divide-y divide-slate-100 overflow-hidden">
      <div
        v-for="item in items"
        :key="item.id"
        class="px-4 py-3 flex items-center gap-3 hover:bg-slate-50/70"
        :class="item.undone ? 'opacity-60' : ''"
      >
        <span class="text-xl shrink-0">{{ entityIcon(item.entity) }}</span>
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-sm font-medium text-slate-700 truncate">{{ item.summary }}</span>
            <span
              class="text-[11px] px-1.5 py-0.5 rounded"
              :class="item.undone ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'"
            >{{ actionLabel(item.action, item.undone) }}</span>
          </div>
          <div class="text-xs text-slate-400 mt-0.5">
            {{ fmtDateTime(item.createdAt) }}
            <span class="mx-1">·</span>{{ item.entity }}
            <span v-if="item.entityId" class="ml-1 text-slate-300">{{ String(item.entityId).slice(0, 8) }}</span>
          </div>
        </div>
        <button
          v-if="!item.undone"
          class="shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold bg-gradient-to-r from-indigo-500 to-violet-500 text-white disabled:opacity-50"
          :disabled="busyId === item.id"
          @click="revert(item)"
        >{{ busyId === item.id ? '处理中…' : '撤销' }}</button>
        <span v-else class="shrink-0 text-xs text-emerald-600 font-medium">已还原</span>
        <button
          class="shrink-0 px-2 py-1.5 rounded-lg text-xs text-slate-400 hover:text-red-500 hover:bg-red-50 disabled:opacity-50"
          :disabled="busyId === item.id"
          @click="removeLog(item)"
          title="只删除这条日志，不改动数据"
        >删除日志</button>
      </div>
    </div>

    <p class="text-[11px] text-slate-400 px-1">
      提示：删除日志只清理记录，不会还原数据；「已撤销」的记录不可重复撤销。
    </p>
  </div>
</template>
