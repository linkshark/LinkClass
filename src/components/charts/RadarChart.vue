<script setup lang="ts">
// 五维雷达图：手写 SVG，不引 ECharts（体积与兼容考虑）
// 入参 score 语义为「与全班对比的百分位 0-100」，组件本身不做排名计算。
import { computed } from 'vue'

interface RadarValue {
  label: string
  score: number
  hasData: boolean
}

const props = withDefaults(defineProps<{
  values: RadarValue[]
  size?: number
}>(), {
  size: 280
})

const ROUNDS = [0.25, 0.5, 0.75, 1]

// 兼容 id：同页多个雷达图时渐变不串
const uid = 'radar-' + Math.random().toString(36).slice(2, 7)

const viewW = computed(() => props.size)
const viewH = computed(() => Math.round(props.size * 0.86))
const cx = computed(() => viewW.value / 2)
const cy = computed(() => Math.round(viewH.value * 0.5))
const R = computed(() => Math.round(Math.min(viewW.value, viewH.value) * 0.33))
const labelR = computed(() => R.value + Math.round(viewW.value * 0.085))

interface Axis {
  label: string
  score: number
  hasData: boolean
  x: number
  y: number
  ax: number
  ay: number
  lx: number
  ly: number
  anchor: 'start' | 'middle' | 'end'
  dy: number
}

function clamp(v: number): number {
  const n = Number(v)
  if (!isFinite(n)) return 0
  return Math.max(0, Math.min(100, n))
}

// 粗略估算文本像素宽度（12px 字号）
function estimateWidth(text: string): number {
  const s = String(text || '')
  let w = 0
  for (let i = 0; i < s.length; i++) {
    w += /[\u4e00-\u9fa5]/.test(s.charAt(i)) ? 12 : 7
  }
  return w
}

const axes = computed<Axis[]>(() => {
  const list = props.values || []
  const n = list.length
  if (!n) return []
  const r = R.value
  const C = cx.value, Y = cy.value
  const lr = labelR.value
  return list.map((v, i) => {
    const angle = (-Math.PI / 2) + (i * Math.PI * 2) / n
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const has = !!v.hasData
    const score = clamp(v.score)
    const rad = has ? (r * score) / 100 : 0
    let anchor: 'start' | 'middle' | 'end' = 'middle'
    if (cos > 0.25) anchor = 'start'
    else if (cos < -0.25) anchor = 'end'
    // 标签宽度估算（中文按 1 字宽，英文按 0.6），再夹到画布内避免裁切
    const est = estimateWidth(v.label) + 4
    let lx = C + cos * lr
    if (anchor === 'start') lx = Math.min(lx, viewW.value - est - 2)
    else if (anchor === 'end') lx = Math.max(lx, est + 2)
    else lx = Math.max(est / 2 + 2, Math.min(lx, viewW.value - est / 2 - 2))
    return {
      label: v.label,
      score,
      hasData: has,
      x: C + cos * rad,
      y: Y + sin * rad,
      ax: C + cos * r,
      ay: Y + sin * r,
      lx,
      ly: Y + sin * lr,
      anchor,
      dy: sin < -0.5 ? -3 : sin > 0.5 ? 11 : 4
    }
  })
})

function ringPoints(f: number): string {
  const list = axes.value
  const n = list.length
  if (!n) return ''
  const r = R.value * f
  const C = cx.value, Y = cy.value
  const pts: string[] = []
  for (let i = 0; i < n; i++) {
    const angle = (-Math.PI / 2) + (i * Math.PI * 2) / n
    pts.push((C + Math.cos(angle) * r).toFixed(1) + ',' + (Y + Math.sin(angle) * r).toFixed(1))
  }
  return pts.join(' ')
}

const dataPoints = computed(() => axes.value.map((a) => a.x.toFixed(1) + ',' + a.y.toFixed(1)).join(' '))
</script>

<template>
  <div class="w-full">
    <!-- 空态 -->
    <div v-if="!axes.length" class="flex flex-col items-center justify-center py-10 text-center">
      <svg :viewBox="`0 0 ${viewW} ${viewH}`" class="w-full block mx-auto opacity-60" :style="{ maxWidth: viewW + 'px' }">
        <circle :cx="cx" :cy="cy" :r="R" fill="none" stroke="#e2e8f0" stroke-dasharray="4 4" />
        <text :x="cx" :y="cy + 4" text-anchor="middle" font-size="12" fill="#94a3b8">暂无维度数据</text>
      </svg>
    </div>

    <svg v-else :viewBox="`0 0 ${viewW} ${viewH}`" class="w-full block mx-auto"
         :style="{ maxWidth: viewW + 'px' }" role="img" aria-label="五维雷达图">
      <defs>
        <linearGradient :id="uid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#6366f1" stop-opacity="0.35" />
          <stop offset="100%" stop-color="#8b5cf6" stop-opacity="0.12" />
        </linearGradient>
      </defs>

      <!-- 同心五边形网格 -->
      <polygon
        v-for="f in ROUNDS"
        :key="'ring-' + f"
        :points="ringPoints(f)"
        fill="none"
        stroke="#e2e8f0"
        stroke-width="1"
      />

      <!-- 轴线 -->
      <line
        v-for="(a, i) in axes"
        :key="'axis-' + i"
        :x1="cx"
        :y1="cy"
        :x2="a.ax"
        :y2="a.ay"
        stroke="#eef2f7"
        stroke-width="1"
      />

      <!-- 数据多边形 -->
      <polygon
        :points="dataPoints"
        :fill="`url(#${uid})`"
        stroke="#6366f1"
        stroke-width="2"
        stroke-linejoin="round"
      />

      <!-- 数据点 -->
      <template v-for="(a, i) in axes" :key="'dot-' + i">
        <circle
          v-if="a.hasData"
          :cx="a.x"
          :cy="a.y"
          r="3.2"
          fill="#fff"
          stroke="#4f46e5"
          stroke-width="2"
        />
      </template>

      <!-- 维度标签 -->
      <text
        v-for="(a, i) in axes"
        :key="'lb-' + i"
        :x="a.lx"
        :y="a.ly + a.dy"
        :text-anchor="a.anchor"
        font-size="12"
        :fill="a.hasData ? '#475569' : '#cbd5e1'"
        font-weight="600"
      >{{ a.label }}</text>
      <text
        v-for="(a, i) in axes"
        :key="'sc-' + i"
        :x="a.lx"
        :y="a.ly + a.dy + 13"
        :text-anchor="a.anchor"
        font-size="10"
        :fill="a.hasData ? '#94a3b8' : '#e2e8f0'"
      >{{ a.hasData ? Math.round(a.score) : '数据不足' }}</text>
    </svg>
  </div>
</template>
