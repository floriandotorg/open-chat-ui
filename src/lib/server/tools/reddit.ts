import type { ToolContext, ToolDefinition } from './types'

const BASE_URL = 'https://www.reddit.com'
const FETCHLAYER_URL = 'https://api.fetchlayer.dev/reddit'
const USER_AGENT = 'script:open-chat-ui-reddit:v1.0.0'
const TIMEOUT_MS = 30_000
const FETCHLAYER_TIMEOUT_MS = 45_000
const FETCHLAYER_PAGE_SIZE = 25
const MIN_DELAY_MS = 300
const MAX_DELAY_MS = 800
const DEFAULT_MAX_CHARS = 1000
const SNIPPET_CHARS = 800
const REMOVED_BODIES = new Set(['[deleted]', '[removed]'])

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const randInt = (min: number, max: number) => Math.min(min, max) + Math.floor(Math.random() * (Math.abs(max - min) + 1))
const toIso = (sec: number) => new Date(sec * 1000).toISOString()
const hoursAgo = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 3_600_000 : Number.POSITIVE_INFINITY)

const clamp = (n: unknown, lo: number, hi: number, fallback: number) => {
  const x = typeof n === 'number' && Number.isFinite(n) ? n : fallback
  return Math.max(lo, Math.min(hi, x))
}

const parseCommaList = (s: unknown): string[] => {
  if (!s || typeof s !== 'string') return []
  return s
    .split(',')
    .map(x => x.trim())
    .filter(Boolean)
}

const permalink = (p: string | undefined | null) => {
  if (!p) return null
  if (p.startsWith('http')) return p
  return `${BASE_URL}${p.startsWith('/') ? '' : '/'}${p}`
}

const extractPostId = (input: unknown): string | null => {
  const s = String(input ?? '').trim()
  if (!s) return null
  if (/^[a-z0-9]{5,10}$/i.test(s)) return s
  const m = s.match(/comments\/([a-z0-9]{5,10})/i)
  return m ? m[1] : null
}

const postUrlFor = (input: unknown, postId: string) => {
  const s = String(input ?? '').trim()
  return /^https?:\/\//i.test(s) ? s : `${BASE_URL}/comments/${postId}/`
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const optString = (v: unknown) => (typeof v === 'string' ? v : undefined)
const optNumber = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const records = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : [])

class FetchLayerError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
  }
}

const isRetryable = (error: Error) => {
  if (error instanceof FetchLayerError) {
    return error.retryable
  }
  const message = error.message.toLowerCase()
  return message.includes('http 429') || message.includes('http 5') || message.includes('aborted') || message.includes('html instead of') || message.includes('rate limit') || message.includes('timeout')
}

const withRetry = async <T>(request: () => Promise<T>, retries = 3): Promise<T> => {
  let lastErr: Error | null = null
  for (let attempt = 0; attempt <= retries; ++attempt) {
    try {
      return await request()
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
      if (!isRetryable(lastErr) || attempt === retries) break
      await sleep(600 * 2 ** attempt + randInt(0, 400))
    }
  }
  throw lastErr ?? new Error('Request failed')
}

interface RedditItem {
  subreddit?: string
  title?: string
  created_at: string | null
  url: string | null
  snippet: string | null
  score?: number
  num_comments?: number
}

interface PostsQuery {
  subreddit: string
  sort: string
  time: string
  limit: number
}

interface SearchQuery {
  query: string
  subreddit: string | null
  sort: string
  time: string
  limit: number
  withBody: boolean
}

interface ThreadQuery {
  postId: string
  postUrl: string
  limit: number
  maxDepth: number
  maxChars: number
}

interface RedditSource {
  posts: (q: PostsQuery) => Promise<RedditItem[]>
  search: (q: SearchQuery) => Promise<RedditItem[]>
  thread: (q: ThreadQuery) => Promise<{ post: RedditItem | null; comments: RedditItem[] }>
}

const fetchRedditJsonDirect = async (url: string): Promise<unknown> => {
  await sleep(randInt(MIN_DELAY_MS, MAX_DELAY_MS))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
    if (text.trim().startsWith('<')) throw new Error('Reddit returned HTML instead of JSON')
    return JSON.parse(text)
  } finally {
    clearTimeout(timer)
  }
}

