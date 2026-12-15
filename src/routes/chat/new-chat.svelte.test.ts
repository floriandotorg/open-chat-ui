import { ChatStore } from '#lib/stores/chat.svelte.ts'
import { chatContext } from '#lib/stores/chat-context.svelte.ts'
import { ChatStores } from '#lib/stores/chat-stores.svelte.ts'
import { getChatStores } from '#lib/stores/chat-sync.svelte.ts'
import Page from './+page.svelte'
import ChatThread from './ChatThread.svelte'
import { mount, tick, unmount } from 'svelte'
import { expect, test, vi } from 'vitest'

vi.mock('#lib/pb-client.ts', () => ({ pbClient: {} }))
vi.mock('$app/navigation', () => ({ afterNavigate: vi.fn(), goto: () => new Promise(() => {}) }))
vi.mock('$app/paths', () => ({ resolve: () => '/chat/new' }))
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/chat') } }))
vi.mock('#lib/stores/chat-sync.svelte.ts', () => ({ getChatStores: vi.fn() }))

test('shows the first message while navigation and the POST are both pending', async () => {
  const store = new ChatStore('new', { request: () => new Promise(() => {}) })
  vi.mocked(getChatStores).mockReturnValue(new ChatStores({ createStore: () => store, currentId: () => undefined, fetchDetail: vi.fn() }))
  chatContext.selectedModel = 'test'
  let page = mount(Page, { target: document.body })
  try {
    await tick()
    const textarea = document.querySelector('textarea')
    if (!textarea) {
      throw new Error('Missing composer')
    }
    textarea.value = 'Instant first message'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    document.querySelector<HTMLButtonElement>('[aria-label="Send message"]')?.click()
    await tick()
    expect(document.body.textContent).toContain('Instant first message')
    const next = document.querySelector('textarea')
    const assistant = store.streamingMessage
    if (!next || !assistant) {
      throw new Error('Missing thread')
    }
    next.value = 'Draft follow-up'
    next.dispatchEvent(new Event('input', { bubbles: true }))
    store.ingestEvent({ messageId: assistant.id, seq: 1, ops: [{ t: 'text', v: 'First chunk' }] })
    await tick()
    expect(document.body.textContent).toContain('First chunk')
    expect(next.value).toBe('Draft follow-up')
    await unmount(page)
    page = mount(ChatThread, { target: document.body, props: { chat: store } })
    await tick()
    expect(document.querySelector('textarea')?.value).toBe('Draft follow-up')
  } finally {
    await unmount(page)
    store.dispose()
    chatContext.selectedModel = ''
  }
})
