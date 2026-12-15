<script lang="ts">
import { collectCitations, filterReferencedCitations, processCitations } from '#lib/citations.ts'
import { buildContentSegments } from '#lib/content-segments.ts'
import { copyCodeAction } from '#lib/copy-code.ts'
import { renderMarkdownBlocks, whenKatexReady } from '#lib/markdown.ts'
import { canonicalModelRef } from '#lib/model-connection.ts'
import { selectionIntersects } from '#lib/selection.ts'
import type { createTtsPlayer } from '#lib/stores/tts-player.svelte.ts'
import { stripMarkdown } from '#lib/strip-markdown.ts'
import type { Message, SteerSummary } from '#lib/types.ts'
import CodeExecutionBlock from './CodeExecutionBlock.svelte'
import ConfirmDialog from './ConfirmDialog.svelte'
import SourcesBlock from './SourcesBlock.svelte'
import ThinkingBlock from './ThinkingBlock.svelte'
import ToolCallBlock from './ToolCallBlock.svelte'
import { getContext } from 'svelte'

let {
  message,
  onregenerate,
  onedit,
  onswitchbranch,
  onretry,
  ondiscard,
}: {
  message: Message
  onregenerate?: (messageId: string) => void
  onedit?: (messageId: string, content: string) => void
  onswitchbranch?: (messageId: string, direction: 'prev' | 'next') => void
  onretry?: (messageId: string) => void
  ondiscard?: (messageId: string) => void
} = $props()

const tts: ReturnType<typeof createTtsPlayer> = getContext('tts-player')

let root: HTMLDivElement | undefined = $state()
let selectionHeld = $state(false)

// Selection tracking exists to freeze rendering against mid-generation
// realtime updates, so the document-level listener only runs while this
// message is generating instead of once per message in the conversation
const generating = $derived(message.generating)

$effect(() => {
  if (!generating) {
    selectionHeld = false
    return
  }
  const track = () => {
    selectionHeld = selectionIntersects(root)
  }
  track()
  document.addEventListener('selectionchange', track)
  return () => document.removeEventListener('selectionchange', track)
})

// Rendering state freezes while a selection overlaps this message so mid-generation
// realtime updates cannot destroy the selection
// svelte-ignore state_referenced_locally
let displayed = $state.raw(message)
$effect(() => {
  if (selectionHeld) return
  displayed = message
})

let isUser = $derived(displayed.role === 'user')
let segments = $derived(isUser ? [] : buildContentSegments(displayed.content, displayed.toolCalls, displayed.codeExecutions, displayed.steers))
let allCitations = $derived(collectCitations(displayed.toolCalls))
let citations = $derived(filterReferencedCitations(displayed.content, allCitations))

let copiedPlain = $state(false)
let copiedMarkdown = $state(false)
let confirmRegenerate = $state(false)
let mathVersion = $state(0)
let isEditing = $state(false)
let editContent = $state('')
let editTextarea: HTMLTextAreaElement | undefined = $state()

let hasBranches = $derived((displayed.siblingCount ?? 1) > 1)

const renderBlocks = (content: string, streaming: boolean): string[] => {
  const out = renderMarkdownBlocks(content, streaming).map(html => processCitations(html, citations))
  if (out.some(html => html.includes('math-pending'))) {
    whenKatexReady()
      ?.then(() => ++mathVersion)
      .catch(() => {})
  }
  return out
}

const renderedSegments = $derived.by(() => {
  void mathVersion
  return segments.map((segment, n) => (segment.type === 'text' ? { ...segment, blocks: renderBlocks(segment.content, !!displayed.generating && n === segments.length - 1) } : segment))
})

type RenderedSegment = (typeof renderedSegments)[number]

// Steers render as their own user rows, splitting the answer around them.
type MessagePart = { type: 'answer'; segments: RenderedSegment[] } | { type: 'steer'; steer: SteerSummary }

