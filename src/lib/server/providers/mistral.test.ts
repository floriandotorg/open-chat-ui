import { createMistralProvider } from './mistral'
import type { ChatRequest, ChatStreamEvent } from './types'
import { afterEach, describe, expect, it, vi } from 'vitest'

const sseResponse = (chunks: unknown[]) => {
  const body = `${chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: 'cmpl-1',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'mistral-large-latest',
  choices: [{ index: 0, delta, finish_reason: null }],
  ...extra,
})

const stubStream = (chunks: unknown[]) => {
  const requests: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
    const body = input instanceof Request ? await input.text() : String(init?.body ?? '')
    requests.push(JSON.parse(body))
    return sseResponse(chunks)
  })
  return requests
}

const collect = async (request: ChatRequest) => {
  const events: ChatStreamEvent[] = []
  for await (const event of createMistralProvider('key').chat(request)) {
    events.push(event)
  }
  return events
}

const request: ChatRequest = { model: 'mistral-large-latest', messages: [{ role: 'user', content: 'Hi' }] }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('mistral provider chat', () => {
  it('reports cached prompt tokens separately from uncached input tokens', async () => {
    stubStream([chunk({ content: 'Hello' }), chunk({}, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, prompt_tokens_details: { cached_tokens: 6 } } })])

    const events = await collect(request)

    expect(events).toContainEqual({ type: 'text_delta', text: 'Hello' })
    expect(events).toContainEqual({ type: 'usage', inputTokens: 4, outputTokens: 4, cacheReadInputTokens: 6 })
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end' })
  })

  it('keeps parallel tool calls apart when they stream in separate chunks', async () => {
    stubStream([
      chunk({ tool_calls: [{ id: 'call_a', index: 0, function: { name: 'search', arguments: '{"q":' } }] }),
      chunk({ tool_calls: [{ id: 'call_b', index: 1, function: { name: 'fetch', arguments: '{"url":"x"}' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { name: '', arguments: '"a"}' } }] }),
      chunk({}, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
    ])

    const events = await collect(request)

    expect(events.filter(event => event.type === 'tool_call')).toEqual([
      { type: 'tool_call', toolCall: { id: 'call_a', name: 'search', arguments: { q: 'a' } } },
      { type: 'tool_call', toolCall: { id: 'call_b', name: 'fetch', arguments: { url: 'x' } } },
    ])
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' })
  })
})
