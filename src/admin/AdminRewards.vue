<script setup lang="ts">
// 奖励兑换：配置奖励 → 学生用积分兑换 → 兑换流水可撤销。
// 接口：GET /rewards/:classId、POST /rewards、PUT/DELETE /rewards/:id、
//       POST /rewards/:id/redeem、POST /rewards/redemptions/:id/revoke
// 兼容性：只用 ES2017 以内语法与 API，照顾 Chromium 60-80 的老内核。
import { computed, onMounted, ref, watch } from 'vue'
import { useAdmin, fmtDateTime } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface Reward {
  id: string
  name: string
  cost: number
  stock: number
  enabled: boolean
  description: string
  icon: string
  redeemedCount: number
}

interface StudentLite {
  id: string
  name: string
  totalPoints: number
}

interface Redemption {
  id: string
  studentId: string
  studentName: string
  rewardId: string
  rewardName: string
  rewardIcon: string
  cost: number
  status: string
  note: string
  createdAt: number
}

interface Suggestion {
  name: string
  cost: number
  icon: string
  description: string
}

const SUGGESTIONS: Suggestion[] = [
  { name: '换座位', cost: 20, icon: '🪑', description: '自选一周的座位' },
  { name: '当一天领读员', cost: 15, icon: '📢', description: '早读时带领全班朗读' },
  { name: '免作业券', cost: 30, icon: '📝', description: '任选一科免做一次作业' },
  { name: '和老师共进午餐', cost: 50, icon: '🍱', description: '和老师一起吃一顿午饭' },
  { name: '班级小助手', cost: 25, icon: '🧑‍🤝‍🧑', description: '当一天老师的小助手' },
  { name: '挑一首课间歌', cost: 10, icon: '🎵', description: '决定下一次课间播放的歌' }
]

const STATUS_LABEL: Record<string, string> = {
  pending: '待领取',
  done: '已领取',
  revoked: '已撤销'
}

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-600',
  done: 'bg-emerald-50 text-emerald-600',
  revoked: 'bg-slate-100 text-slate-400'
}

