<script setup lang="ts">
// 学生卡片：独立响应式单元（task-8）
// 单卡加分/换宠只重渲此组件；FX（飘字/粒子/升级闪光）由父级 WS 事件驱动，经 fx prop 注入
import { ref, watch, computed, onBeforeUnmount } from 'vue'
import { getPetType, getStageName, getLevelProgress, calculateLevel, getPetLevelImage } from '@/data/pets'
import PetImage from '@/components/PetImage.vue'

interface Student {
  id: string
  class_id: string
  name: string
  student_no: string | null
  total_points: number
  pet_type: string | null
  pet_level: number
  pet_exp: number
}

export interface CardFx {
  key: number
  delta: number
  levelChanged: boolean
  graduated: boolean
  ts: number
}

const props = defineProps<{
  student: Student
  selected?: boolean
  deleteMarked?: boolean
  showSelectMark?: boolean
  fx?: CardFx | null
}>()

const emit = defineEmits<{ (e: 'click'): void }>()

// 等级辅助（与上游 Home.vue 同逻辑，卡片自包含）
function getDisplayLevel(s: Student): number {
  return calculateLevel(s.pet_exp)
}
function getLevelBgClass(level: number): string {
  if (level >= 10) return 'from-yellow-400 via-amber-400 to-orange-400'
  if (level >= 7) return 'from-pink-400 via-rose-400 to-red-400'
  if (level >= 5) return 'from-purple-400 via-violet-400 to-indigo-400'
  if (level >= 3) return 'from-blue-400 via-cyan-400 to-teal-400'
  return 'from-gray-400 via-slate-400 to-zinc-400'
}
function getLevelBorderClass(level: number): string {
  const borders: Record<number, string> = {
    1: 'border border-gray-200',
    2: 'border-2 border-gray-300',
    3: 'border-2 border-blue-400 shadow-md shadow-blue-400/10',
    4: 'border-2 border-cyan-400 shadow-md shadow-cyan-400/10',
    5: 'border-2 border-purple-400 shadow-lg shadow-purple-400/15',
    6: 'border-2 border-pink-400 shadow-lg shadow-pink-400/20',
    7: 'border-2 border-rose-400 shadow-xl shadow-rose-400/30',
    8: 'border-[3px] border-yellow-400 shadow-xl shadow-yellow-400/40'
  }
  return borders[level] || ''
}
// 等级单一口径：一律用经验实时算（2026-12-07 黑盒测试 M-5：存库的 pet_level 可能与经验不一致）
function displayLevel(): number {
  return calculateLevel(props.student.pet_exp || 0)
}

function petImage(): string {
  if (!props.student.pet_type) return ''
  return getPetLevelImage(props.student.pet_type, displayLevel())
}

// 命名进化阶段（catalog stageNames，如「西高地勇士」），无命名回退宠物名
function stageLabel(): string {
  if (!props.student.pet_type) return '未领养'
  return getStageName(props.student.pet_type, displayLevel())
}

// idle 动画错峰：按学生 id 哈希派生相位与时长（transform/opacity only，40 卡不同步不卡顿）
const idleStyle = computed(() => {
  let h = 0
  for (let i = 0; i < props.student.id.length; i++) h = (h * 31 + props.student.id.charCodeAt(i)) % 997
  return {
    '--idle-delay': `${-(h % 40) / 10}s`,
    '--idle-dur': `${2.2 + (h % 50) / 100}s`
  }
})

// ---- FX：飘字 + 粒子（transform/opacity only，不触发布局）----
interface FloatFx {
  key: number
  delta: number
  x: number
}
interface ParticleFx {
  key: number
  dx: number
  dy: number
  size: number
  color: string
  delay: number
}

const floats = ref<FloatFx[]>([])
const particles = ref<ParticleFx[]>([])
const levelFlash = ref(false)
let timers: ReturnType<typeof setTimeout>[] = []

const POSITIVE_COLORS = ['#22c55e', '#4ade80', '#facc15', '#fb923c']
const NEGATIVE_COLORS = ['#ef4444', '#f87171', '#f43f5e', '#fca5a5']

