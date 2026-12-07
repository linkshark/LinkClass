<script setup lang="ts">
import { ref, computed } from 'vue'

interface Props {
  src: string
  alt?: string
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full'
  rounded?: boolean
  roundedClass?: string
  hoverScale?: boolean
  showLoading?: boolean
  fixedEmojiSize?: boolean
  // 等级体量成长（task-26③）：传入 1~8 时图片按体型缩放 lv1≈0.78 → lv8≈1.16，
  // 放大的是外层包装，不与外层 pet-idle 动画/内层 hover 缩放冲突
  level?: number
}

const props = withDefaults(defineProps<Props>(), {
  alt: '',
  size: 'md',
  rounded: true,
  roundedClass: '',
  hoverScale: true,
  showLoading: true,
  fixedEmojiSize: false,
  level: 0
})

const isLoaded = ref(false)
const hasError = ref(false)

const sizeClasses = computed(() => {
  const sizes: Record<string, string> = {
    sm: 'w-8 h-8',
    md: 'w-12 h-12',
    lg: 'w-16 h-16',
    xl: 'w-24 h-24',
    full: 'w-full h-full'
  }
  return sizes[props.size] || sizes.md
})

const roundedClass = computed(() => {
  if (props.roundedClass) return props.roundedClass
  return props.rounded ? 'rounded-full' : ''
})

// 根据尺寸调整表情大小
const emojiSizeClass = computed(() => {
  // 如果固定表情大小，使用固定的小尺寸
  if (props.fixedEmojiSize) {
    return 'text-xl'
  }
  const sizes: Record<string, string> = {
    sm: 'text-sm',
    md: 'text-xl',
    lg: 'text-3xl',
    xl: 'text-5xl',
    full: 'text-6xl'
  }
  return sizes[props.size] || sizes.md
})

// 等级→体量缩放（0=不启用）：origin 底部中心，"脚踩地面长大"，高年级画面顶到边即视觉上限
const levelScaleStyle = computed(() => {
  if (props.level < 1 || props.level > 8) return {}
  // lv1 约 77% → lv8 恰好 100%（原来放到 116% 会被卡片 overflow-hidden 裁掉头顶/光环）
  const s = 0.74 + props.level * 0.0325
  return { transform: `scale(${s.toFixed(3)})`, transformOrigin: 'center bottom' as const }
})

function onLoad() {
  isLoaded.value = true
}

function onError() {
  hasError.value = true
  isLoaded.value = true
}

// 随机选择加载动画表情
const loadingEmojis = ['🐾', '🐕', '🐈', '🐇', '🐹', '🦆', '🦙', '🐼', '🐯', '🦄', '🐉', '🦅']
const randomEmoji = computed(() => loadingEmojis[Math.floor(Math.random() * loadingEmojis.length)])
</script>

<template>
  <div 
    class="relative flex items-center justify-center"
    :class="[
      sizeClasses,
      roundedClass
    ]"
  >
    <!-- 加载状态 - 可爱动物爪印动画 -->
    <Transition name="fade">
      <div 
        v-if="showLoading && !isLoaded" 
        class="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-orange-100 to-pink-100"
      >
        <!-- 爪印动画 -->
        <div class="flex flex-col items-center gap-2">
          <span :class="[emojiSizeClass, 'animate-bounce']">{{ randomEmoji }}</span>
          <!-- 爪印轨迹 -->
          <div class="flex gap-1 text-xs">
            <span class="animate-pulse" style="animation-delay: 0ms">🐾</span>
            <span class="animate-pulse" style="animation-delay: 150ms">🐾</span>
            <span class="animate-pulse" style="animation-delay: 300ms">🐾</span>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 错误状态 -->
    <Transition name="fade">
      <div 
        v-if="hasError" 
        class="absolute inset-0 flex items-center justify-center bg-gray-100"
      >
        <span :class="[emojiSizeClass, 'text-gray-400']">🐕</span>
      </div>
    </Transition>

    <!-- 图片（外层包装承载等级体量缩放） -->
    <div class="w-full h-full flex items-center justify-center transition-transform duration-500" :style="levelScaleStyle">
      <img
        :src="src"
        :alt="alt"
        loading="lazy"
        class="w-full h-full object-contain transition-all duration-300"
        :class="[
          isLoaded ? 'opacity-100' : 'opacity-0',
          hoverScale ? 'hover:scale-110' : ''
        ]"
        @load="onLoad"
        @error="onError"
      />
    </div>
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
