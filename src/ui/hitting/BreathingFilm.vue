<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { breathScale } from './timing'

const props = defineProps<{ stage: number; running: boolean; poster: string; src: string }>()
const emit = defineEmits<{ breath: [scale: number]; blocked: [value: boolean] }>()
const player = ref<HTMLVideoElement>()
let video: HTMLVideoElement
let frame = 0
let fallback = 0
let url = ''
let alive = false
const abort = new AbortController()

function sync() {
  if (!alive || !props.running || video.paused) return
  if (typeof video.requestVideoFrameCallback === 'function') {
    frame = video.requestVideoFrameCallback((_, info) => {
      if (!alive || !props.running) return
      emit('breath', breathScale(props.stage, info.mediaTime))
      sync()
    })
  } else {
    emit('breath', breathScale(props.stage, video.currentTime))
    fallback = requestAnimationFrame(sync)
  }
}
function stop() {
  if (frame) video.cancelVideoFrameCallback(frame)
  cancelAnimationFrame(fallback)
  frame = fallback = 0
  video.pause()
}
function play() {
  if (!alive || !url) return
  if (!props.running) return stop()
  video.play().catch((error: DOMException) => {
    if (alive && props.running && error.name !== 'AbortError') emit('blocked', true)
  })
}
function onPlay() {
  emit('blocked', false)
  if (!frame && !fallback) sync()
}
watch(() => props.running, play)
onMounted(async () => {
  video = player.value!
  video.muted = true
  alive = true
  try {
    // These small local clips are precached in full. Blob URLs also support
    // Safari byte-range reads offline and avoid refetching at every loop.
    const response = await fetch(props.src, { signal: abort.signal })
    if (!response.ok) throw new Error('film unavailable')
    const blob = await response.blob()
    if (!alive) return
    url = URL.createObjectURL(blob)
    video.src = url
    play()
  } catch {
    if (alive) emit('blocked', true)
  }
})
onBeforeUnmount(() => {
  alive = false
  abort.abort()
  stop()
  video.removeAttribute('src')
  video.load()
  if (url) URL.revokeObjectURL(url)
})
</script>
<template>
  <video
    ref="player"
    muted
    loop
    playsinline
    disablepictureinpicture
    :poster="poster"
    aria-hidden="true"
    @play="onPlay"
    @error="emit('blocked', true)"
  />
</template>