function playFx() {
  const fx = props.fx
  if (!fx) return

  // 飘字（加分绿 / 扣分红，随机横向偏移避免重叠）
  floats.value.push({ key: fx.key, delta: fx.delta, x: Math.random() * 30 - 15 })
  // 粒子爆发
  const colors = fx.delta > 0 ? POSITIVE_COLORS : NEGATIVE_COLORS
  const count = fx.levelChanged ? 16 : 8
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5
    const dist = 40 + Math.random() * 45
    particles.value.push({
      key: fx.key * 100 + i,
      dx: Math.cos(angle) * dist,
      dy: Math.sin(angle) * dist,
      size: 4 + Math.random() * 5,
      color: colors[i % colors.length],
      delay: Math.random() * 80
    })
  }
  if (fx.levelChanged) {
    levelFlash.value = true
  }

  const t1 = setTimeout(() => {
    floats.value = floats.value.filter(f => f.key !== fx.key)
    particles.value = particles.value.filter(p => p.key !== fx.key * 100)
  }, 1400)
  const t2 = setTimeout(() => { levelFlash.value = false }, 1800)
  timers.push(t1, t2)
}

watch(() => props.fx, playFx, { immediate: true })
onBeforeUnmount(() => timers.forEach(clearTimeout))
</script>

<template>
  <div
    class="bg-white rounded-2xl shadow-card overflow-hidden hover:shadow-card-hover transition-all duration-300 cursor-pointer relative group card-hover focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:ring-offset-2"
    tabindex="0"
    role="button"
    :aria-label="`打开 ${student.name} 的详情`"
    :class="[
      getLevelBorderClass(getDisplayLevel(student)),
      levelFlash ? 'card-level-flash' : '',
      {
        'ring-2 ring-purple-400 ring-offset-2': selected,
        'ring-2 ring-red-400 ring-offset-2': deleteMarked
      }
    ]"
    @click="emit('click')"
    @keydown.enter.prevent="emit('click')"
    @keydown.space.prevent="emit('click')"
  >
    <!-- 评分动效层：飘字 + 粒子（pointer-events-none 不挡点击） -->
    <div class="absolute inset-0 flex items-center justify-center z-20 pointer-events-none overflow-visible">
      <TransitionGroup name="fx-float">
        <div
          v-for="f in floats"
          :key="f.key"
          class="fx-float text-4xl font-black drop-shadow-lg"
          :class="f.delta > 0 ? 'text-green-500' : 'text-red-500'"
          :style="{ transform: `translateX(${f.x}px)` }"
        >
          {{ f.delta > 0 ? '+' : '' }}{{ f.delta }}
          <span class="block text-xl font-bold text-center">{{ f.delta > 0 ? '⭐' : '💫' }}</span>
        </div>
      </TransitionGroup>
      <span
        v-for="p in particles"
        :key="p.key"
        class="fx-particle rounded-full"
        :style="{
          width: p.size + 'px',
          height: p.size + 'px',
          background: p.color,
          animationDelay: p.delay + 'ms',
          ['--dx' as string]: p.dx + 'px',
          ['--dy' as string]: p.dy + 'px'
        }"
      ></span>
    </div>

    <!-- 选中标记 -->
    <Transition name="pop">
      <div
        v-if="showSelectMark"
        class="absolute top-3 left-3 w-7 h-7 rounded-full flex items-center justify-center z-10 shadow-md transition-all"
        :class="(selected || deleteMarked)
          ? 'bg-gradient-to-r from-purple-400 to-pink-400'
          : 'bg-white border-2 border-gray-300'"
      >
        <span v-if="selected || deleteMarked" class="text-white text-sm font-bold">✓</span>
      </div>
    </Transition>

    <!-- 宠物图片区域 -->
    <div
      class="aspect-square flex items-center justify-center relative rounded-t-2xl"
      :class="student.pet_type ? 'bg-gradient-to-br from-orange-100 via-amber-50 to-yellow-100' : 'bg-gradient-to-br from-gray-100 via-slate-50 to-gray-100'"
    >
      <template v-if="student.pet_type">
        <div class="w-full h-full pet-idle" :style="idleStyle" style="border-radius: 14px 14px 0 0; margin: -1px -1px 0 -1px; width: calc(100% + 2px);">
          <PetImage
            :src="petImage()"
            :alt="getPetType(student.pet_type)?.name"
            size="full"
            :rounded="false"
            :show-loading="true"
            :level="displayLevel()"
            class="w-full h-full"
          />
        </div>
      </template>
      <div v-else class="flex flex-col items-center">
        <span class="text-6xl pet-unknown">❓</span>
        <span class="text-xs text-gray-400 mt-2 group-hover:text-orange-400 transition-colors">点击领养</span>
      </div>

      <!-- 等级徽章 -->
      <div
        class="absolute bottom-3 right-3 font-bold px-3 py-1 rounded-full shadow-lg text-white text-sm"
        :class="`bg-gradient-to-r ${getLevelBgClass(getDisplayLevel(student))}`"
      >
        <span v-if="getDisplayLevel(student) >= 10">👑</span>
        <span v-else>Lv.</span>{{ getDisplayLevel(student) }}
      </div>
    </div>

    <!-- 信息区域 -->
    <div class="p-4">
      <div class="flex items-center justify-between mb-2">
        <span class="font-bold text-lg text-gray-800 group-hover:text-orange-500 transition-colors">{{ student.name }}</span>
        <span
          class="text-xs px-2 py-1 rounded-full"
          :class="student.pet_type ? 'bg-gradient-to-r from-orange-100 to-pink-100 text-orange-600' : 'bg-gray-100 text-gray-400'"
        >
          {{ stageLabel() }}
        </span>
      </div>

      <div class="flex items-center justify-between text-sm mb-3">
        <span class="text-gray-500 flex items-center gap-1">
          <template v-if="getLevelProgress(student.pet_exp).isMaxLevel">
            <span class="text-xs text-amber-500 font-medium">🏆 已毕业</span>
          </template>
          <template v-else>
            <span class="text-purple-400">💜</span>
            <span class="font-medium text-purple-600">{{ getLevelProgress(student.pet_exp).current }}</span>
            <span class="text-gray-300">/</span>
            <span>{{ getLevelProgress(student.pet_exp).required }}</span>
          </template>
        </span>
        <span class="font-bold text-lg flex items-center gap-1">
          <span class="text-yellow-400">⭐</span>
          <span class="text-orange-500">{{ student.total_points }}</span>
        </span>
      </div>

      <div class="bg-gray-100 rounded-full h-2.5 overflow-hidden progress-glow">
        <div
          class="rounded-full h-2.5 transition-all duration-500"
          :class="getDisplayLevel(student) >= 5 ? 'bg-gradient-to-r from-purple-400 via-pink-400 to-rose-400' : 'bg-gradient-to-r from-orange-400 via-amber-400 to-yellow-400'"
          :style="{ width: `${getLevelProgress(student.pet_exp).percentage}%` }"
        ></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* idle 动画：呼吸起伏 + 轻微摇摆 + 眨眼脉冲（仅 transform，按卡错相，40 卡 GPU 合成不卡顿） */
