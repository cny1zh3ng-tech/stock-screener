<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import BreathingFilm from './BreathingFilm.vue'
import { strikeState } from './model'
import { contactFrame, loadCell, swingFrames } from './timing'
import swingUrl from './film/swing.webp'

const clips = import.meta.glob<string>('./film/idle-*.mp4', { eager: true, import: 'default' })
const posters = import.meta.glob<string>('./film/idle-*.webp', { eager: true, import: 'default' })
const bridges = import.meta.glob<string>('./film/load-*.webp', { eager: true, import: 'default' })
const props = defineProps<{ count: number; total: number; unavailable?: boolean }>()
const state = computed(() => strikeState(props.count, props.total))
const field = ref<HTMLElement>()
const circle = ref<HTMLElement>()
const rim = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const flash = ref<HTMLElement>()
const stage = ref(state.value.stage)
const active = ref(false)
const contact = ref(false)
const paused = ref(false)
const blocked = ref(false)
const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
const reduced = ref(motion.matches)
const visible = ref(true)
const foreground = ref(!document.hidden)
const enabled = computed(() => visible.value && foreground.value && !reduced.value)
const playing = computed(() => enabled.value && !paused.value && !active.value)
const poster = computed(() => posters['./film/idle-' + (stage.value + 1) + '.webp'])
const clip = computed(() => clips['./film/idle-' + (stage.value + 1) + '.mp4'])
const sheets: HTMLImageElement[] = []
let ctx: CanvasRenderingContext2D | null
let observer: IntersectionObserver | undefined
let raf = 0
let position = stage.value
let resolveShot: (() => void) | undefined
let scale = 1.03

function setBreath(value: number) {
  if (active.value || !playing.value) return
  scale = value
  rim.value?.style.setProperty('--breath', String(value))
}
function toggle() {
  if (blocked.value) {
    // Retry within a user gesture on phones that block muted autoplay.
    void field.value
      ?.querySelector('video')
      ?.play()
      .catch(() => {
        blocked.value = true
      })
    return
  }
  paused.value = !paused.value
}
function warm() {
  if (reduced.value || sheets.length) return
  for (let i = 1; i <= 6; i++) {
    const sheet = new Image()
    sheet.src = i === 6 ? swingUrl : bridges['./film/load-' + i + '.webp']
    sheets.push(sheet)
    const still = new Image()
    still.src = posters['./film/idle-' + i + '.webp']
  }
}
function available(start: number, end: number) {
  if (!ctx || !enabled.value || !sheets.length) return false
  for (let i = Math.floor(Math.min(start, end)); i < Math.max(start, end); i++) {
    if (!sheets[i]?.complete || !sheets[i]?.naturalWidth) return false
  }
  return true
}
function paint(index: number, cell: number) {
  const sheet = sheets[index]
  const columns = index === 5 ? 5 : 4
  const width = sheet.naturalWidth / columns
  const height = sheet.naturalHeight / (index === 5 ? 6 : 3)
  ctx!.drawImage(
    sheet,
    (cell % columns) * width,
    Math.floor(cell / columns) * height,
    width,
    height,
    0,
    0,
    616,
    560,
  )
}

function settle() {
  cancelAnimationFrame(raf)
  raf = 0
  const changed = stage.value !== state.value.stage
  stage.value = position = state.value.stage
  if (changed) blocked.value = false
  active.value = false
  contact.value = false
  circle.value?.style.removeProperty('opacity')
  if (flash.value) flash.value.style.opacity = '0'
  if (changed || reduced.value) scale = 1.03
  rim.value?.style.setProperty('--breath', String(scale))
  resolveShot?.()
  resolveShot = undefined
}

