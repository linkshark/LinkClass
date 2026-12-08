<script setup lang="ts">
import { confirm as confirmUi } from '@/composables/useConfirm'
// 小组管理：一键均分 / 建组 / 改组名 / 编辑成员
// 接口见 docs/upgrade-2026-12-banwu.md 域 1
import { ref, computed, onMounted, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface GroupMember {
  id: string
  name: string
  weekPoints: number
  totalPoints: number
}

interface Group {
  id: string
  name: string
  color?: string
  members: GroupMember[]
  weekPoints: number
  memberCount: number
}

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const errorMsg = ref('')
const groups = ref<Group[]>([])
const groupCount = ref(6)
const busy = ref(false)

// 成员编辑弹窗
const showMembers = ref(false)
const memberTarget = ref<Group | null>(null)
const students = ref<GroupMember[]>([])
const pickedIds = ref<string[]>([])
const studentsLoading = ref(false)
const memberQ = ref('')

const COLOR_LIST = ['indigo', 'emerald', 'amber', 'rose', 'sky', 'violet', 'teal', 'orange']
const colorMap: Record<string, string> = {
  indigo: 'bg-indigo-500',
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  sky: 'bg-sky-500',
  violet: 'bg-violet-500',
  teal: 'bg-teal-500',
  orange: 'bg-orange-500'
}

async function load() {
  if (!currentClassId.value) {
    loading.value = false
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.get(`/groups/${currentClassId.value}`)
    const list = (res.data && res.data.groups) || []
    groups.value = list.map((g: any) => ({
      id: g.id,
      name: g.name || '未命名小组',
      color: g.color || 'indigo',
      members: g.members || [],
      weekPoints: typeof g.weekPoints === 'number' ? g.weekPoints : sumWeek(g.members || []),
      memberCount: typeof g.memberCount === 'number' ? g.memberCount : (g.members || []).length
    }))
  } catch (e) {
    console.error(e)
    errorMsg.value = '小组数据加载失败，请稍后重试'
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

function sumWeek(members: GroupMember[]): number {
  let n = 0
  for (const m of members) n += Number(m.weekPoints) || 0
  return n
}

function pts(v?: number | null): string {
  const n = Number(v) || 0
  return (n > 0 ? '+' : '') + n
}

function dotClass(g: Group): string {
  return colorMap[g.color || ''] || 'bg-slate-300'
}

const totalMembers = computed(() => {
  let n = 0
  for (const g of groups.value) n += g.members.length
  return n
})

// 一键均分
async function autoSplit() {
  if (!currentClassId.value) return
  const ok = await confirmUi(
    `把全班学生按学号顺位均分 ${groupCount.value} 组？\n\n注意：会清空现有小组和成员分配，不能撤销。`
  )
  if (!ok) return
  busy.value = true
  try {
    await api.post(`/groups/${currentClassId.value}/auto`, { count: groupCount.value })
    toast.success(`已均分成 ${groupCount.value} 组`)
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '一键均分失败')
  } finally {
    busy.value = false
  }
}

// 新增空组
async function addGroup() {
  if (!currentClassId.value) return
  busy.value = true
  try {
    const name = `第 ${groups.value.length + 1} 组`
    const color = COLOR_LIST[groups.value.length % COLOR_LIST.length]
    await api.post('/groups', { classId: currentClassId.value, name, color })
    toast.success('已新增小组')
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '新增小组失败')
  } finally {
    busy.value = false
  }
}

// 改组名：失焦/回车时保存
async function renameGroup(g: Group) {
  const name = (g.name || '').trim()
  if (!name) {
    toast.error('组名不能为空')
    await load()
    return
  }
  try {
    await api.put(`/groups/${g.id}`, { name })
    g.name = name
    toast.success('组名已更新')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '改名失败')
    await load()
  }
}

async function setColor(g: Group, color: string) {
  try {
    await api.put(`/groups/${g.id}`, { color })
    g.color = color
  } catch (e) {
    toast.error('设置颜色失败')
  }
}

async function removeGroup(g: Group) {
  const ok = await confirmUi(`删除小组「${g.name}」？组内成员不会被删除，只会解除分组。`)
  if (!ok) return
  try {
    await api.delete(`/groups/${g.id}`)
    toast.success('已删除小组')
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '删除失败')
  }
}

