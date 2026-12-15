<script lang="ts">
import { goto } from '$app/navigation'
import { resolve } from '$app/paths'
import { page } from '$app/state'
import ChatInput from '#lib/components/ChatInput.svelte'
import type { ChatStore } from '#lib/stores/chat.svelte.ts'
import { chatContext } from '#lib/stores/chat-context.svelte.ts'
import { getChatStores } from '#lib/stores/chat-sync.svelte.ts'
import type { FileAttachment, ImageAttachment } from '#lib/types.ts'
import ChatThread from './ChatThread.svelte'
import { onMount, tick } from 'svelte'

const ctx = chatContext

let started = $state<ChatStore>()
let textarea: HTMLTextAreaElement | undefined = $state()

$effect(() => {
  ctx.newChatFocusToken
  tick().then(() => textarea?.focus())
})

// The conversation exists locally first; the first POST /api/chat creates it
// on the server, so starting a chat costs a single request.
const startConversation = (content: string, images?: ImageAttachment[], files?: FileAttachment[], replace = false) => {
  const id = crypto.randomUUID()
  const store = getChatStores().createEmpty({ id, title: 'New Chat', favorite: false, generating: false, systemPromptId: ctx.currentSystemPromptId, defaultModel: ctx.selectedModel || null, updatedAt: new Date() })
  store.selectedModel = ctx.selectedModel
  store.thinkingEffort = ctx.thinkingEffort
  started = store
  void store.sendMessage(content, images, files)
  void goto(resolve('/chat/[conversationId]', { conversationId: id }), { replace })
}

const handleSubmit = (content: string, images?: ImageAttachment[], files?: FileAttachment[]) => startConversation(content, images, files)

onMount(() => {
  const query = page.url.searchParams.get('q')?.trim()
  if (query) {
    startConversation(query, undefined, undefined, true)
  }
})
</script>

{#if started}
  <ChatThread chat={started} />
{:else}
  <div class="flex h-full flex-col items-center justify-center px-4 lg:px-8">
    <div class="mb-8 text-center">
      <h2 class="text-xl font-semibold text-gray-900 dark:text-white">What can I help you with?</h2>
    </div>
    <div class="w-full">
      <ChatInput onsubmit={handleSubmit} disabled={!ctx.selectedModel} bind:textarea />
    </div>
  </div>
{/if}