const { api, currentClassId, currentClass, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const errorMsg = ref('')
const rewards = ref<Reward[]>([])
const students = ref<StudentLite[]>([])
const redemptions = ref<Redemption[]>([])
const recordsLoading = ref(false)

// 新增奖励
const showCreate = ref(false)
const createForm = ref({ name: '', cost: 20, stock: -1, icon: '🎁', description: '' })
const creating = ref(false)

// 兑换
const redeemTarget = ref<Reward | null>(null)
const redeemStudentId = ref('')
const redeeming = ref(false)

const className = computed(() => (currentClass.value ? currentClass.value.name : ''))

const missingSuggestions = computed<Suggestion[]>(() => {
  const have: Record<string, boolean> = {}
  for (const r of rewards.value) have[r.name] = true
  return SUGGESTIONS.filter((s) => !have[s.name])
})

const redeemStudent = computed<StudentLite | null>(() => {
  for (const s of students.value) {
    if (s.id === redeemStudentId.value) return s
  }
  return null
})

const canAfford = computed(() => {
  if (!redeemTarget.value || !redeemStudent.value) return false
  return redeemStudent.value.totalPoints >= redeemTarget.value.cost
})

function stockText(stock: number): string {
  if (stock < 0) return '不限量'
  if (stock === 0) return '已兑完'
  return '剩 ' + stock + ' 份'
}

async function load() {
  if (!currentClassId.value) {
    loading.value = false
    rewards.value = []
    students.value = []
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.get('/rewards/' + currentClassId.value)
    const list = (res.data && res.data.rewards) || []
    rewards.value = list.map((r: any) => ({
      id: String(r.id),
      name: String(r.name || ''),
      cost: Number(r.cost) || 0,
      stock: Number(r.stock),
      enabled: Boolean(r.enabled),
      description: String(r.description || ''),
      icon: String(r.icon || '🎁'),
      redeemedCount: Number(r.redeemedCount) || 0
    }))
    const stuList = (res.data && res.data.students) || []
    students.value = stuList.map((s: any) => ({
      id: String(s.id),
      name: String(s.name || ''),
      totalPoints: Number(s.totalPoints) || 0
    }))
  } catch (e) {
    console.error(e)
    errorMsg.value = '奖励列表加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

async function loadRedemptions() {
  if (!currentClassId.value) return
  recordsLoading.value = true
  try {
    const res = await api.get('/rewards/' + currentClassId.value + '/redemptions', { params: { limit: 20 } })
    const list = (res.data && res.data.items) || []
    redemptions.value = list.map((x: any) => ({
      id: String(x.id),
      studentId: String(x.studentId || ''),
      studentName: String(x.studentName || ''),
      rewardId: String(x.rewardId || ''),
      rewardName: String(x.rewardName || ''),
      rewardIcon: String(x.rewardIcon || '🎁'),
      cost: Number(x.cost) || 0,
      status: String(x.status || 'pending'),
      note: String(x.note || ''),
      createdAt: Number(x.createdAt) || 0
    }))
  } catch (e) {
    console.error('兑换记录加载失败:', e)
    redemptions.value = []
  } finally {
    recordsLoading.value = false
  }
}

function openCreate() {
  createForm.value = { name: '', cost: 20, stock: -1, icon: '🎁', description: '' }
  showCreate.value = true
}

async function submitCreate() {
  if (!currentClassId.value) return
  const name = createForm.value.name.trim()
  if (!name) {
    toast.error('请填写奖励名称')
    return
  }
  const cost = Number(createForm.value.cost)
  if (!Number.isInteger(cost) || cost < 1 || cost > 10000) {
    toast.error('价格必须是 1-10000 的整数')
    return
  }
  creating.value = true
  try {
    await api.post('/rewards', {
      classId: currentClassId.value,
      name,
      cost,
      stock: Number(createForm.value.stock),
      icon: createForm.value.icon || '🎁',
      description: createForm.value.description.trim()
    })
    toast.success('奖励已添加')
    showCreate.value = false
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '添加失败')
  } finally {
    creating.value = false
  }
}

async function addSuggestion(s: Suggestion) {
  if (!currentClassId.value) return
  try {
    await api.post('/rewards', {
      classId: currentClassId.value,
      name: s.name,
      cost: s.cost,
      stock: -1,
      icon: s.icon,
      description: s.description
    })
    toast.success('已添加「' + s.name + '」')
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '添加失败')
  }
}

async function addAllSuggestions() {
  if (!currentClassId.value) return
  const list = missingSuggestions.value.slice()
  let ok = 0
  for (const s of list) {
    try {
      await api.post('/rewards', {
        classId: currentClassId.value,
        name: s.name,
        cost: s.cost,
        stock: -1,
        icon: s.icon,
        description: s.description
      })
      ok++
    } catch (e) {
      console.error('添加建议奖励失败:', s.name, e)
    }
  }
  if (ok > 0) toast.success('已添加 ' + ok + ' 个建议奖励')
  else toast.error('添加失败，请稍后重试')
  await load()
}

async function toggleEnabled(r: Reward) {
  try {
    await api.put('/rewards/' + r.id, { enabled: !r.enabled })
    toast.success(r.enabled ? '已下架「' + r.name + '」' : '已上架「' + r.name + '」')
    await load()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '操作失败')
  }
}

async function removeReward(r: Reward) {
  if (!confirm('确定删除奖励「' + r.name + '」吗？兑换记录会保留。')) return
  try {
    await api.delete('/rewards/' + r.id)
    toast.success('已删除')
    await load()
    await loadRedemptions()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '删除失败')
  }
}

function openRedeem(r: Reward) {
  redeemTarget.value = r
  redeemStudentId.value = students.value.length ? students.value[0].id : ''
}

async function submitRedeem() {
  if (!redeemTarget.value) return
  if (!redeemStudentId.value) {
    toast.error('请选择学生')
    return
  }
  redeeming.value = true
  try {
    const res = await api.post('/rewards/' + redeemTarget.value.id + '/redeem', {
      studentId: redeemStudentId.value
    })
    const remaining = res.data && res.data.remainingPoints
    toast.success('兑换成功，剩余 ' + remaining + ' 积分')
    redeemTarget.value = null
    await load()
    await loadRedemptions()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '兑换失败')
  } finally {
    redeeming.value = false
  }
}

async function revoke(x: Redemption) {
  if (!confirm('撤销「' + x.studentName + '」兑换的「' + x.rewardName + '」并退回 ' + x.cost + ' 积分？')) return
  try {
    const res = await api.post('/rewards/redemptions/' + x.id + '/revoke')
    const remaining = res.data && res.data.remainingPoints
    toast.success('已撤销，当前积分 ' + remaining)
    await load()
    await loadRedemptions()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '撤销失败')
  }
}

onMounted(async () => {
  try {
    await loadClasses()
  } catch (e) {
    console.error('班级加载失败:', e)
  }
  await load()
  await loadRedemptions()
})

