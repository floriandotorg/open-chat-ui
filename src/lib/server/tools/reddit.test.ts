import { redditQuery } from './reddit'
import type { ToolContext } from './types'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fetchLayerCtx: ToolContext = { userId: 'u1', getApiKey: async provider => (provider === 'fetchlayer' ? 'ss-test-key' : null), getApiKeys: async () => [] }

const SEARCH_RESPONSE = {
  listingType: 'search',
  items: [
    {
      id: '1xfd8ak',
      subreddit: 'ClaudeAI',
      title: 'What are you the current setups for browser automation?',
      author: 'Drachenx',
      score: 3241,
      commentCount: 418,
      permalink: 'https://www.reddit.com/r/ClaudeAI/comments/1xfd8ak/what_are_you/',
      url: 'https://www.reddit.com/r/ClaudeAI/comments/1xfd8ak/what_are_you/',
      createdAt: '2026-10-25T20:41:28.000Z',
      previewText: "Hi guys, I've been using Kimi web bridge & friends.",
    },
  ],
}

const POST_RESPONSE = {
  id: '1xfd8ak',
  subreddit: 'ClaudeAI',
  title: 'What are you the current setups for browser automation?',
  score: 1500,
  commentCount: 87,
  bodyText: 'What do you use?',
  bodyMarkdown: 'What do you use?',
  permalink: 'https://www.reddit.com/r/ClaudeAI/comments/1xfd8ak/what_are_you/',
  createdAt: '2026-10-25T20:41:28.000Z',
  comments: [
    {
      id: 'c1',
      bodyText: 'Try Firecrawl MCP',
      bodyMarkdown: 'Try [Firecrawl MCP](https://docs.firecrawl.dev/mcp-server)',
      score: 42,
      depth: 0,
      createdAt: '2026-10-25T20:45:31.000Z',
      permalink: 'https://www.reddit.com/r/ClaudeAI/comments/1xfd8ak/what_are_you/c1/',
      children: [
        { id: 'c2', bodyText: '[removed]', removed: true, depth: 1, children: [] },
        { id: 'c3', bodyText: 'Nested reply', depth: 1, score: 3, children: [] },
      ],
    },
  ],
  moreComments: [],
}

interface CapturedRequest {
  url: string
  authorization: string | null
  body: Record<string, unknown>
}