const buildUrl = (path: string) => {
  const [p, qs] = path.split('?')
  const jsonPath = p.endsWith('.json') ? p : `${p}.json`
  return qs ? `${BASE_URL}${jsonPath}?${qs}` : `${BASE_URL}${jsonPath}`
}

interface RedditThing {
  kind?: string
  data?: Record<string, unknown>
}
interface Listing {
  data?: { children?: RedditThing[]; after?: string; before?: string }
}

const normalisePost = (node: RedditThing): RedditItem => {
  const d = node.data ?? (node as Record<string, unknown>)
  const utc = (d.created_utc as number) ?? 0
  const selftext = d.selftext as string | undefined
  return {
    subreddit: d.subreddit as string | undefined,
    title: d.title as string | undefined,
    created_at: utc ? toIso(utc) : null,
    url: permalink(d.permalink as string | undefined),
    snippet: selftext ? selftext.slice(0, SNIPPET_CHARS) : null,
    score: d.score as number | undefined,
    num_comments: d.num_comments as number | undefined,
  }
}

interface CommentOpts {
  depth: number
  maxChars: number
  subreddit: string | undefined
}
const normaliseComment = (node: RedditThing, { depth, maxChars, subreddit }: CommentOpts): RedditItem => {
  const d = node.data ?? (node as Record<string, unknown>)
  const utc = (d.created_utc as number) ?? 0
  const body = (d.body as string) ?? ''
  return {
    subreddit,
    title: `comment (depth ${depth})`,
    created_at: utc ? toIso(utc) : null,
    url: permalink(d.permalink as string | undefined),
    snippet: body ? body.slice(0, maxChars) : null,
    score: d.score as number | undefined,
  }
}

interface TreeOpts {
  depth?: number
  maxDepth: number
  maxChars: number
  subreddit?: string
}
const parseCommentsTree = (children: RedditThing[], opts: TreeOpts): RedditItem[] => {
  const { depth = 0, maxDepth, maxChars, subreddit } = opts
  const out: RedditItem[] = []
  for (const node of children) {
    if (node?.kind !== 't1') continue
    const author = node.data?.author as string | undefined
    const body = node.data?.body as string | undefined
    const deleted = author === '[deleted]' || body == null || REMOVED_BODIES.has(body)
    if (!deleted) {
      out.push(normaliseComment(node, { depth, maxChars, subreddit }))
    }
    const replyChildren = (node.data?.replies as Listing | undefined)?.data?.children
    if (depth < maxDepth && Array.isArray(replyChildren)) {
      out.push(...parseCommentsTree(replyChildren, { depth: depth + 1, maxDepth, maxChars, subreddit }))
    }
  }
  return out
}

const listingPosts = (listing: Listing) => (listing?.data?.children ?? []).filter(x => x.kind === 't3').map(normalisePost)

const directSource: RedditSource = {
  posts: async ({ subreddit, sort, time, limit }) => {
    const qs = new URLSearchParams({ limit: String(limit) })
    if (sort === 'top' || sort === 'controversial') qs.set('t', time)
    return listingPosts((await withRetry(() => fetchRedditJsonDirect(buildUrl(`/r/${subreddit}/${sort}?${qs}`)))) as Listing)
  },
  search: async ({ query, subreddit, sort, time, limit }) => {
    const qs = new URLSearchParams({ q: query, sort, t: time, limit: String(limit), type: 'link' })
    if (subreddit) qs.set('restrict_sr', 'on')
    const path = subreddit ? `/r/${subreddit}/search?${qs}` : `/search?${qs}`
    return listingPosts((await withRetry(() => fetchRedditJsonDirect(buildUrl(path)))) as Listing)
  },
  thread: async ({ postId, limit, maxDepth, maxChars }) => {
    const data = (await withRetry(() => fetchRedditJsonDirect(buildUrl(`/comments/${postId}?limit=${limit}`)))) as [Listing, Listing]
    const postChild = data[0]?.data?.children?.find(x => x.kind === 't3')
    const post = postChild ? normalisePost(postChild) : null
    const comments = parseCommentsTree(data[1]?.data?.children ?? [], { maxDepth, maxChars, subreddit: post?.subreddit })
    return { post, comments }
  },
}