watch(currentClassId, async () => {
  await load()
  await loadRedemptions()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 顶部 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-3">
      <div class="flex-1 min-w-[180px]">
        <h2 class="text-base font-bold text-slate-800">奖励兑换</h2>
        <p class="text-xs text-slate-400 mt-1">
          {{ className || '未选择班级' }} · 共 {{ rewards.length }} 个奖励
        </p>
      </div>
      <button
        @click="openCreate"
        :disabled="!currentClassId"
        class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40 hover:bg-indigo-600"
      >+ 新增奖励</button>
    </div>

    <!-- 一键添加建议奖励 -->
    <div
      v-if="currentClassId && missingSuggestions.length"
      class="bg-indigo-50/60 border border-indigo-100 rounded-2xl p-3"
    >
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-xs text-indigo-600 font-medium">建议奖励：</span>
        <button
          v-for="s in missingSuggestions"
          :key="s.name"
          @click="addSuggestion(s)"
          class="px-2.5 py-1 rounded-full bg-white border border-indigo-100 text-xs text-slate-700 hover:border-indigo-300"
        >{{ s.icon }} {{ s.name }} · {{ s.cost }}分</button>
        <button
          @click="addAllSuggestions"
          class="ml-auto px-3 py-1 rounded-full bg-indigo-500 text-white text-xs"
        >一键添加全部</button>
      </div>
    </div>

    <div v-if="!currentClassId" class="bg-white rounded-2xl p-8 text-center shadow-sm">
      <div class="text-4xl mb-2">📚</div>
      <h3 class="text-base font-bold text-slate-800">还没有班级</h3>
      <p class="mt-1 text-sm text-slate-500">先建一个班级，就能导入学生名单开始用了。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <router-link to="/admin/settings" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去建班级</router-link>
        <router-link to="/" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">去大屏</router-link>
      </div>
    </div>

    <div v-else-if="errorMsg" class="bg-white rounded-2xl p-6 shadow-sm text-center">
      <p class="text-rose-500 text-sm mb-3">{{ errorMsg }}</p>
      <button @click="load" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">重试</button>
    </div>

    <div v-else-if="loading" class="bg-white rounded-2xl shadow-sm text-center text-slate-400 py-16">加载中…</div>

    <div v-else-if="!rewards.length" class="bg-white rounded-2xl p-8 shadow-sm text-center text-slate-400 text-sm">
      还没有奖励。点「新增奖励」，或从上面的建议奖励里挑几个一键添加。
    </div>

    <!-- 奖励卡 -->
    <div v-else class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
      <div
        v-for="r in rewards"
        :key="r.id"
        class="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 flex flex-col"
        :class="r.enabled ? '' : 'opacity-60'"
      >
        <div class="flex items-start gap-3">
          <span class="w-11 h-11 rounded-2xl bg-indigo-50 flex items-center justify-center text-2xl shrink-0">{{ r.icon }}</span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="font-bold text-slate-800 truncate">{{ r.name }}</span>
              <span
                v-if="!r.enabled"
                class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-400 shrink-0"
              >已下架</span>
            </div>
            <div class="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-slate-400">
              <span class="text-indigo-600 font-bold text-sm">{{ r.cost }} 分</span>
              <span>· {{ stockText(r.stock) }}</span>
              <span>· 已兑 {{ r.redeemedCount }}</span>
            </div>
          </div>
        </div>

        <p class="mt-2 text-xs text-slate-500 min-h-[18px]">{{ r.description || ' ' }}</p>

        <div class="mt-3 flex items-center gap-2">
          <button
            @click="openRedeem(r)"
            :disabled="!r.enabled || r.stock === 0"
            class="flex-1 px-3 py-1.5 rounded-lg text-xs bg-indigo-500 text-white disabled:opacity-40"
          >兑换</button>
          <button
            @click="toggleEnabled(r)"
            class="px-2.5 py-1.5 rounded-lg text-xs bg-slate-100 text-slate-600 hover:bg-slate-200"
          >{{ r.enabled ? '下架' : '上架' }}</button>
          <button
            @click="removeReward(r)"
            class="px-2.5 py-1.5 rounded-lg text-xs bg-slate-100 text-slate-400 hover:text-rose-500"
          >删除</button>
        </div>
      </div>
    </div>

    <!-- 兑换流水 -->
    <div v-if="currentClassId" class="bg-white rounded-2xl shadow-sm overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-50 flex items-center justify-between">
        <h3 class="text-sm font-bold text-slate-700">最近兑换记录</h3>
        <button @click="loadRedemptions" class="text-xs text-slate-400 hover:text-indigo-500">刷新</button>
      </div>
      <div v-if="recordsLoading" class="text-center text-slate-400 text-sm py-8">加载中…</div>
      <div v-else-if="!redemptions.length" class="text-center text-slate-400 text-sm py-8">还没有兑换记录。</div>
      <div v-else class="divide-y divide-slate-50">
        <div v-for="x in redemptions" :key="x.id" class="px-4 py-3 flex flex-wrap items-center gap-2 text-sm">
          <span class="text-lg">{{ x.rewardIcon }}</span>
          <span class="font-medium text-slate-700">{{ x.rewardName }}</span>
          <span class="text-slate-400 text-xs">· {{ x.studentName }}</span>
          <span class="text-indigo-600 text-xs font-medium">-{{ x.cost }} 分</span>
          <span
            class="text-[11px] px-1.5 py-0.5 rounded"
            :class="STATUS_STYLE[x.status] || STATUS_STYLE.pending"
          >{{ STATUS_LABEL[x.status] || x.status }}</span>
          <span class="text-xs text-slate-300">{{ fmtDateTime(x.createdAt) }}</span>
          <button
            v-if="x.status !== 'revoked'"
            @click="revoke(x)"
            class="ml-auto text-xs text-slate-400 hover:text-rose-500"
          >撤销并退分</button>
        </div>
      </div>
    </div>

    <!-- 新增奖励弹窗 -->
    <div v-if="showCreate" class="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-md p-5">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-base font-bold text-slate-800">新增奖励</h3>
          <button @click="showCreate = false" class="text-slate-400 hover:text-slate-600">✕</button>
        </div>

        <div class="space-y-3">
          <div>
            <label class="block text-xs text-slate-500 mb-1">名称（≤30 字）</label>
            <input
              v-model="createForm.name"
              maxlength="30"
              placeholder="例如：换座位"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-xs text-slate-500 mb-1">价格（分）</label>
              <input
                v-model.number="createForm.cost"
                type="number"
                min="1"
                max="10000"
                class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label class="block text-xs text-slate-500 mb-1">库存（-1 不限）</label>
              <input
                v-model.number="createForm.stock"
                type="number"
                min="-1"
                class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div>
            <label class="block text-xs text-slate-500 mb-1">图标（一个 emoji）</label>
            <input
              v-model="createForm.icon"
              maxlength="4"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label class="block text-xs text-slate-500 mb-1">说明（≤200 字，可留空）</label>
            <textarea
              v-model="createForm.description"
              rows="2"
              maxlength="200"
              class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
            ></textarea>
          </div>
        </div>

        <div class="mt-5 flex justify-end gap-2">
          <button @click="showCreate = false" class="px-4 py-2 rounded-xl text-sm border border-slate-200 text-slate-600">取消</button>
          <button
            @click="submitCreate"
            :disabled="creating"
            class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40"
          >{{ creating ? '保存中…' : '保存' }}</button>
        </div>
      </div>
    </div>

    <!-- 兑换弹窗 -->
    <div v-if="redeemTarget" class="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-sm p-5">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-base font-bold text-slate-800">兑换「{{ redeemTarget.name }}」</h3>
          <button @click="redeemTarget = null" class="text-slate-400 hover:text-slate-600">✕</button>
        </div>

        <div class="rounded-xl bg-indigo-50/70 px-3 py-2 text-xs text-indigo-700 mb-3">
          {{ redeemTarget.icon }} 需要 {{ redeemTarget.cost }} 分 · {{ stockText(redeemTarget.stock) }}
        </div>

        <label class="block text-xs text-slate-500 mb-1">选择学生</label>
        <select
          v-model="redeemStudentId"
          class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
        >
          <option v-if="!students.length" value="">（本班还没有学生）</option>
          <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}（{{ s.totalPoints }} 分）</option>
        </select>

        <p v-if="redeemStudent" class="mt-2 text-xs" :class="canAfford ? 'text-emerald-600' : 'text-rose-500'">
          {{ canAfford ? '积分足够，兑换后剩 ' + (redeemStudent.totalPoints - redeemTarget.cost) + ' 分' : '积分不足，还差 ' + (redeemTarget.cost - redeemStudent.totalPoints) + ' 分' }}
        </p>

        <div class="mt-5 flex justify-end gap-2">
          <button @click="redeemTarget = null" class="px-4 py-2 rounded-xl text-sm border border-slate-200 text-slate-600">取消</button>
          <button
            @click="submitRedeem"
            :disabled="redeeming || !canAfford"
            class="px-4 py-2 rounded-xl text-sm bg-indigo-500 text-white disabled:opacity-40"
          >{{ redeeming ? '兑换中…' : '确认兑换' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
