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
