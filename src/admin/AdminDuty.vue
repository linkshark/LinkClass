<script setup lang="ts">
// 值日表：按小组轮换，可设置岗位名、轮换天数、起始日期
// 接口见 docs/upgrade-2026-12-banwu.md 域 3
import { ref, computed, onMounted, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface DutyRow {
  groupId: string
  duty: string
}

interface DutyMember {
  id: string
  name: string
}

interface GroupLite {
  id: string
  name: string
}

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const errorMsg = ref('')
const busy = ref(false)
const dirty = ref(false)

const dutyRows = ref<DutyRow[]>([])
const startDate = ref('')
const rotateDays = ref(3)
const groups = ref<GroupLite[]>([])

const today = ref<{ groupId: string; duty: string; members: DutyMember[] } | null>(null)

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function fmtDay(d: Date): string {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function toDateInput(v: any): string {
  if (v === undefined || v === null || v === '') return ''
  if (typeof v === 'string') {
    if (v.length >= 10 && v.charAt(4) === '-' && v.charAt(7) === '-') return v.slice(0, 10)
    const d = new Date(v)
    if (!isNaN(d.getTime())) return fmtDay(d)
    return ''
  }
  if (typeof v === 'number') {
    const d = new Date(v)
    if (!isNaN(d.getTime())) return fmtDay(d)
  }
  return ''
}

async function load() {
  if (!currentClassId.value) {
    loading.value = false
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.get(`/duty/${currentClassId.value}`)
    const data = res.data || {}
    const plan = data.plan || {}
    const planRows: DutyRow[] = Array.isArray(plan.groups)
      ? plan.groups.map((g: any) => ({ groupId: String(g.groupId || ''), duty: g.duty || '扫地' }))
      : []
    startDate.value = toDateInput(plan.startDate) || fmtDay(new Date())
    rotateDays.value = Number(plan.rotateDays) || 3
    const t = data.today
    today.value = t && t.groupId
      ? {
          groupId: String(t.groupId),
          duty: t.duty || '扫地',
          members: Array.isArray(t.members) ? t.members : []
        }
      : null

    // 小组名单（用于选组 + 显示组名）
    try {
      const gRes = await api.get(`/groups/${currentClassId.value}`)
      const list = (gRes.data && gRes.data.groups) || []
      groups.value = list.map((g: any) => ({ id: String(g.id), name: g.name || '未命名小组' }))
    } catch (e) {
      console.error('小组加载失败:', e)
      groups.value = []
    }

    if (planRows.length) {
      dutyRows.value = planRows
    } else if (groups.value.length) {
      // 没有方案时，默认每个小组一行
      dutyRows.value = groups.value.map((g) => ({ groupId: g.id, duty: '扫地' }))
    } else {
      dutyRows.value = [{ groupId: '', duty: '扫地' }]
    }
    dirty.value = false
  } catch (e) {
    console.error(e)
    errorMsg.value = '值日表加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  try {
    await loadClasses()
  } catch (e) {
    console.error('班级加载失败:', e)
  }
  await load()
})
watch(currentClassId, load)

function groupName(id: string): string {
  if (!id) return '未选小组'
  for (const g of groups.value) if (g.id === id) return g.name
  return '未知小组'
}

function usedIds(): string[] {
  const arr: string[] = []
  for (const r of dutyRows.value) if (r.groupId) arr.push(r.groupId)
  return arr
}

function addRow() {
  const used = usedIds()
  let pick = ''
  for (const g of groups.value) {
    if (used.indexOf(g.id) < 0) {
      pick = g.id
      break
    }
  }
  dutyRows.value = dutyRows.value.concat([{ groupId: pick, duty: '扫地' }])
  dirty.value = true
}

function removeRow(i: number) {
  dutyRows.value = dutyRows.value.slice(0, i).concat(dutyRows.value.slice(i + 1))
  dirty.value = true
}

function markDirty() {
  dirty.value = true
}

const todayName = computed(() => {
  if (!today.value) return ''
  return groupName(today.value.groupId)
})

const todayMembersText = computed(() => {
  if (!today.value || !today.value.members.length) return ''
  const names: string[] = []
  for (const m of today.value.members) names.push(m.name)
  return names.join('、')
})

// 今日行高亮
function isTodayRow(groupId: string): boolean {
  return !!today.value && !!groupId && today.value.groupId === groupId
}

async function save() {
  if (!currentClassId.value) return
  const payload: DutyRow[] = []
  for (const r of dutyRows.value) {
    if (!r.groupId) {
      toast.error('还有一行没选小组')
      return
    }
    payload.push({ groupId: r.groupId, duty: (r.duty || '扫地').trim() || '扫地' })
  }
  busy.value = true
  try {
    await api.put(`/duty/${currentClassId.value}`, {
      groups: payload,
      startDate: startDate.value || fmtDay(new Date()),
      rotateDays: rotateDays.value
    })
    dirty.value = false
    toast.success('值日表已保存')
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '保存失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- 工具栏 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-1.5">
          <span class="text-sm text-slate-600">轮换天数</span>
          <button
            v-for="d in [1, 3, 7]"
            :key="d"
            @click="rotateDays = d; markDirty()"
            class="px-3 py-1.5 rounded-lg text-sm"
            :class="rotateDays === d ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'"
          >{{ d }} 天</button>
        </div>

        <div class="flex items-center gap-1.5">
          <span class="text-sm text-slate-600">起始日期</span>
          <input
            type="date"
            v-model="startDate"
            @change="markDirty()"
            class="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white"
          />
        </div>

        <div class="ml-auto flex gap-2">
          <button @click="addRow" class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600">添加行</button>
          <button
            @click="save"
            :disabled="busy || !currentClassId"
            class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
          >保存</button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
        <span>按小组轮换：每 {{ rotateDays }} 天换下一组；岗位名默认「扫地」，可自行填写。</span>
        <span v-if="dirty" class="text-amber-600">● 有未保存的改动</span>
      </div>
    </div>

    <!-- 今日值日 -->
    <div v-if="today" class="bg-white rounded-2xl p-4 shadow-sm border-l-4 border-indigo-400">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600 font-medium">今日值日</span>
        <span class="font-bold text-slate-800">{{ todayName || '—' }}</span>
        <span class="text-sm text-slate-500">· {{ today.duty }}</span>
        <span v-if="todayMembersText" class="text-sm text-slate-400">{{ todayMembersText }}</span>
        <span v-else class="text-xs text-slate-300">（无成员）</span>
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

    <!-- 错误 -->
    <div v-else-if="errorMsg" class="bg-white rounded-2xl p-6 shadow-sm text-center">
      <p class="text-rose-500 text-sm mb-3">{{ errorMsg }}</p>
      <button @click="load" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">重试</button>
    </div>

    <!-- 加载 -->
    <div v-else-if="loading" class="bg-white rounded-2xl shadow-sm text-center text-slate-400 py-16">加载中…</div>

    <!-- 值日表 -->
    <div v-else class="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div v-if="!dutyRows.length" class="text-center py-16">
        <div class="text-4xl mb-2">🧹</div>
        <h3 class="text-base font-bold text-slate-800">还没有值日安排</h3>
        <p class="mt-1 text-sm text-slate-500">点「添加行」自己填岗位，或先去「小组管理」建组后按组轮换。</p>
        <div class="mt-4 flex flex-wrap items-center justify-center">
          <button type="button" @click="addRow" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">添加行</button>
          <router-link to="/admin/groups" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">去小组管理</router-link>
        </div>
      </div>
      <table v-else class="w-full text-sm">
        <thead class="bg-slate-50 text-slate-500 text-xs">
          <tr>
            <th class="text-left px-3 py-2 w-12">序号</th>
            <th class="text-left px-3 py-2">小组</th>
            <th class="text-left px-3 py-2">岗位</th>
            <th class="text-right px-3 py-2 w-20">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(row, i) in dutyRows"
            :key="i"
            class="border-t border-slate-50"
            :class="isTodayRow(row.groupId) ? 'bg-indigo-50/70' : 'hover:bg-slate-50/60'"
          >
            <td class="px-3 py-2 text-slate-400 tabular-nums">{{ i + 1 }}</td>
            <td class="px-3 py-2">
              <div class="flex items-center gap-2">
                <select
                  v-model="row.groupId"
                  @change="markDirty()"
                  class="border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white max-w-[180px]"
                >
                  <option value="">选择小组</option>
                  <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
                </select>
                <span
                  v-if="isTodayRow(row.groupId)"
                  class="text-[11px] px-1.5 py-0.5 rounded bg-indigo-500 text-white"
                >今日</span>
              </div>
            </td>
            <td class="px-3 py-2">
              <input
                v-model="row.duty"
                @input="markDirty()"
                placeholder="扫地"
                class="border border-slate-200 rounded-lg px-2 py-1.5 text-sm w-40"
              />
            </td>
            <td class="px-3 py-2 text-right">
              <button
                @click="removeRow(i)"
                class="px-2 py-1 rounded-md bg-slate-100 text-slate-400 text-xs hover:text-rose-500"
              >删除</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 空态：班级还没有小组 -->
    <div v-if="currentClassId && !loading && !groups.length" class="bg-white rounded-2xl p-8 shadow-sm text-center">
      <div class="text-4xl mb-2">🧩</div>
      <h3 class="text-base font-bold text-slate-800">还没有小组</h3>
      <p class="mt-1 text-sm text-slate-500">值日表只能先填岗位名；先去「小组管理」建组，就能按小组轮换。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <router-link to="/admin/groups" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去小组管理</router-link>
      </div>
    </div>
  </div>
</template>
