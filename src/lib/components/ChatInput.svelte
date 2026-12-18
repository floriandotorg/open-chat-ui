<script lang="ts">
import { afterNavigate } from '$app/navigation'
import type { FileAttachment, ImageAttachment } from '#lib/types.ts'
import { tick } from 'svelte'

let {
  onsubmit,
  content = $bindable(''),
  disabled = false,
  isStreaming = false,
  onstop,
  textarea = $bindable(),
}: {
  onsubmit: (content: string, images?: ImageAttachment[], files?: FileAttachment[]) => void
  content?: string
  disabled?: boolean
  isStreaming?: boolean
  onstop?: () => void
  textarea?: HTMLTextAreaElement
} = $props()

let fileInput: HTMLInputElement | undefined = $state()
let dictationState = $state<'idle' | 'recording' | 'transcribing' | 'error'>('idle')
let dictationError = $state('')
let recordingSeconds = $state(0)
let waveformBars = $state<number[]>([])
let microphoneStarting = $state(false)
let recordedAudio: Blob | undefined
let dragCounter = $state(0)
let isDragging = $derived(dragCounter > 0)

interface PendingImage {
  attachment: ImageAttachment
  previewUrl: string
}

const FILE_MIME_TYPES = new Set(['text/csv'])

let pendingImages = $state<PendingImage[]>([])
let pendingFiles = $state<FileAttachment[]>([])
let uploadingCount = $state(0)

const formattedTime = $derived(() => {
  const m = Math.floor(recordingSeconds / 60)
  const s = recordingSeconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
})

const isAcceptedFile = (file: File) => file.type.startsWith('image/') || FILE_MIME_TYPES.has(file.type)

const uploadFile = async (file: File) => {
  if (!isAcceptedFile(file)) return
  ++uploadingCount
  const isImage = file.type.startsWith('image/')
  const previewUrl = isImage ? URL.createObjectURL(file) : ''
  const formData = new FormData()
  formData.append('file', file)
  try {
    const res = await fetch('/api/uploads', { method: 'POST', body: formData })
    if (!res.ok) {
      if (isImage) URL.revokeObjectURL(previewUrl)
      const err = await res.json().catch(() => ({ message: 'Upload failed' }))
      console.error('Upload error:', err.message ?? err)
      return
    }
    const data: { id: string; filename: string; mimeType: string } = await res.json()
    if (isImage) {
      pendingImages = [...pendingImages, { attachment: { id: data.id, mimeType: data.mimeType }, previewUrl }]
    } else {
      pendingFiles = [...pendingFiles, { id: data.id, filename: data.filename, mimeType: data.mimeType }]
    }
  } catch (err) {
    if (isImage) URL.revokeObjectURL(previewUrl)
    console.error('Upload error:', err)
  } finally {
    --uploadingCount
  }
}

const removeImage = (idx: number) => {
  const removed = pendingImages[idx]
  if (removed) URL.revokeObjectURL(removed.previewUrl)
  pendingImages = pendingImages.filter((_, n) => n !== idx)
}

const removeFile = (idx: number) => {
  pendingFiles = pendingFiles.filter((_, n) => n !== idx)
}

const handlePaste = (e: ClipboardEvent) => {
  const items = e.clipboardData?.items
  if (!items) return
  for (let n = 0; n < items.length; ++n) {
    if (items[n].type.startsWith('image/')) {
      e.preventDefault()
      const file = items[n].getAsFile()
      if (file) uploadFile(file)
    }
  }
}

$effect(() => {
  const onDragEnter = (e: DragEvent) => {
    if (disabled || !e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    ++dragCounter
  }
  const onDragLeave = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes('Files')) return
    --dragCounter
    if (dragCounter < 0) dragCounter = 0
  }
  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    dragCounter = 0
    if (disabled) return
    const files = e.dataTransfer?.files
    if (!files) return
    for (let n = 0; n < files.length; ++n) {
      if (isAcceptedFile(files[n])) uploadFile(files[n])
    }
  }
  window.addEventListener('dragenter', onDragEnter)
  window.addEventListener('dragleave', onDragLeave)
  window.addEventListener('dragover', onDragOver)
  window.addEventListener('drop', onDrop)
  return () => {
    window.removeEventListener('dragenter', onDragEnter)
    window.removeEventListener('dragleave', onDragLeave)
    window.removeEventListener('dragover', onDragOver)
    window.removeEventListener('drop', onDrop)
  }
})