const callFetchLayer = async (endpoint: string, body: Record<string, unknown>, apiKey: string) => {
  const res = await fetch(`${FETCHLAYER_URL}/${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, timeoutMs: FETCHLAYER_TIMEOUT_MS }),
    signal: AbortSignal.timeout(FETCHLAYER_TIMEOUT_MS + 5_000),
  })
  const payload: unknown = await res.json().catch(() => null)
  if (res.ok && isRecord(payload)) {
    return payload
  }
  if (res.status === 401) {
    throw new FetchLayerError('FetchLayer rejected the API key. Check your FetchLayer API key in Settings > Tools.', false)
  }
  const message = isRecord(payload) ? (optString(payload.error) ?? `HTTP ${res.status}`) : `HTTP ${res.status}`
  const retryable = isRecord(payload) && typeof payload.retryable === 'boolean' ? payload.retryable : res.status >= 500
  throw new FetchLayerError(`FetchLayer ${res.status}: ${message}`, retryable)
}

const fetchLayerPost = (item: Record<string, unknown>): RedditItem => {
  const body = optString(item.bodyMarkdown) ?? optString(item.bodyText) ?? optString(item.previewText)
  return {
    subreddit: optString(item.subreddit),
    title: optString(item.title),
    created_at: optString(item.createdAt) ?? null,
    url: optString(item.permalink) ?? optString(item.url) ?? null,
    snippet: body ? body.slice(0, SNIPPET_CHARS) : null,
    score: optNumber(item.score),
    num_comments: optNumber(item.commentCount),
  }
}

const flattenFetchLayerComments = (nodes: Record<string, unknown>[], opts: Omit<TreeOpts, 'depth'>): RedditItem[] =>
  nodes.flatMap(node => {
    const depth = optNumber(node.depth) ?? 0
    if (depth > opts.maxDepth) {
      return []
    }
    const body = optString(node.bodyMarkdown) ?? optString(node.bodyText) ?? ''
    const visible = node.removed !== true && body !== '' && !REMOVED_BODIES.has(body)
    const own: RedditItem[] = visible
      ? [
          {
            subreddit: opts.subreddit,
            title: `comment (depth ${depth})`,
            created_at: optString(node.createdAt) ?? null,
            url: optString(node.permalink) ?? null,
            snippet: body.slice(0, opts.maxChars),
            score: optNumber(node.score),
          },
        ]
      : []
    return [...own, ...flattenFetchLayerComments(records(node.children), opts)]
  })

const fetchLayerSource = (apiKey: string): RedditSource => ({
  posts: async ({ subreddit, sort, time, limit }) => {
    const timeFilter = sort === 'top' || sort === 'controversial' ? { time } : {}
    const response = await withRetry(() => callFetchLayer('community-posts', { subreddit, sort, limit, ...timeFilter }, apiKey))
    return records(response.items).map(fetchLayerPost)
  },
  search: async ({ query, subreddit, sort, time, limit, withBody }) => {
    const request = {
      query,
      sort,
      time,
      limit,
      pages: Math.ceil(limit / FETCHLAYER_PAGE_SIZE),
      ...(subreddit ? { subreddit } : {}),
      ...(withBody ? { include: ['body'] } : {}),
    }
    const response = await withRetry(() => callFetchLayer('search', request, apiKey))
    return records(response.items).map(fetchLayerPost)
  },
  thread: async ({ postUrl, limit, maxDepth, maxChars }) => {
    const response = await withRetry(() => callFetchLayer('post', { url: postUrl, depth: maxDepth, totalCommentLimit: limit, include: ['bodyMarkdown'] }, apiKey))
    const post = optString(response.title) ? fetchLayerPost(response) : null
    const comments = flattenFetchLayerComments(records(response.comments), { maxDepth, maxChars, subreddit: post?.subreddit })
    return { post, comments }
  },
})

const resolveSource = async (context: ToolContext) => {
  const apiKey = await context.getApiKey('fetchlayer')
  return apiKey ? fetchLayerSource(apiKey) : directSource
}

const keywordHits = (text: string, keywords: string[]) => {
  const t = text.toLowerCase()
  return keywords.filter(kw => kw && t.includes(kw.toLowerCase()))
}

const mdEscape = (s: string | null | undefined) => (s ?? '').replace(/[[\]]/g, '')
const formatItem = (p: RedditItem, n: number) => {
  const sub = p.subreddit ? `r/${p.subreddit}` : 'r/?'
  const title = mdEscape(p.title) || '(untitled)'
  const url = p.url ?? ''
  const score = typeof p.score === 'number' ? `\n   - score: ${p.score}` : ''
  const comments = typeof p.num_comments === 'number' ? `\n   - comments: ${p.num_comments}` : ''
  const snippet = p.snippet ? `\n   ${p.snippet.replace(/\n\n+/g, ' ').slice(0, SNIPPET_CHARS)}` : ''
  return `${n}. **${title}** — ${sub}\n   - created_at: ${p.created_at ?? 'unknown'}${score}${comments}\n   - url: ${url}${snippet}`
}

type Args = Record<string, unknown>

const cmdPosts = async (args: Args, context: ToolContext) => {
  const subreddit = String(args.subreddit ?? '')
  if (!subreddit) throw new Error('posts requires "subreddit"')
  const sort = String(args.sort ?? 'hot')
  const time = String(args.time ?? 'day')
  const limit = clamp(args.limit, 1, 100, 10)

  const posts = await (await resolveSource(context)).posts({ subreddit, sort, time, limit })
  if (posts.length === 0) return 'No posts found.'
  return `## Posts (r/${subreddit}, ${sort})\n\n${posts.map((p, n) => formatItem(p, n + 1)).join('\n\n')}`
}

const cmdSearch = async (args: Args, context: ToolContext) => {
  const scope = String(args.subreddit ?? args.scope ?? 'all')
  const query = String(args.query ?? '')
  if (!query) throw new Error('search requires "query"')
  const sort = String(args.sort ?? 'relevance')
  const time = String(args.time ?? 'all')
  const limit = clamp(args.limit, 1, 100, 10)

  const posts = await (await resolveSource(context)).search({ query, subreddit: scope === 'all' ? null : scope, sort, time, limit, withBody: false })
  if (posts.length === 0) return 'No results found.'
  return `## Search results (${scope}, "${query}")\n\n${posts.map((p, n) => formatItem(p, n + 1)).join('\n\n')}`
}

const cmdThread = async (args: Args, context: ToolContext) => {
  const postId = extractPostId(args.post_id)
  if (!postId) throw new Error('thread requires "post_id" (id or URL)')
  const limit = clamp(args.limit, 1, 500, 50)
  const maxDepth = clamp(args.depth, 0, 20, 4)
  const maxChars = clamp(args.max_chars, 50, 20000, DEFAULT_MAX_CHARS)

  const { post, comments } = await (await resolveSource(context)).thread({ postId, postUrl: postUrlFor(args.post_id, postId), limit, maxDepth, maxChars })
  if (!post) return 'Thread not found.'
  const header = formatItem(post, 1)
  if (comments.length === 0) return `## Thread\n\n${header}\n\n_No comments._`
  return `## Thread\n\n${header}\n\n## Comments\n\n${comments.map((c, n) => formatItem(c, n + 1)).join('\n\n')}`
}

const cmdFind = async (args: Args, context: ToolContext) => {
  const subreddits = parseCommaList(args.subreddits)
  if (subreddits.length === 0) throw new Error('find requires "subreddits" (comma-separated)')
  const query = args.query ? String(args.query) : ''
  const include = parseCommaList(args.include)
  const exclude = parseCommaList(args.exclude)
  const minScore = typeof args.min_score === 'number' ? args.min_score : 0
  const maxAgeHours = typeof args.max_age_hours === 'number' ? args.max_age_hours : null
  const perSubLimit = clamp(args.per_subreddit_limit, 1, 100, 25)
  const maxResults = clamp(args.max_results, 1, 100, 10)
  const rank = String(args.rank ?? 'new')
  const source = await resolveSource(context)
  const filtersByKeyword = include.length > 0 || exclude.length > 0

  const collected: RedditItem[] = []

  for (const sub of subreddits) {
    const posts = query ? await source.search({ query, subreddit: sub, sort: 'new', time: 'all', limit: perSubLimit, withBody: filtersByKeyword }) : await source.posts({ subreddit: sub, sort: 'new', time: 'all', limit: perSubLimit })

    for (const p of posts) {
      const text = `${p.title ?? ''}\n\n${p.snippet ?? ''}`
      if (include.length > 0 && keywordHits(text, include).length === 0) continue
      if (exclude.length > 0 && keywordHits(text, exclude).length > 0) continue
      if (typeof p.score === 'number' && p.score < minScore) continue
      if (maxAgeHours != null && hoursAgo(p.created_at) > maxAgeHours) continue
      collected.push(p)
    }
  }

  collected.sort((a, b) => {
    if (rank === 'score') return (b.score ?? 0) - (a.score ?? 0)
    if (rank === 'comments') return (b.num_comments ?? 0) - (a.num_comments ?? 0)
    if (rank === 'match') return 0
    return new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime()
  })

  const results = collected.slice(0, maxResults)
  if (results.length === 0) return 'No matching posts found.'
  return `## Find results\n\n${results.map((p, n) => formatItem(p, n + 1)).join('\n\n')}`
}

const COMMANDS: Record<string, (args: Args, context: ToolContext) => Promise<string>> = {
  posts: cmdPosts,
  search: cmdSearch,
  thread: cmdThread,
  find: cmdFind,
}

export const redditQuery: ToolDefinition = {
  name: 'reddit_query',
  description: `Query Reddit for posts, comments, and discussions. Uses FetchLayer (Settings > Tools) when configured for reliable access, otherwise falls back to direct Reddit endpoints.

Workflow guidance:
- Clarify scope if needed: subreddits + topic keywords + timeframe.
- Start with find (or posts/search) using small limits.
- For 1–3 promising items, fetch context via thread.
- Present the user a shortlist: title, subreddit, score, created time, permalink, and a brief reason why it matched.

Commands:
- "find": Multi-subreddit filtered search. Params: subreddits (required, comma-separated), query, include, exclude (comma-separated keywords), min_score, max_age_hours, max_results, per_subreddit_limit, rank (new|score|comments|match).
- "posts": List posts from a subreddit. Params: subreddit (required), sort (hot|new|top|controversial|rising), time (day|week|month|year|all), limit.
- "search": Search posts. Params: query (required), subreddit (default "all"), sort (relevance|top|new|comments), time, limit.
- "thread": Fetch a post with its comment tree. Params: post_id (required, id or URL), limit, depth (default 4), max_chars.`,
  parameters: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: 'The command to run: "find", "posts", "search", or "thread".',
      },
      subreddit: {
        type: 'string',
        description: 'Subreddit name (for posts/search).',
      },
      subreddits: {
        type: 'string',
        description: 'Comma-separated subreddit names (for find).',
      },
      query: {
        type: 'string',
        description: 'Search query text.',
      },
      post_id: {
        type: 'string',
        description: 'Post ID or full Reddit URL (for thread).',
      },
      sort: {
        type: 'string',
        description: 'Sort method.',
      },
      time: {
        type: 'string',
        description: 'Time filter (day, week, month, year, all).',
      },
      limit: {
        type: 'integer',
        description: 'Number of results to return.',
      },
      depth: {
        type: 'integer',
        description: 'Max comment tree depth (for thread).',
      },
      max_chars: {
        type: 'integer',
        description: 'Max characters per comment body snippet.',
      },
      include: {
        type: 'string',
        description: 'Comma-separated keywords that must appear (for find).',
      },
      exclude: {
        type: 'string',
        description: 'Comma-separated keywords to exclude (for find).',
      },
      min_score: {
        type: 'integer',
        description: 'Minimum post score (for find).',
      },
      max_age_hours: {
        type: 'number',
        description: 'Maximum post age in hours (for find).',
      },
      max_results: {
        type: 'integer',
        description: 'Maximum results to return (for find).',
      },
      per_subreddit_limit: {
        type: 'integer',
        description: 'Posts to fetch per subreddit (for find).',
      },
      rank: {
        type: 'string',
        description: 'Ranking method for find: new, score, comments, or match.',
      },
    },
    required: ['command'],
  },
  execute: async (args, context) => {
    const command = String(args.command ?? '')
    const handler = COMMANDS[command]
    if (!handler) {
      return `Error: Unknown command "${command}". Use one of: ${Object.keys(COMMANDS).join(', ')}`
    }
    try {
      return await handler(args, context)
    } catch (e) {
      return `Error: ${e instanceof Error ? e.message : String(e)}`
    }
  },
}