const parts = $derived.by(() => {
  const result: MessagePart[] = [{ type: 'answer', segments: [] }]
  for (const segment of renderedSegments) {
    const last = result[result.length - 1]
    if (segment.type === 'steer') {
      result.push({ type: 'steer', steer: segment.steer }, { type: 'answer', segments: [] })
    } else if (last.type === 'answer') {
      last.segments.push(segment)
    }
  }
  return result.filter((part, n) => part.type === 'steer' || part.segments.length > 0 || n === 0 || n === result.length - 1)
})

const copyPlain = () => {
  navigator.clipboard.writeText(stripMarkdown(displayed.content))
  copiedPlain = true
  setTimeout(() => {
    copiedPlain = false
  }, 2000)
}

const copyMarkdown = () => {
  navigator.clipboard.writeText(displayed.content)
  copiedMarkdown = true
  setTimeout(() => {
    copiedMarkdown = false
  }, 2000)
}

const startEdit = () => {
  isEditing = true
  editContent = displayed.content
  import('svelte').then(({ tick }) => {
    tick().then(() => {
      if (editTextarea) {
        editTextarea.focus()
        editTextarea.style.height = 'auto'
        editTextarea.style.height = `${editTextarea.scrollHeight}px`
      }
    })
  })
}

const saveEdit = () => {
  if (editContent.trim() && editContent.trim() !== displayed.content) {
    onedit?.(message.id, editContent.trim())
  }
  isEditing = false
  editContent = ''
}

const cancelEdit = () => {
  isEditing = false
  editContent = ''
}

const handleEditKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    saveEdit()
  }
  if (e.key === 'Escape') {
    cancelEdit()
  }
}

const autoResizeEdit = () => {
  if (!editTextarea) return
  editTextarea.style.height = 'auto'
  editTextarea.style.height = `${editTextarea.scrollHeight}px`
}
</script>