const handleFileSelect = () => {
  const files = fileInput?.files
  if (!files) return
  for (let n = 0; n < files.length; ++n) {
    uploadFile(files[n])
  }
  if (fileInput) fileInput.value = ''
}

const handleAttachClick = () => {
  fileInput?.click()
}

const isPhoneCoarsePointer = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches && window.screen.width < 800

const handleKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isPhoneCoarsePointer()) {
    e.preventDefault()
    submit()
  }
}

const submit = () => {
  const trimmed = content.trim()
  if ((!trimmed && !pendingImages.length && !pendingFiles.length) || disabled) return
  const images = pendingImages.length ? pendingImages.map(p => p.attachment) : undefined
  const files = pendingFiles.length ? [...pendingFiles] : undefined
  onsubmit(trimmed, images, files)
  for (const img of pendingImages) URL.revokeObjectURL(img.previewUrl)
  pendingImages = []
  pendingFiles = []
  content = ''
}

afterNavigate(async () => {
  await tick()
  if (textarea && !disabled) textarea.focus()
})

$effect(() => {
  if (CSS.supports('field-sizing', 'content') || !textarea) {
    return
  }
  const input = textarea
  void content
  const frame = requestAnimationFrame(() => {
    input.style.height = 'auto'
    input.style.height = `${input.scrollHeight}px`
  })
  return () => cancelAnimationFrame(frame)
})

const BAR_COUNT = 50
const WAVEFORM_INTERVAL = 20

interface RecordingSession {
  stream: MediaStream
  audioContext?: AudioContext
  recorder?: MediaRecorder
  chunks: Blob[]
  animationFrame?: number
  timerInterval?: ReturnType<typeof setInterval>
  transcribe: boolean
  metering: boolean
}

let session: RecordingSession | undefined
let destroyed = false

const stopMetering = (target: RecordingSession) => {
  target.metering = false
  if (target.animationFrame !== undefined) {
    cancelAnimationFrame(target.animationFrame)
    target.animationFrame = undefined
  }
  clearInterval(target.timerInterval)
  target.timerInterval = undefined
  void target.audioContext?.close().catch(() => {})
  target.audioContext = undefined
}

const releaseSession = (target: RecordingSession) => {
  stopMetering(target)
  for (const track of target.stream.getTracks()) {
    track.stop()
  }
  if (session === target) {
    session = undefined
  }
}

const startMetering = (target: RecordingSession) => {
  const audioContext = new AudioContext()
  target.audioContext = audioContext
  const analyser = audioContext.createAnalyser()
  analyser.fftSize = 256
  analyser.smoothingTimeConstant = 0.3
  audioContext.createMediaStreamSource(target.stream).connect(analyser)
  target.metering = true

  let lastWaveformTime = 0
  const updateWaveform = (timestamp: number) => {
    if (!target.metering) {
      return
    }
    if (timestamp - lastWaveformTime >= WAVEFORM_INTERVAL) {
      lastWaveformTime = timestamp
      const dataArray = new Uint8Array(analyser.frequencyBinCount)
      analyser.getByteFrequencyData(dataArray)
      let sum = 0
      for (let n = 0; n < dataArray.length; ++n) {
        sum += dataArray[n]
      }
      const amplitude = Math.min(1, (sum / (dataArray.length * 255)) * 3.5)
      const next = waveformBars.slice(-(BAR_COUNT - 1))
      next.push(amplitude)
      waveformBars = next
    }
    target.animationFrame = requestAnimationFrame(updateWaveform)
  }
  target.animationFrame = requestAnimationFrame(updateWaveform)
  target.timerInterval = setInterval(() => {
    ++recordingSeconds
  }, 1000)
}

