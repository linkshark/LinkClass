<script setup lang="ts">
// 小组视图（task：教室大屏三视图之「小组」）
// 纯展示组件：小组/成员/本周分全部由 Home.vue 传入（GET /api/groups/:classId）。
// 点成员名 → emit('pick')，由父级复用现有 openDetailPanel 加分。
import { computed } from 'vue'

interface GroupMember {
  id: string
  name: string
  weekPoints: number
}

interface GroupItem {
  id: string
  name: string
  weekPoints: number
  memberCount: number
  members: GroupMember[]
}

const props = defineProps<{
  groups: GroupItem[]
  loading?: boolean
  error?: string
}>()

const emit = defineEmits<{
  (e: 'pick', member: GroupMember): void
  (e: 'refresh'): void
}>()

// 按本周总分降序（同分按组名，保证渲染稳定不跳动）
const rankedGroups = computed<GroupItem[]>(() =>
  [...props.groups].sort((a, b) => {
    const diff = (b.weekPoints || 0) - (a.weekPoints || 0)
    if (diff !== 0) return diff
    return String(a.name).localeCompare(String(b.name))
  })
)

// 前三名金/银/铜
function medalClass(i: number): string {
  if (i === 0) return 'bg-gradient-to-r from-yellow-300 to-amber-400 text-amber-900'
  if (i === 1) return 'bg-gradient-to-r from-gray-200 to-gray-300 text-gray-700'
  if (i === 2) return 'bg-gradient-to-r from-orange-200 to-amber-300 text-orange-800'
  return 'bg-white/80 text-gray-500'
}
function medalText(i: number): string {
  if (i === 0) return '🥇'
  if (i === 1) return '🥈'
  if (i === 2) return '🥉'
  return String(i + 1)
}
</script>

<template>
  <div class="rounded-3xl bg-white/80 backdrop-blur p-4 shadow-lg border border-orange-100">
    <!-- 标题条 -->
    <div class="flex flex-wrap items-center justify-between gap-2 mb-3 px-1">
      <h3 class="text-lg font-bold text-gray-800 flex items-center gap-2">
        <span class="text-2xl">👥</span> 小组积分榜
        <span class="text-sm font-normal text-gray-500">按本周总分排序 · 点成员名可直接加分</span>
      </h3>
      <button
        @click="emit('refresh')"
        class="px-3 py-1.5 rounded-lg text-sm bg-white hover:bg-orange-50 shadow-sm border border-orange-100 font-medium text-gray-600"
        title="重新拉取小组数据"
      >
        🔄 刷新
      </button>
    </div>

    <!-- 加载中 -->
    <div v-if="loading" class="py-16 text-center text-gray-400">
      <div class="text-5xl mb-3 animate-bounce">👥</div>
      <div class="text-base font-medium">小组数据加载中…</div>
    </div>

    <!-- 拉取失败 -->
    <div v-else-if="error" class="py-16 text-center">
      <div class="text-5xl mb-3">😵</div>
      <div class="text-base font-bold text-gray-600 mb-1">{{ error }}</div>
      <div class="text-sm text-gray-400 mb-4">可能是网络波动，点下面重试</div>
      <button @click="emit('refresh')" class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-6 py-2.5 rounded-2xl font-bold hover:shadow-lg transition-all">
        重试
      </button>
    </div>

    <!-- 没有小组 -->
    <div v-else-if="rankedGroups.length === 0" class="py-16 text-center">
      <div class="text-6xl mb-4 animate-float">👥</div>
      <div class="text-xl font-bold text-gray-700 mb-2">还没有分小组</div>
      <p class="text-gray-500 mb-6">去后台建几个小组，大屏就能看到小组积分榜了。</p>
      <router-link
        to="/admin/groups"
        class="inline-block bg-gradient-to-r from-orange-400 to-pink-500 text-white px-8 py-3 rounded-2xl font-bold text-lg hover:shadow-lg hover:scale-105 transition-all"
      >
        ⚙️ 去后台分组
      </router-link>
    </div>

    <!-- 小组卡片 -->
    <div v-else class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      <div
        v-for="(g, i) in rankedGroups"
        :key="g.id"
        class="rounded-3xl p-4 border-2 transition-shadow hover:shadow-xl"
        :class="i === 0 ? 'bg-gradient-to-br from-yellow-50 to-amber-50 border-yellow-300' : 'bg-white/90 border-orange-100'"
      >
        <!-- 组头：名次 + 组名 + 本周总分 -->
        <div class="flex items-center gap-2 mb-3">
          <span class="w-8 h-8 rounded-full flex items-center justify-center font-black text-sm shrink-0" :class="medalClass(i)">
            {{ medalText(i) }}
          </span>
          <div class="flex-1 min-w-0">
            <div class="text-lg font-bold text-gray-800 truncate">{{ g.name }}</div>
            <div class="text-xs text-gray-500">{{ g.memberCount || g.members.length }} 人</div>
          </div>
          <div class="text-right shrink-0">
            <div class="text-3xl font-black text-orange-500 tabular-nums leading-none">{{ g.weekPoints || 0 }}</div>
            <div class="text-xs text-gray-400 mt-1">本周总分</div>
          </div>
        </div>

        <!-- 成员：本周分 -->
        <div class="space-y-1.5">
          <button
            v-for="m in g.members"
            :key="m.id"
            @click="emit('pick', m)"
            class="w-full flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 bg-orange-50/60 hover:bg-gradient-to-r hover:from-orange-100 hover:to-pink-100 transition-colors text-left"
            :title="'点击给 ' + m.name + ' 加分'"
          >
            <span class="text-base font-medium text-gray-700 truncate">{{ m.name }}</span>
            <span class="text-sm font-bold tabular-nums shrink-0" :class="(m.weekPoints || 0) >= 0 ? 'text-orange-500' : 'text-red-500'">{{ (m.weekPoints || 0) > 0 ? '+' : '' }}{{ m.weekPoints || 0 }}</span>
          </button>
          <div v-if="g.members.length === 0" class="text-sm text-gray-400 px-3 py-2">还没有成员</div>
        </div>
      </div>
    </div>
  </div>
</template>
