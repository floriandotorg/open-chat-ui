import { conversations } from '#lib/sync/conversations.svelte.ts'
import ConversationList from './ConversationList.svelte'
import { mount, tick, unmount } from 'svelte'
import { expect, test, vi } from 'vitest'

vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/paths', () => ({ resolve: (_route: string, params: { conversationId: string }) => `/chat/${params.conversationId}` }))

test('limits initial sidebar work and stars a conversation before the request returns', async () => {
  const summaries = Array.from({ length: 1000 }, (_, n) => ({ id: String(n), title: `Chat ${n}`, updatedAt: new Date(1000 - n), favorite: false, generating: false, defaultModel: null, systemPromptId: null }))
  conversations.reset(summaries)
  const response = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', () => response.promise)
  const list = mount(ConversationList, {
    target: document.body,
    props: {
      get conversations() {
        return conversations.sorted
      },
    },
  })
  try {
    await tick()
    const row = document.querySelector('nav a')
    row?.querySelector<HTMLButtonElement>('[aria-label="Favorite"]')?.click()
    await tick()
    expect(row?.querySelector('[aria-label="Unfavorite"]')).toBeTruthy()
    const initialCount = document.querySelectorAll('nav a').length
    expect(initialCount).toBeLessThan(1000)
    document.querySelector<HTMLButtonElement>('nav > button')?.click()
    await tick()
    expect(document.querySelectorAll('nav a').length).toBeGreaterThan(initialCount)
  } finally {
    response.resolve(new Response('{}'))
    vi.unstubAllGlobals()
    await unmount(list)
  }
})