const handleRecorderStop = (target: RecordingSession) => {
  const endedWhileRecording = session === target
  releaseSession(target)
  if (target.transcribe) {
    target.transcribe = false
    recordedAudio = new Blob(target.chunks, { type: target.recorder?.mimeType || 'audio/webm' })
    void transcribeAudio()
  } else if (endedWhileRecording && dictationState === 'recording') {
    dictationState = 'idle'
  }
}

const handleRecorderError = (target: RecordingSession, e: Event) => {
  console.error('MediaRecorder error:', e)
  const isActive = session === target || target.transcribe
  target.transcribe = false
  releaseSession(target)
  if (isActive) {
    dictationError = 'Recording failed unexpectedly'
    dictationState = 'error'
  }
}

const transcribeAudio = async () => {
  dictationState = 'transcribing'
  dictationError = ''

  // Single backstop covering the whole network round-trip. It scales with the
  // recording length but is always finite, and the callback itself flips to the
  // error state so the spinner can never run forever.
  const timeoutMs = Math.min(300_000, Math.max(90_000, recordingSeconds * 4000))
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
    dictationError = 'Transcription timed out'
    dictationState = 'error'
  }, timeoutMs)

  try {
    if (!recordedAudio || recordedAudio.size === 0) throw new Error('No audio was recorded')
    const form = new FormData()
    form.append('audio', recordedAudio, 'audio')

    const res = await fetch('/api/dictation', {
      method: 'POST',
      body: form,
      signal: controller.signal,
    })
    if (timedOut) return

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Dictation failed' }))
      console.error('Dictation error:', err.message ?? err)
      dictationError = err.message ?? 'Dictation failed'
      dictationState = 'error'
      return
    }
    const { text } = await res.json()
    if (timedOut) return
    if (text) {
      content += (content && !content.endsWith(' ') ? ' ' : '') + text
    }
    recordedAudio = undefined
    dictationState = 'idle'
  } catch (err) {
    if (timedOut) return
    console.error('Dictation error:', err)
    if (err instanceof DOMException && err.name === 'AbortError') {
      dictationError = 'Transcription timed out'
    } else {
      dictationError = err instanceof Error ? err.message : 'Dictation failed'
    }
    dictationState = 'error'
  } finally {
    clearTimeout(timeoutId)
  }
}

const retryDictation = () => {
  if (dictationState !== 'error') return
  dictationError = ''
  if (recordedAudio) {
    void transcribeAudio()
    return
  }
  dictationState = 'idle'
  void startRecording()
}

const discardRecording = () => {
  recordedAudio = undefined
  dictationError = ''
  dictationState = 'idle'
}

const startRecording = async () => {
  if (dictationState !== 'idle' || microphoneStarting) return
  microphoneStarting = true
  let target: RecordingSession | undefined
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    target = { stream, chunks: [], transcribe: false, metering: false }
    if (destroyed) {
      releaseSession(target)
      return
    }
    session = target
    const current = target
    recordedAudio = undefined
    recordingSeconds = 0
    waveformBars = Array(BAR_COUNT).fill(0)
    startMetering(current)

    const recorder = new MediaRecorder(stream)
    current.recorder = recorder
    recorder.ondataavailable = e => {
      if (e.data.size > 0) current.chunks.push(e.data)
    }
    recorder.onstop = () => handleRecorderStop(current)
    recorder.onerror = e => handleRecorderError(current, e)
    recorder.start()
    dictationState = 'recording'
  } catch (err) {
    console.error('Could not start dictation:', err)
    if (target) {
      releaseSession(target)
    }
    if (!destroyed) {
      dictationError = `Microphone unavailable: ${err instanceof Error ? err.message : String(err)}`
      dictationState = 'error'
    }
  } finally {
    microphoneStarting = false
  }
}

const stopRecording = (transcribe: boolean) => {
  const current = session
  if (dictationState !== 'recording' || !current) return
  session = undefined
  stopMetering(current)
  current.transcribe = transcribe
  dictationState = transcribe ? 'transcribing' : 'idle'
  if (current.recorder?.state === 'recording') {
    current.recorder.stop()
  } else {
    handleRecorderStop(current)
  }
}