// One interruptible path. Reversing a condition runs the same frames
// backwards from the current fractional position, without a command queue.
function animate(target: number, shoot = false) {
  cancelAnimationFrame(raf)
  const from = position
  if (!available(from, shoot ? 6 : target)) return settle()
  const distance = Math.abs(target - from)
  const prep = distance === 0 ? 0 : shoot ? 90 + distance * 47 : 145 + distance * 110
  const start = performance.now()
  const fade = active.value ? 0 : Math.min(70, prep * 0.45)
  const layer = canvas.value!
  active.value = true
  let previous = -1
  function tick(now: number) {
    const elapsed = Math.max(0, now - start)
    layer.style.opacity = String(fade ? Math.min(1, elapsed / fade) : 1)
    if (elapsed < prep) {
      const t = elapsed / prep
      position = from + (target - from) * t
      const { sheet, cell } = loadCell(position - (target < from ? 1e-6 : 0))
      const id = sheet * 100 + cell
      if (previous !== id) paint(sheet, cell)
      previous = id
      rim.value!.style.setProperty('--breath', String(scale + (1.03 - scale) * t))
    } else if (shoot) {
      const frame = (elapsed - prep) * 0.045
      const cell = Math.min(swingFrames - 1, Math.floor(frame))
      if (previous !== 500 + cell) paint(5, cell)
      previous = 500 + cell
      circle.value!.style.opacity = String(Math.max(0, Math.min(1, (contactFrame - frame) / 5)))
      const progress = (frame - contactFrame) / (swingFrames - contactFrame)
      if (progress >= 0) {
        contact.value = true
        const el = flash.value!
        el.style.opacity = String(Math.min(1, 0.7 + progress * 1.4))
        el.style.transform = 'translate(-50%,-50%) scale(' + (0.45 + progress ** 2 * 12) + ')'
      }
      if (frame >= swingFrames) {
        // Keep the last frame up until navigation replaces this page.
        resolveShot?.()
        resolveShot = undefined
        raf = requestAnimationFrame(settle)
        return
      }
    } else return settle()
    raf = requestAnimationFrame(tick)
  }
  tick(start)
}
watch(
  () => state.value.stage,
  (target) => {
    if (!resolveShot) animate(target)
  },
)
function swing() {
  if (resolveShot || reduced.value || !foreground.value || !field.value || !circle.value || !flash.value)
    return
  const bounds = field.value.getBoundingClientRect()
  if (bounds.top < 0 || bounds.bottom > innerHeight)
    field.value.scrollIntoView({ behavior: 'instant', block: 'start' })
  visible.value = true
  if (!available(position, 6)) return
  const box = circle.value.getBoundingClientRect()
  const el = flash.value
  el.style.left = box.left + box.width / 2 + 'px'
  el.style.top = box.top + box.height / 2 + 'px'
  el.style.width = Math.max(box.width, Math.hypot(innerWidth, innerHeight) / 6) + 'px'
  return new Promise<void>((resolve) => {
    resolveShot = resolve
    animate(5, true)
  })
}
defineExpose({ swing })

function refresh() {
  reduced.value = motion.matches
  foreground.value = !document.hidden
  if (!enabled.value) settle()
  else warm()
}
onMounted(() => {
  ctx = canvas.value!.getContext('2d', { alpha: false })
  warm()
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(([entry]) => {
      visible.value = entry.isIntersecting
      if (!visible.value && !resolveShot) settle()
    })
    observer.observe(field.value!)
  }
  document.addEventListener('visibilitychange', refresh)
  motion.addEventListener('change', refresh)
})
onBeforeUnmount(() => {
  settle()
  observer?.disconnect()
  document.removeEventListener('visibilitychange', refresh)
  motion.removeEventListener('change', refresh)
})
</script>

<template>
  <section ref="field" class="field" aria-label="好球区">
    <div class="stadium" :style="{ backgroundImage: 'url(' + poster + ')' }">
      <img v-if="reduced" :src="poster" alt="" />
      <BreathingFilm
        v-else
        :key="stage"
        :stage="stage"
        :poster="poster"
        :src="clip"
        :running="playing"
        @breath="setBreath"
        @blocked="blocked = $event"
      />
      <canvas v-show="active" ref="canvas" width="616" height="560" aria-hidden="true" />
    </div>
    <header>
      <h1><i>Hitting</i>好球区</h1>
      <button
        v-if="!reduced"
        class="motion"
        type="button"
        :disabled="active"
        :aria-label="paused || blocked ? '继续呼吸' : '暂停呼吸'"
        :aria-pressed="paused || blocked"
        @click="toggle"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path :d="paused || blocked ? 'M8 5L19 12L8 19Z' : 'M7 6H10V18H7ZM14 6H17V18H14Z'" />
        </svg>
      </button>
    </header>
    <div
      ref="circle"
      class="zone"
      aria-live="polite"
      aria-atomic="true"
      :class="{ empty: total && !count, hit: contact }"
      :style="{ width: state.diameter * 0.85 + '%' }"
    >
      <div ref="rim" class="rim" aria-hidden="true"></div>
      <strong>{{ total && !unavailable ? count.toLocaleString('en-US') : '—' }}</strong>
      <small>{{ unavailable ? '条件缺少数据' : state.percent }}</small>
    </div>
    <Teleport to="body"><div ref="flash" class="strike-flash" aria-hidden="true" /></Teleport>
  </section>