<div class="message-row flex {isUser ? 'justify-end' : 'justify-start'}" bind:this={root}>
  {#if isUser}
    <div class="flex max-w-[80%] flex-col items-end">
      {#if isEditing}
        <div class="w-full min-w-[200px] rounded-2xl border border-blue-400 bg-gray-100 px-4 py-2.5 dark:border-blue-600 dark:bg-neutral-700">
          <textarea
            bind:this={editTextarea}
            bind:value={editContent}
            onkeydown={handleEditKeydown}
            oninput={autoResizeEdit}
            rows="1"
            class="w-full resize-none bg-transparent text-sm outline-none dark:text-white"
          ></textarea>
          <div class="mt-1.5 flex justify-end gap-1.5">
            <button
              onclick={cancelEdit}
              class="rounded-lg px-2.5 py-1 text-xs text-gray-500 transition-colors hover:bg-gray-200 dark:text-neutral-400 dark:hover:bg-neutral-600"
            >Cancel</button>
            <button
              onclick={saveEdit}
              class="rounded-lg bg-blue-500 px-2.5 py-1 text-xs text-white transition-colors hover:bg-blue-600"
            >Save & Submit</button>
          </div>
        </div>
      {:else}
        <div class="rounded-2xl bg-gray-100 px-4 py-2.5 text-gray-900 dark:bg-neutral-700 dark:text-gray-100">
          {#if displayed.images?.length || displayed.files?.length}
            <div class="mb-2 flex flex-wrap gap-2">
              {#if displayed.images?.length}
                {#each displayed.images as img (img.id)}
                  <a href="/api/uploads/{img.id}" target="_blank" rel="noopener noreferrer">
                    <img
                      src="/api/uploads/{img.id}"
                      alt="Attached"
                      class="max-h-48 max-w-xs rounded-lg object-contain"
                    />
                  </a>
                {/each}
              {/if}
              {#if displayed.files?.length}
                {#each displayed.files as file (file.id)}
                  <div class="flex items-center gap-2 rounded-lg border border-gray-200 bg-white/60 px-3 py-1.5 dark:border-neutral-600 dark:bg-neutral-700/60">
                    <svg class="h-4 w-4 shrink-0 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                    <span class="max-w-[160px] truncate text-xs text-gray-600 dark:text-neutral-300">{file.filename}</span>
                  </div>
                {/each}
              {/if}
            </div>
          {/if}
          <div class="whitespace-pre-wrap text-sm">{displayed.content}</div>
        </div>
      {/if}
      {#if displayed.sendError && !isEditing}
        <div class="mt-1.5 flex items-start gap-2 rounded-lg bg-red-500/10 px-2.5 py-1.5 text-xs text-red-600 dark:bg-red-500/15 dark:text-red-400">
          <svg class="mt-0.5 h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01M4.93 19h14.14a2 2 0 001.74-3l-7.07-12.25a2 2 0 00-3.48 0L3.19 16a2 2 0 001.74 3z" /></svg>
          <span class="min-w-0 flex-1 wrap-break-word">{displayed.sendError}</span>
          <button onclick={() => onretry?.(message.id)} class="shrink-0 cursor-pointer rounded px-1.5 py-0.5 font-medium hover:bg-red-500/10 dark:hover:bg-red-500/20">Retry</button>
          <button onclick={() => ondiscard?.(message.id)} aria-label="Discard message" class="shrink-0 cursor-pointer rounded p-0.5 hover:bg-red-500/10 dark:hover:bg-red-500/20">
            <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
      {/if}
      <div class="mt-1 flex items-center gap-0.5">
        {#if hasBranches}
          <div class="flex items-center gap-0.5 mr-1">
            <button
              onclick={() => onswitchbranch?.(message.id, 'prev')}
              disabled={(displayed.siblingIndex ?? 0) === 0}
              class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 disabled:opacity-30 disabled:cursor-default dark:text-neutral-500 dark:hover:text-neutral-300"
              aria-label="Previous version"
            >
              <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M15 19l-7-7 7-7" /></svg>
            </button>
            <span class="text-xs tabular-nums text-gray-400 dark:text-neutral-500">{(displayed.siblingIndex ?? 0) + 1}/{displayed.siblingCount ?? 1}</span>
            <button
              onclick={() => onswitchbranch?.(message.id, 'next')}
              disabled={(displayed.siblingIndex ?? 0) >= (displayed.siblingCount ?? 1) - 1}
              class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 disabled:opacity-30 disabled:cursor-default dark:text-neutral-500 dark:hover:text-neutral-300"
              aria-label="Next version"
            >
              <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7" /></svg>
            </button>
          </div>
        {/if}
        <button onclick={copyPlain} class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 dark:text-neutral-500 dark:hover:text-neutral-300" aria-label="Copy plain text">
          {#if copiedPlain}
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
          {:else}
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V7z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
          {/if}
        </button>
        {#if !isEditing}
          <button onclick={startEdit} class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 dark:text-neutral-500 dark:hover:text-neutral-300" aria-label="Edit message">
            <svg class="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
          </button>
        {/if}
      </div>
    </div>
  {:else}
    <div class="flex w-full min-w-0 flex-col gap-6">
      {#each parts as part, partIdx}
        {#if part.type === 'steer'}
          <div class="flex justify-end">
            <div class="max-w-[80%] whitespace-pre-wrap rounded-2xl bg-gray-100 px-4 py-2.5 text-sm text-gray-900 dark:bg-neutral-700 dark:text-gray-100">{part.steer.content}</div>
          </div>
        {:else}
          {@const isLastPart = partIdx === parts.length - 1}
          <div class="flex max-w-[90%] gap-3 min-w-0">
            {#if partIdx === 0}
              <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-blue-500 to-purple-600 text-xs font-bold text-white">
                AI
              </div>
            {:else}
              <div class="w-7 shrink-0"></div>
            {/if}
            <div class="min-w-0">
              {#if partIdx === 0}
                {#if displayed.model}
                  <div class="mb-1 text-xs font-medium text-gray-400 dark:text-neutral-500">{canonicalModelRef(displayed.model)}</div>
                {/if}
                {#if displayed.thinking || displayed.thinkingDuration != null}
                  <ThinkingBlock messageId={displayed.id} thinking={displayed.thinking} duration={displayed.thinkingDuration} isActive={!!displayed.generating && !displayed.content} />
                {/if}
              {/if}
              {#each part.segments as segment, idx}
                {#if segment.type === 'tool_call'}
                  <ToolCallBlock messageId={displayed.id} toolCall={segment.toolCall} />
                {:else if segment.type === 'code_execution'}
                  <CodeExecutionBlock messageId={displayed.id} codeExecution={segment.codeExecution} />
                {:else if segment.type === 'text'}
                  <div class="prose prose-sm dark:prose-invert max-w-none" use:copyCodeAction>{#each segment.blocks as blockHtml}{@html blockHtml}{/each}{#if displayed.generating && isLastPart && idx === part.segments.length - 1}<span class="inline-block h-4 w-0.5 animate-pulse bg-gray-400 dark:bg-neutral-400"></span>{/if}</div>
                {/if}
              {/each}
              {#if isLastPart}
                {#if displayed.generating && part.segments.length === 0}
                  <span class="inline-block h-4 w-0.5 animate-pulse bg-gray-400 dark:bg-neutral-400"></span>
                {/if}
              <SourcesBlock {citations} />
              {#if !displayed.generating}
              <div class="mt-1 flex items-center gap-0.5">
                {#if hasBranches}
                  <div class="flex items-center gap-0.5 mr-1">
                    <button
                      onclick={() => onswitchbranch?.(message.id, 'prev')}
                      disabled={(displayed.siblingIndex ?? 0) === 0}
                      class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 disabled:opacity-30 disabled:cursor-default dark:text-neutral-500 dark:hover:text-neutral-300"
                      aria-label="Previous version"
                    >
                      <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M15 19l-7-7 7-7" /></svg>
                    </button>
                    <span class="text-xs tabular-nums text-gray-400 dark:text-neutral-500">{(displayed.siblingIndex ?? 0) + 1}/{displayed.siblingCount ?? 1}</span>
                    <button
                      onclick={() => onswitchbranch?.(message.id, 'next')}
                      disabled={(displayed.siblingIndex ?? 0) >= (displayed.siblingCount ?? 1) - 1}
                      class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 disabled:opacity-30 disabled:cursor-default dark:text-neutral-500 dark:hover:text-neutral-300"
                      aria-label="Next version"
                    >
                      <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7" /></svg>
                    </button>
                  </div>
                {/if}
                <button onclick={copyPlain} class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 dark:text-neutral-500 dark:hover:text-neutral-300" aria-label="Copy plain text">
                  {#if copiedPlain}
                    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                  {:else}
                    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V7z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
                  {/if}
                </button>
                <button onclick={copyMarkdown} class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 dark:text-neutral-500 dark:hover:text-neutral-300" aria-label="Copy markdown">
                  {#if copiedMarkdown}
                    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                  {:else}
                    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
                  {/if}
                </button>
                <button onclick={() => tts.play(stripMarkdown(displayed.content))} class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 dark:text-neutral-500 dark:hover:text-neutral-300" aria-label="Read aloud">
                  <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M15.54 8.46a5 5 0 010 7.07" /><path d="M19.07 4.93a10 10 0 010 14.14" /></svg>
                </button>
                <button onclick={() => confirmRegenerate = true} class="cursor-pointer rounded p-0.5 text-gray-400 hover:text-gray-600 dark:text-neutral-500 dark:hover:text-neutral-300" aria-label="Regenerate message">
                  <svg class="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                </button>
              </div>
              {/if}
              {/if}
            </div>
          </div>
        {/if}
      {/each}
    </div>
  {/if}
</div>

{#if !isUser}
  <ConfirmDialog
    bind:open={confirmRegenerate}
    title="Regenerate response"
    description="Generate a new response for this message? The current response will still be accessible via branching."
    confirmLabel="Regenerate"
    onconfirm={() => onregenerate?.(message.id)}
  />
{/if}

<style>
  :global(.citation-ref) {
    color: #0ea5e9;
    text-decoration: none;
    font-weight: 600;
    cursor: pointer;
  }
  :global(.citation-ref:hover) {
    text-decoration: underline;
  }
  :global(.citation-ref sup) {
    font-size: 0.75em;
  }
</style>
