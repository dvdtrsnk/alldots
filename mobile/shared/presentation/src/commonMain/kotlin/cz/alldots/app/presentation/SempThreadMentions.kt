package cz.alldots.app.presentation

import cz.alldots.app.domain.FindSempMentions
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempMentionHit
import cz.alldots.app.domain.SempMentionSpan
import cz.alldots.app.domain.SempMentionText
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private const val MENTION_DEBOUNCE_MILLIS = 150L

internal fun SempDraftMention.toSpan() = SempMentionSpan(start, length, itemId, databaseId, title)

/** The list of objects to mention, which follows the `@` the person is typing after. */
internal class SempThreadMentions(private val store: SempThreadStore, private val find: FindSempMentions) {
    private var job: Job? = null

    /** The `@` whose list the person closed; typing on after it opens none. */
    private var closedAt: Int? = null

    fun compose(text: String, caret: Int, mentions: List<SempDraftMention>) {
        val trigger = SempMentionText.trigger(text, caret, mentions.map { it.toSpan() })
        if (trigger?.start != closedAt) closedAt = null
        if (trigger == null || trigger.start == closedAt) return hide()
        val shown = store.data.mention
        // A search that failed is asked again; one in flight or answered is not.
        if (shown?.start == trigger.start && shown.query == trigger.query && !shown.failed) return
        job?.cancel()
        val kept = shown?.takeIf { it.start == trigger.start }?.suggestions.orEmpty()
        store.change { copy(mention = SempMentionState(trigger.start, trigger.query, loading = true, kept)) }
        job = store.scope.launch {
            delay(MENTION_DEBOUNCE_MILLIS)
            val result = guarded { find(trigger.query) }
            currentCoroutineContext().ensureActive()
            val found = (result as? RepositoryResult.Content)?.value?.map { it.toSuggestion() }
            store.change {
                val answer = SempMentionState(trigger.start, trigger.query, loading = false, found.orEmpty())
                copy(mention = answer.copy(failed = found == null))
            }
        }
    }

    /** The person put the list away. */
    fun close() {
        closedAt = store.data.mention?.start
        hide()
    }

    fun hide() {
        job?.cancel()
        if (store.data.mention != null) store.change { copy(mention = null) }
    }

    private fun SempMentionHit.toSuggestion() =
        SempMentionSuggestion(itemId, databaseId, databaseKey, targetKindOf(databaseKey), title, projectTitle)
}