const stopAndTranscribe = () => stopRecording(true)
const cancelRecording = () => stopRecording(false)

$effect(() => () => {
  destroyed = true
  const current = session
  if (!current) {
    return
  }
  current.transcribe = false
  if (current.recorder) {
    current.recorder.onstop = null
    if (current.recorder.state !== 'inactive') {
      current.recorder.stop()
    }
  }
  releaseSession(current)
})
</script>

<div class="px-4 pt-2 lg:px-8" style="padding-bottom: max(1rem, env(safe-area-inset-bottom))">
  {#if dictationState === 'recording'}
    <div class="liquid-glass mx-auto flex w-full max-w-3xl items-center gap-3 rounded-2xl px-4 py-3">
      <button
        onclick={cancelRecording}
        aria-label="Cancel recording"
        class="shrink-0 rounded-full bg-gray-200 p-2 text-gray-600 transition-colors hover:bg-gray-300 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600"
      >
        <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>

      <div class="flex min-w-0 flex-1 items-center gap-2">
        <div class="flex min-w-0 flex-1 items-center justify-center gap-[2px] overflow-hidden" style="height: 32px;">
          {#each waveformBars as bar}
            <div
              class="w-[3px] rounded-full bg-blue-500 transition-all duration-75 dark:bg-blue-400"
              style="height: {Math.max(3, bar * 28 + 3)}px"
            ></div>
          {/each}
        </div>
        <span class="shrink-0 text-xs font-medium tabular-nums text-gray-500 dark:text-neutral-400">
          {formattedTime()}
        </span>
      </div>

      <button
        onclick={stopAndTranscribe}
        aria-label="Finish recording"
        class="shrink-0 rounded-full bg-blue-600 p-2 text-white transition-colors hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600"
      >
        <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" />
        </svg>
      </button>
    </div>
  {:else if dictationState === 'transcribing'}
    <div class="liquid-glass mx-auto flex w-full max-w-3xl items-center justify-center gap-2 rounded-2xl px-4 py-3.5">
      <svg class="h-4 w-4 animate-spin text-blue-500" fill="none" viewBox="0 0 24 24">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
      </svg>
      <span class="text-sm text-gray-500 dark:text-neutral-400">Transcribing…</span>
    </div>
  {:else if dictationState === 'error'}
    <div class="liquid-glass mx-auto flex w-full max-w-3xl items-center gap-3 rounded-2xl px-4 py-3 ring-1 ring-red-400/40 dark:ring-red-500/30">
      <button
        onclick={discardRecording}
        aria-label="Discard recording"
        class="shrink-0 rounded-full bg-gray-200 p-2 text-gray-600 transition-colors hover:bg-gray-300 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600"
      >
        <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>

      <div class="flex min-w-0 flex-1 items-center gap-2">
        <svg class="h-4 w-4 shrink-0 text-red-500 dark:text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01M4.93 19h14.14a2 2 0 001.74-3l-7.07-12.25a2 2 0 00-3.48 0L3.19 16a2 2 0 001.74 3z" />
        </svg>
        <span class="min-w-0 flex-1 truncate text-sm text-red-700 dark:text-red-300" title={dictationError}>
          {dictationError || 'Transcription failed'}
        </span>
      </div>

      <button
        onclick={retryDictation}
        aria-label="Retry transcription"
        class="shrink-0 rounded-full bg-blue-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600"
      >
        Retry
      </button>
    </div>
  {:else}
    <div
      class="liquid-glass mx-auto max-w-3xl rounded-2xl transition-colors {isDragging ? 'ring-2 ring-blue-400 dark:ring-blue-500' : ''}"
    >
      {#if pendingImages.length > 0 || pendingFiles.length > 0 || uploadingCount > 0}
        <div class="flex flex-wrap gap-2 px-4 pt-3">
          {#each pendingImages as img, idx (img.attachment.id)}
            <div class="group relative">
              <img src={img.previewUrl} alt="Attached" class="h-16 w-16 rounded-lg border border-gray-200 object-cover dark:border-neutral-600" />
              <button
                onclick={() => removeImage(idx)}
                aria-label="Remove image"
                class="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-gray-800 text-white opacity-0 transition-opacity group-hover:opacity-100 dark:bg-neutral-200 dark:text-neutral-900"
              >
                <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          {/each}
          {#each pendingFiles as file, idx (file.id)}
            <div class="group relative flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-neutral-600 dark:bg-neutral-800">
              <svg class="h-4 w-4 shrink-0 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              <span class="max-w-[120px] truncate text-xs text-gray-700 dark:text-neutral-300">{file.filename}</span>
              <button
                onclick={() => removeFile(idx)}
                aria-label="Remove file"
                class="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-gray-800 text-white opacity-0 transition-opacity group-hover:opacity-100 dark:bg-neutral-200 dark:text-neutral-900"
              >
                <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          {/each}
          {#if uploadingCount > 0}
            <div class="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-gray-300 dark:border-neutral-500">
              <svg class="h-5 w-5 animate-spin text-gray-400" fill="none" viewBox="0 0 24 24">
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            </div>
          {/if}
        </div>
      {/if}

      <div class="flex items-end gap-1.5 px-4 py-2.5">
        <input
          bind:this={fileInput}
          type="file"
          accept="image/*,.csv,text/csv"
          multiple
          onchange={handleFileSelect}
          class="hidden"
        />
        <textarea
          bind:this={textarea}
          bind:value={content}
          onkeydown={handleKeydown}
          onpaste={handlePaste}
          placeholder="Send a Message"
          rows="1"
          autocapitalize="off"
          spellcheck="true"
          {...{ autocorrect: 'off' }}
          disabled={disabled}
          class="max-h-[200px] min-w-0 flex-1 field-sizing-content resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-gray-400 disabled:opacity-50 dark:text-white dark:placeholder:text-neutral-400"
        ></textarea>

        <div class="flex shrink-0 items-center gap-1">
          <button
            onclick={handleAttachClick}
            aria-label="Attach file"
            disabled={disabled}
            class="rounded-full p-2 text-gray-400 transition-colors hover:bg-gray-200 hover:text-gray-600 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-neutral-600 dark:hover:text-white"
          >
            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
            </svg>
          </button>

          <button
            onclick={startRecording}
            aria-label="Dictation"
            disabled={disabled || microphoneStarting}
            class="rounded-full p-2 text-gray-400 transition-colors hover:bg-gray-200 hover:text-gray-600 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-neutral-600 dark:hover:text-white"
          >
            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 -0.5 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-14 0m7 7v4m-4 0h8M12 1a3 3 0 00-3 3v7a3 3 0 006 0V4a3 3 0 00-3-3z" />
            </svg>
          </button>

          {#if isStreaming}
            <button
              onclick={onstop}
              aria-label="Stop generating"
              class="rounded-full bg-gray-900 p-2 text-white transition-colors hover:bg-gray-700 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
            >
              <svg class="h-4 w-4" fill="currentColor" viewBox="0 0 24 24">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </button>
          {/if}
          {#if !isStreaming || content.trim() || pendingImages.length || pendingFiles.length}
            <button
              onclick={submit}
              disabled={(!content.trim() && !pendingImages.length && !pendingFiles.length) || disabled}
              aria-label="Send message"
              class="rounded-full bg-gray-900 p-2 text-white transition-colors hover:bg-gray-700 disabled:opacity-30 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
            >
              <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 10l7-7m0 0l7 7m-7-7v18" />
              </svg>
            </button>
          {/if}
        </div>
      </div>
    </div>
  {/if}
</div>

{#if isDragging}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-blue-500/10 backdrop-blur-[2px]">
    <div class="liquid-glass pointer-events-none flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed !border-blue-400 px-16 py-10 dark:!border-blue-500">
      <svg class="h-10 w-10 text-blue-500 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
      </svg>
      <p class="text-lg font-medium text-gray-800 dark:text-neutral-100">Drop files here</p>
      <p class="text-sm text-gray-500 dark:text-neutral-400">Images and CSV files</p>
    </div>
  </div>
{/if}
