package cz.alldots.app.presentation

import cz.alldots.app.core.EventMergeRefusal
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventMergeOutcome
import cz.alldots.app.domain.EventMergeRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** A space event a personal event looks like, which the person may merge it into. */
data class ItemMergeProposal(val id: String, val spaceName: String, val spaceEventName: String)

/**
 * The merge proposals of the personal event of a Podrobnosti sheet: the space events it looks like, each of which the
 * person accepts or keeps apart. An accepted one goes out after the edits of the sheet before it ([writes]) and is not
 * sent when one of them failed. A failed read keeps what the sheet shows. [changed] runs whenever what the flow holds
 * may have changed; [merged] runs with the space event once a proposal was accepted, and [failed] with the reason when
 * a request failed for no reason the person can read.
 */
internal class ItemMergeFlow(
    private val merges: EventMergeRepository,
    private val writes: ItemDetailsWrites,
    private val eventId: () -> String,
    private val changed: () -> Unit,
    private val merged: (SharedEvent) -> Unit,
    private val failed: (FailureKind) -> Unit,
) {
    var proposals: List<ItemMergeProposal> = emptyList()
        private set

    /** A proposal is being accepted, or was: the event is leaving the personal calendar and nothing else is decided. */
    var merging = false
        private set

    var refusal: EventMergeRefusal? = null
        private set

    /** The proposals that are not open any more, which a read started before they were decided may still list. */
    private val closed = mutableSetOf<String>()
    private val scope = writes.scope
    private var loadJob: Job? = null

    fun load() {
        loadJob?.cancel()
        loadJob = scope.launch {
            val result = guarded { merges.proposals(eventId()) }
            ensureActive()
            if (result is RepositoryResult.Content) {
                proposals = result.value
                    .filterNot { it.id in closed }
                    .map { ItemMergeProposal(it.id, it.spaceName, it.spaceEventName) }
                changed()
            }
        }
    }

    fun accept(proposalId: String) {
        if (merging) return
        merging = true
        refusal = null
        changed()
        writes.afterEdits(
            send = {
                val result = guarded { merges.accept(proposalId) }
                currentCoroutineContext().ensureActive()
                ended(proposalId, result)
            },
            unsent = {
                merging = false
                changed()
            },
        )
    }

    private fun ended(proposalId: String, result: RepositoryResult<EventMergeOutcome>) {
        when (result) {
            is RepositoryResult.Content -> when (val outcome = result.value) {
                is EventMergeOutcome.Merged -> {
                    close(proposalId)
                    merged(outcome.event)
                }
                is EventMergeOutcome.Refused -> {
                    merging = false
                    refusal = outcome.refusal
                }
                EventMergeOutcome.Gone -> {
                    merging = false
                    close(proposalId)
                }
            }
            is RepositoryResult.Failure -> {
                merging = false
                failed(result.kind)
            }
        }
        changed()
    }

    fun dismiss(proposalId: String) {
        if (merging) return
        scope.launch {
            val result = guarded { merges.dismiss(proposalId) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> close(proposalId)
                is RepositoryResult.Failure -> failed(result.kind)
            }
            changed()
        }
    }

    fun dismissRefusal() {
        refusal = null
        changed()
    }

    private fun close(proposalId: String) {
        closed += proposalId
        proposals = proposals.filterNot { it.id == proposalId }
    }

    private suspend fun <T> guarded(call: suspend () -> RepositoryResult<T>): RepositoryResult<T> = try {
        call()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }
}