const mockFetchLayer = (respond: (endpoint: string) => { status: number; body: unknown }) => {
  const requests: CapturedRequest[] = []
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const body: unknown = JSON.parse(String(init?.body))
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('expected a JSON object body')
    }
    requests.push({ url, authorization: new Headers(init?.headers).get('authorization'), body: Object.fromEntries(Object.entries(body)) })
    const { status, body: responseBody } = respond(url.split('/').pop() ?? '')
    return new Response(JSON.stringify(responseBody), { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return requests
}

const ok = (body: unknown) => ({ status: 200, body })

const runWithTimers = async (args: Record<string, unknown>) => {
  vi.useFakeTimers()
  const pending = redditQuery.execute(args, fetchLayerCtx)
  await vi.runAllTimersAsync()
  return pending
}

describe('reddit_query via FetchLayer', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('posts searches to the FetchLayer search endpoint with the bearer key', async () => {
    const requests = mockFetchLayer(() => ok(SEARCH_RESPONSE))
    await redditQuery.execute({ command: 'search', query: 'browser automation', subreddit: 'ClaudeAI', sort: 'top', time: 'week', limit: 5 }, fetchLayerCtx)
    expect(requests[0].url).toBe('https://api.fetchlayer.dev/reddit/search')
    expect(requests[0].authorization).toBe('Bearer ss-test-key')
    expect(requests[0].body).toMatchObject({ query: 'browser automation', subreddit: 'ClaudeAI', sort: 'top', time: 'week', limit: 5 })
  })

  it('formats search results with score and comment count', async () => {
    mockFetchLayer(() => ok(SEARCH_RESPONSE))
    const out = await redditQuery.execute({ command: 'search', query: 'browser automation' }, fetchLayerCtx)
    expect(out).toContain('**What are you the current setups for browser automation?** — r/ClaudeAI')
    expect(out).toContain('created_at: 2026-10-25T20:41:28.000Z')
    expect(out).toContain('score: 3241')
    expect(out).toContain('comments: 418')
    expect(out).toContain('url: https://www.reddit.com/r/ClaudeAI/comments/1xfd8ak/what_are_you/')
    expect(out).toContain("Hi guys, I've been using Kimi web bridge & friends.")
  })

  it('lists subreddit posts through community-posts', async () => {
    const requests = mockFetchLayer(() => ok(SEARCH_RESPONSE))
    const out = await redditQuery.execute({ command: 'posts', subreddit: 'ClaudeAI', sort: 'top', time: 'month', limit: 3 }, fetchLayerCtx)
    expect(requests[0].url).toBe('https://api.fetchlayer.dev/reddit/community-posts')
    expect(requests[0].body).toMatchObject({ subreddit: 'ClaudeAI', sort: 'top', time: 'month', limit: 3 })
    expect(out).toContain('## Posts (r/ClaudeAI, top)')
  })

  it('fetches a thread by id and flattens the comment tree without removed comments', async () => {
    const requests = mockFetchLayer(() => ok(POST_RESPONSE))
    const out = await redditQuery.execute({ command: 'thread', post_id: '1xfd8ak' }, fetchLayerCtx)
    expect(requests[0].url).toBe('https://api.fetchlayer.dev/reddit/post')
    expect(requests[0].body).toMatchObject({ url: 'https://www.reddit.com/comments/1xfd8ak/' })
    expect(out).toContain('**What are you the current setups for browser automation?** — r/ClaudeAI')
    expect(out).toContain('What do you use?')
    expect(out).toContain('## Comments')
    expect(out).toContain('Try [Firecrawl MCP](https://docs.firecrawl.dev/mcp-server)')
    expect(out).toContain('comment (depth 1)')
    expect(out).toContain('Nested reply')
    expect(out).not.toContain('[removed]')
  })

  it('passes a full post URL through unchanged', async () => {
    const requests = mockFetchLayer(() => ok(POST_RESPONSE))
    await redditQuery.execute({ command: 'thread', post_id: 'https://www.reddit.com/r/ClaudeAI/comments/1xfd8ak/what_are_you/' }, fetchLayerCtx)
    expect(requests[0].body).toMatchObject({ url: 'https://www.reddit.com/r/ClaudeAI/comments/1xfd8ak/what_are_you/' })
  })

  it('reports an invalid key without retrying', async () => {
    const requests = mockFetchLayer(() => ({ status: 401, body: { error: 'Invalid API key', code: 'unauthorized', retryable: false, requestId: 'r1' } }))
    const out = await runWithTimers({ command: 'search', query: 'x' })
    expect(out).toContain('FetchLayer rejected the API key')
    expect(requests).toHaveLength(1)
  })

  it('retries retryable errors and recovers', async () => {
    let calls = 0
    mockFetchLayer(() => (++calls === 1 ? { status: 503, body: { error: 'Try again', code: 'temporarily_unavailable', retryable: true, requestId: 'r1' } } : ok(SEARCH_RESPONSE)))
    const out = await runWithTimers({ command: 'search', query: 'browser automation' })
    expect(out).toContain('What are you the current setups for browser automation?')
  })

  it('surfaces non-retryable errors after one attempt', async () => {
    const requests = mockFetchLayer(() => ({ status: 404, body: { error: 'Post not found', code: 'not_found', retryable: false, requestId: 'r1' } }))
    const out = await runWithTimers({ command: 'thread', post_id: '1xfd8ak' })
    expect(out).toContain('Post not found')
    expect(requests).toHaveLength(1)
  })
})