.pet-idle {
  animation: petIdle var(--idle-dur, 2.4s) ease-in-out var(--idle-delay, 0s) infinite;
  transform-origin: 50% 92%;
  will-change: transform;
}
@keyframes petIdle {
  0%, 100% { transform: translateY(0) rotate(0deg) scale(1); }
  22% { transform: translateY(-2px) rotate(0.7deg) scale(1.012); }
  45% { transform: translateY(0) rotate(0deg) scale(1); }
  52% { transform: translateY(1px) scale(1, 0.955); }
  60% { transform: translateY(-1.5px) rotate(-0.7deg) scale(1.008); }
  82% { transform: translateY(0) rotate(0.3deg) scale(1.003); }
}
@media (prefers-reduced-motion: reduce) {
  .pet-idle { animation: none; }
}

/* 飘字：上浮淡出（transform/opacity only） */
.fx-float {
  position: absolute;
  animation: fxFloatUp 1.3s ease-out forwards;
  will-change: transform, opacity;
}
@keyframes fxFloatUp {
  0% { opacity: 0; transform: translateY(18px) scale(0.6); }
  18% { opacity: 1; transform: translateY(0) scale(1.15); }
  35% { transform: translateY(-10px) scale(1); }
  100% { opacity: 0; transform: translateY(-56px) scale(0.95); }
}

/* 粒子：从中心炸开（CSS 变量 --dx/--dy 定方向） */
.fx-particle {
  position: absolute;
  left: 50%;
  top: 50%;
  animation: fxParticle 0.95s ease-out forwards;
  will-change: transform, opacity;
}
@keyframes fxParticle {
  0% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
  100% { opacity: 0; transform: translate(calc(-50% + var(--dx)), calc(-50% + var(--dy))) scale(0.3); }
}

/* 升级闪光：卡片描边+光晕脉冲 */
.card-level-flash {
  animation: levelFlash 1.8s ease-out;
}
@keyframes levelFlash {
  0% { box-shadow: 0 0 0 0 rgba(250, 204, 21, 0.9); transform: scale(1); }
  25% { box-shadow: 0 0 28px 8px rgba(250, 204, 21, 0.75); transform: scale(1.04); }
  55% { box-shadow: 0 0 14px 3px rgba(250, 204, 21, 0.4); transform: scale(1.01); }
  100% { box-shadow: 0 0 0 0 rgba(250, 204, 21, 0); transform: scale(1); }
}
</style>
