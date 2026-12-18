import ChatInput from './ChatInput.svelte'
import { mount, tick, unmount } from 'svelte'
import { expect, test, vi } from 'vitest'

vi.mock('$app/navigation', () => ({ afterNavigate: vi.fn() }))

test('typing during generation needs no layout reads with native textarea sizing', async () => {
  const onsubmit = vi.fn()
  const input = mount(ChatInput, { target: document.body, props: { isStreaming: true, onsubmit } })
  try {
    await tick()
    const textarea = document.querySelector('textarea')
    if (!textarea) {
      throw new Error('Missing composer')
    }
    const measure = vi.fn(() => 32)
    Object.defineProperty(textarea, 'scrollHeight', { get: measure })
    textarea.value = 'next'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    document.querySelector<HTMLButtonElement>('[aria-label="Send message"]')?.click()
    await tick()
    expect(onsubmit).toHaveBeenCalledWith('next', undefined, undefined)
    expect(textarea.value).toBe('')
    expect(measure).not.toHaveBeenCalled()
  } finally {
    await unmount(input)
  }
})

class FakeTrack {
  stopped = false
  stop = () => {
    this.stopped = true
  }
}

const createFakeStream = () => {
  const track = new FakeTrack()
  return { track, stream: { getTracks: () => [track] } }
}

const recorders: FakeRecorder[] = []
const audioContexts: FakeAudioContext[] = []

class FakeRecorder {
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((event: Event) => void) | null = null
  constructor() {
    recorders.push(this)
  }
  start = () => {
    this.state = 'recording'
  }
  stop = () => {
    this.state = 'inactive'
  }
  emitStop = () => {
    this.state = 'inactive'
    this.onstop?.()
  }
}

class FakeAudioContext {
  closed = false
  constructor() {
    audioContexts.push(this)
  }
  createMediaStreamSource = () => ({ connect: () => {} })
  createAnalyser = () => ({ fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 4, getByteFrequencyData: () => {} })
  close = () => {
    this.closed = true
    return Promise.resolve()
  }
}

const setupMicrophone = (getUserMedia: () => Promise<unknown>) => {
  recorders.length = 0
  audioContexts.length = 0
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn(getUserMedia) }, configurable: true })
}

const button = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)

const clickButton = (label: string) => {
  const target = button(label)
  if (!target) {
    throw new Error(`Missing button ${label}`)
  }
  target.click()
}

const withComposer = async (run: () => Promise<void>) => {
  const input = mount(ChatInput, { target: document.body, props: { onsubmit: vi.fn() } })
  try {
    await tick()
    await run()
  } finally {
    await unmount(input)
    vi.unstubAllGlobals()
  }
}

test('a cancelled recording stopping late does not end the next recording', async () => {
  const streams = [createFakeStream(), createFakeStream()]
  let n = 0
  setupMicrophone(() => Promise.resolve(streams[n++].stream))
  await withComposer(async () => {
    clickButton('Dictation')
    await vi.waitFor(() => expect(button('Cancel recording')).not.toBeNull())
    clickButton('Cancel recording')
    await tick()
    clickButton('Dictation')
    await vi.waitFor(() => expect(button('Cancel recording')).not.toBeNull())
    recorders[0].emitStop()
    await tick()
    expect(button('Cancel recording')).not.toBeNull()
    expect(streams[0].track.stopped).toBe(true)
    expect(streams[1].track.stopped).toBe(false)
    expect(audioContexts[0].closed).toBe(true)
  })
})

test('a microphone failure is shown instead of silently doing nothing', async () => {
  setupMicrophone(() => Promise.reject(new DOMException('Device in use', 'NotReadableError')))
  await withComposer(async () => {
    clickButton('Dictation')
    await vi.waitFor(() => expect(document.body.textContent).toContain('Device in use'))
  })
})

test('a recorder that fails to start releases the microphone', async () => {
  const { track, stream } = createFakeStream()
  setupMicrophone(() => Promise.resolve(stream))
  vi.stubGlobal(
    'MediaRecorder',
    class {
      constructor() {
        throw new Error('Unsupported')
      }
    },
  )
  await withComposer(async () => {
    clickButton('Dictation')
    await vi.waitFor(() => expect(document.body.textContent).toContain('Unsupported'))
    expect(track.stopped).toBe(true)
    expect(audioContexts.every(context => context.closed)).toBe(true)
  })
})

test('clicking the mic twice while permission is pending opens one stream', async () => {
  const { stream } = createFakeStream()
  let grant: (value: unknown) => void = () => {}
  setupMicrophone(() => new Promise(resolve => (grant = resolve)))
  await withComposer(async () => {
    clickButton('Dictation')
    clickButton('Dictation')
    grant(stream)
    await vi.waitFor(() => expect(button('Cancel recording')).not.toBeNull())
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1)
  })
})

test('a recording that ends on its own releases the audio graph', async () => {
  const { track, stream } = createFakeStream()
  setupMicrophone(() => Promise.resolve(stream))
  await withComposer(async () => {
    clickButton('Dictation')
    await vi.waitFor(() => expect(button('Cancel recording')).not.toBeNull())
    recorders[0].emitStop()
    await vi.waitFor(() => expect(button('Dictation')).not.toBeNull())
    expect(track.stopped).toBe(true)
    expect(audioContexts[0].closed).toBe(true)
  })
})

test('unmounting while recording releases the microphone', async () => {
  const { track, stream } = createFakeStream()
  setupMicrophone(() => Promise.resolve(stream))
  const input = mount(ChatInput, { target: document.body, props: { onsubmit: vi.fn() } })
  try {
    await tick()
    clickButton('Dictation')
    await vi.waitFor(() => expect(button('Cancel recording')).not.toBeNull())
  } finally {
    await unmount(input)
    vi.unstubAllGlobals()
  }
  expect(track.stopped).toBe(true)
  expect(audioContexts[0].closed).toBe(true)
})