// ---- 成员编辑弹窗 ----
async function openMembers(g: Group) {
  memberTarget.value = g
  showMembers.value = true
  memberQ.value = ''
  pickedIds.value = g.members.map((m) => m.id)
  studentsLoading.value = true
  try {
    const res = await api.get(`/admin/students/${currentClassId.value}`)
    const list = (res.data && res.data.students) || []
    students.value = list.map((s: any) => ({
      id: s.id,
      name: s.name || '未命名',
      weekPoints: Number(s.weekPoints) || 0,
      totalPoints: Number(s.totalPoints) || 0
    }))
  } catch (e) {
    console.error(e)
    toast.error('学生名单加载失败')
    students.value = []
  } finally {
    studentsLoading.value = false
  }
}

const filteredStudents = computed(() => {
  const q = memberQ.value.trim()
  if (!q) return students.value
  return students.value.filter((s) => s.name.indexOf(q) >= 0)
})

function isPicked(id: string): boolean {
  return pickedIds.value.indexOf(id) >= 0
}

function togglePick(id: string) {
  const idx = pickedIds.value.indexOf(id)
  if (idx >= 0) {
    const next = pickedIds.value.slice()
    next.splice(idx, 1)
    pickedIds.value = next
  } else {
    pickedIds.value = pickedIds.value.concat([id])
  }
}