</template>

<style scoped>
.field {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  aspect-ratio: 1.1;
  container-type: size;
  background: #201710;
  color: #fff7e6;
}
.stadium {
  background-size: cover;
  background-position:center 25%;
  position: absolute;
  inset: 9% 0 -9%;
  pointer-events: none;
  mask-image: linear-gradient(transparent, black 7%);
  -webkit-mask-image: linear-gradient(transparent, black 7%);
}
.stadium > * {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position:center 25%;
}
.field:after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(#140d0880, transparent 24%, transparent 82%, #16090252);
}
header {
  position: absolute;
  z-index: 2;
  top: 2%;
  left: 5%;
  right: 3%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-shadow: 0 2px 8px #1a0c05b3;
}
h1 {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 3.7cqw;
  letter-spacing: 0.08em;
  margin: 0;
}
i {
  font:
    italic 700 7.2cqw/1 Georgia,
    serif;
  letter-spacing: -0.055em;
}
.motion {
  width: clamp(34px, 10cqw, 42px);
  height: clamp(34px, 10cqw, 42px);
  display: grid;
  place-items: center;
}
.motion svg {
  fill: currentColor;
  width: 31px;
  border-radius: 50%;
  background: #21120970;
  border: 1px solid #ffefcd77;
  padding: 4px;
}
.zone {
  z-index: 1;
  position: absolute;
  left: 75.5%;
  top: 59%;
  max-width: 62cqh;
  transform: translate(-50%, -50%);
  aspect-ratio: 1;
  isolation: isolate;
  display: grid;
  place-content: center;
  text-align: center;
  container-type: inline-size;
  transition: width 0.35s ease;
  pointer-events: none;
}
.rim {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: 50%;
  transform: scale(var(--breath, 1.03));
  background: radial-gradient(ellipse at 45% 30%, #a6352edf, #68171be8 68%, #ab4028f0);
  border: 1.5px solid #ffe4a5;
  box-shadow:
    0 0 22px #ff8c3961,
    inset 0 0 24px #ff9c5533,
    0 5px 16px #2e070f38;
}
.rim:before,
.rim:after {
  content: '';
  position: absolute;
  border-radius: inherit;
  pointer-events: none;
}
.rim:before {
  inset: 3.2%;
  border: 1px solid #ffdda454;
}
.rim:after {
  inset: -3.4%;
  border: 1px solid #ffda9254;
}
.zone strong {
  font:
    600 27cqw/1.1 Georgia,
    serif;
  letter-spacing: -0.04em;
  font-variant-numeric: tabular-nums;
}
.zone small {
  margin-top: 4px;
  font-size: clamp(10px, 8.3cqw, 14px);
  white-space: nowrap;
}
.empty {
  filter: grayscale(1);
}
.hit {
  opacity: 0;
}
.strike-flash {
  position: fixed;
  z-index: 60;
  aspect-ratio: 1;
  background: var(--bg-surface);
  border-radius: 50%;
  pointer-events: none;
  opacity: 0;
  box-shadow:
    0 0 32px #ffc668,
    0 0 6px 4px #fff4c6,
    0 0 0 2px #ffe0a4,
    0 0 0 8px #ffca6833;
}
@media (prefers-reduced-motion: reduce) {
  .zone {
    transition: none;
  }
  .rim {
    transform: none;
  }
}
</style>
