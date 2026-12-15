<script lang="ts">
import { browser } from '$app/env'
import { ChatStore } from '#lib/stores/chat.svelte.ts'
import { getChatStores } from '#lib/stores/chat-sync.svelte.ts'
import type { ConversationDetail } from '#lib/types/chat.ts'
import ChatThread from '../ChatThread.svelte'
import type { PageData } from './$types'

let { data }: { data: PageData } = $props()

const createServerStore = (initial: ConversationDetail | null) => {
  if (!initial) {
    throw new Error('Server render requires the conversation detail')
  }
  const store = new ChatStore(initial.conversation.id)
  store.seed(initial)
  return store
}

const chat = $derived(browser ? getChatStores().require(data.conversationId) : createServerStore(data.initial))
</script>

<ChatThread {chat} />