async function saveMembers() {
  if (!memberTarget.value) return
  busy.value = true
  try {
    await api.put(`/groups/${memberTarget.value.id}`, { memberIds: pickedIds.value.slice() })
    toast.success('成员已更新')
    showMembers.value = false
    await load()
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '保存成员失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- 工具栏 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-2">
      <span class="text-sm text-slate-600">分成</span>
      <select
        v-model.number="groupCount"
        class="border border-slate-200 rounded-lg px-2 py-2 text-sm bg-white"
      >
        <option v-for="n in [4, 5, 6, 7, 8]" :key="n" :value="n">{{ n }} 组</option>
      </select>
      <button
        @click="autoSplit"
        :disabled="busy || !currentClassId"
        class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
      >一键均分</button>

      <span class="text-xs text-slate-400 ml-1">
        {{ groups.length }} 组 · {{ totalMembers }} 人<span v-if="groups.length === 0 && !loading"> · 还没有小组</span>
      </span>

      <div class="ml-auto flex gap-2">
        <button
          @click="load"
          class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600"
        >刷新</button>
        <button
          @click="addGroup"
          :disabled="busy || !currentClassId"
          class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
        >新增空组</button>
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
    <div
      v-else-if="errorMsg"
      class="bg-white rounded-2xl p-6 shadow-sm text-center"
    >
      <p class="text-rose-500 text-sm mb-3">{{ errorMsg }}</p>
      <button @click="load" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">重试</button>
    </div>

    <!-- 加载 -->
    <div v-else-if="loading" class="bg-white rounded-2xl shadow-sm text-center text-slate-400 py-16">
      加载中…
    </div>

    <!-- 空态：还没有小组 -->
    <div v-else-if="!groups.length" class="bg-white rounded-2xl p-8 shadow-sm text-center">
      <div class="text-4xl mb-2">🧩</div>
      <h3 class="text-base font-bold text-slate-800">还没有小组</h3>
      <p class="mt-1 text-sm text-slate-500">选好组数点「一键均分」，或先「新增空组」手动编排。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <button type="button" @click="autoSplit" :disabled="busy" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600 disabled:opacity-40">一键均分</button>
        <button type="button" @click="addGroup" :disabled="busy" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200 disabled:opacity-40">新增空组</button>
      </div>
    </div>

    <!-- 小组卡片 -->
    <div v-else class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <div
        v-for="g in groups"
        :key="g.id"
        class="bg-white rounded-2xl shadow-sm p-4 flex flex-col"
      >
        <div class="flex items-center gap-2 mb-2">
          <span class="w-3 h-3 rounded-full shrink-0" :class="dotClass(g)"></span>
          <input
            v-model="g.name"
            @change="renameGroup(g)"
            @keyup.enter="($event.target as HTMLInputElement).blur()"
            class="flex-1 min-w-0 font-bold text-slate-800 bg-transparent border-b border-transparent hover:border-slate-200 focus:border-indigo-400 focus:outline-none px-0.5 py-0.5 text-sm"
            title="点这里可以改组名"
          />
          <button
            @click="removeGroup(g)"
            class="text-slate-300 hover:text-rose-500 text-sm px-1"
            title="删除小组"
          >×</button>
        </div>

        <div class="flex items-center gap-2 text-xs text-slate-400 mb-2">
          <span>{{ g.members.length }} 人</span>
          <span class="text-slate-300">|</span>
          <span>
            本周总分
            <span class="font-bold" :class="g.weekPoints > 0 ? 'text-emerald-600' : g.weekPoints < 0 ? 'text-rose-500' : 'text-slate-500'">
              {{ pts(g.weekPoints) }}
            </span>
          </span>
        </div>

        <!-- 成员 -->
        <div class="flex-1 min-h-[52px] mb-3">
          <div v-if="!g.members.length" class="text-xs text-slate-400 py-3">暂无成员，点下方「编辑成员」勾选。</div>
          <div v-else class="flex flex-wrap gap-1.5">
            <span
              v-for="m in g.members"
              :key="m.id"
              class="inline-flex items-center gap-1 text-xs bg-slate-50 border border-slate-100 rounded-lg px-2 py-1"
            >
              <span class="text-slate-700">{{ m.name }}</span>
              <span
                class="tabular-nums"
                :class="m.weekPoints > 0 ? 'text-emerald-600' : m.weekPoints < 0 ? 'text-rose-500' : 'text-slate-400'"
              >{{ pts(m.weekPoints) }}</span>
            </span>
          </div>
        </div>

        <div class="flex items-center gap-1.5 pt-2 border-t border-slate-50">
          <div class="flex gap-1">
            <button
              v-for="c in COLOR_LIST"
              :key="c"
              @click="setColor(g, c)"
              class="w-3.5 h-3.5 rounded-full border"
              :class="[colorMap[c], g.color === c ? 'ring-2 ring-offset-1 ring-slate-300 border-white' : 'border-white']"
              :title="'设为 ' + c"
            ></button>
          </div>
          <button
            @click="openMembers(g)"
            class="ml-auto px-2.5 py-1 rounded-lg text-xs bg-indigo-50 text-indigo-600 hover:bg-indigo-100"
          >编辑成员</button>
        </div>
      </div>
    </div>

    <!-- 编辑成员弹窗 -->
    <div
      v-if="showMembers"
      class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"
      @click.self="showMembers = false"
    >
      <div class="bg-white rounded-2xl p-5 w-full max-w-lg max-h-[85vh] flex flex-col">
        <div class="flex items-center justify-between mb-1">
          <h3 class="font-bold">编辑成员 · {{ memberTarget?.name }}</h3>
          <button @click="showMembers = false" class="text-slate-400 text-xl leading-none">×</button>
        </div>
        <p class="text-xs text-slate-400 mb-3">勾选要放进这一组的学生（已选 {{ pickedIds.length }} 人）。</p>

        <input
          v-model="memberQ"
          placeholder="搜索姓名"
          class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mb-2"
        />

        <div class="flex-1 overflow-auto border border-slate-100 rounded-xl">
          <div v-if="studentsLoading" class="text-center text-slate-400 text-sm py-10">加载中…</div>
          <div v-else-if="!filteredStudents.length" class="text-center text-slate-400 text-sm py-10">
            没有可勾选的学生
          </div>
          <label
            v-for="s in filteredStudents"
            :key="s.id"
            class="flex items-center gap-2 px-3 py-2 border-b border-slate-50 last:border-0 hover:bg-slate-50 cursor-pointer"
          >
            <input type="checkbox" :checked="isPicked(s.id)" @change="togglePick(s.id)" />
            <span class="text-sm text-slate-700 flex-1">{{ s.name }}</span>
            <span class="text-xs text-slate-400">本周 {{ pts(s.weekPoints) }}</span>
          </label>
        </div>

        <div class="flex justify-end gap-2 mt-4">
          <button @click="showMembers = false" class="px-4 py-2 rounded-lg text-sm bg-slate-100">取消</button>
          <button
            @click="saveMembers"
            :disabled="busy"
            class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
          >保存</button>
        </div>
      </div>
    </div>
  </div>
</template>
