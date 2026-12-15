import { api } from '#lib/sync/api.ts'
import { mutate, SyncCollection } from '#lib/sync/collection.svelte.ts'
import type { ConversationState, ConversationSummary } from '#lib/types/chat.ts'

export type ConversationStateRecord = ConversationState & { id: string }

export class ConversationsCollection extends SyncCollection<ConversationSummary> {
  readonly sorted = $derived([...this.list].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()))
}

// Sidebar summaries for every conversation, and the heavier per conversation
// state (branch pointers, generation flag) for the ones that were opened.
export const conversations = new ConversationsCollection()
export const conversationStates = new SyncCollection<ConversationStateRecord>()

const patchConversation = (id: string, patch: Partial<ConversationSummary>, body: Record<string, unknown>) => mutate([conversations.patch(id, patch)], () => api.patch(`/api/conversations/${id}`, body))

const favoriteWrites = new Map<string, Promise<void>>()

export const setFavorite = (id: string, favorite: boolean) => {
  const previous = favoriteWrites.get(id)
  const commit = () => api.patch(`/api/conversations/${id}`, { favorite })
  const pending = mutate([conversations.patch(id, { favorite })], () => (previous ? previous.then(commit) : commit()))
  favoriteWrites.set(id, pending)
  return pending.finally(() => {
    if (favoriteWrites.get(id) === pending) {
      favoriteWrites.delete(id)
    }
  })
}

export const setSystemPrompt = (id: string, systemPromptId: string | null, content: string | null) => patchConversation(id, { systemPromptId }, { systemPromptId, systemPrompt: content })

export const setDefaultModel = (id: string, defaultModel: string | null) => patchConversation(id, { defaultModel }, { defaultModel })

export const deleteConversation = (id: string) => mutate([conversations.delete(id), conversationStates.delete(id)], () => api.delete(`/api/conversations/${id}`))
