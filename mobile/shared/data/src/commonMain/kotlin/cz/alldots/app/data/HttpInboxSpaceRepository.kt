package cz.alldots.app.data

import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceDecisions
import cz.alldots.app.domain.InboxSpaceProject
import cz.alldots.app.domain.InboxSpaceReopening
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

private const val VALIDATION_CODE = "validation_failed"
private const val PROJECT_FIELD = "projectId"
private const val STATUS_FIELD = "status"
private const val VERSION_CONFLICT_CODE = "version_conflict"

private val CONFIRM_REFUSALS = mapOf(
    SPACE_OWNER_REQUIRED_CODE to InboxSpaceRefusal.NOT_OWNER,
    "app_module_disabled" to InboxSpaceRefusal.MODULE_OFF,
    "proposal_not_for_space" to InboxSpaceRefusal.NOT_FOR_SPACE,
    "cardinality_violation" to InboxSpaceRefusal.PROJECT_HAS_COMPANY,
    VERSION_CONFLICT_CODE to InboxSpaceRefusal.CARD_CHANGED,
)

/**
 * The confirmation of an Inbox card into a project of a space (`POST /api/proposals/:id/confirm` with `space`), its undo
 * (`POST /api/proposals/:id/reopen`) and the discard of a card that may have been confirmed so
 * (`POST /api/proposals/:id/reject`). Unlike the same decisions within the personal tenant ([HttpInboxRepository]) none
 * is queued: each goes out after every change that waits on the device, and fails
 * without having been sent when they do not reach the server ([AuthenticatedApi.send]). A `403` or `404` to the
 * confirmation reads the person's spaces again. They go on when the caller is cancelled, as a decision that waits in the
 * queue does: the person made it, and the screen may be gone before the server answers.
 */
class HttpInboxSpaceRepository(private val api: AuthenticatedApi) : InboxSpaceDecisions {

    override suspend fun confirm(
        card: InboxCard,
        project: InboxSpaceProject?,
    ): RepositoryResult<InboxSpaceConfirmation> = withContext(NonCancellable) {
        val body = InboxWire.confirm(card.version, secret = null, space = project)
        val answer = api.send(HttpMethod.Post, path(card.id, "confirm"), body = body.toString(), goesLast = true)
        if (answer is ApiResponse.Failure) {
            project?.let { api.spaces.refusedNaming(answer, it.spaceId) }
            answer.confirmRefusal()?.let {
                return@withContext RepositoryResult.Content(InboxSpaceConfirmation.Refused(it))
            }
        }
        answer.decode<InboxItemDto>().map { InboxSpaceConfirmation.Confirmed(it.outcome()) }
    }

    override suspend fun reject(card: InboxCard): RepositoryResult<Unit> = withContext(NonCancellable) {
        val body = InboxWire.version(card.version)
        api.send(HttpMethod.Post, path(card.id, "reject"), body = body.toString(), goesLast = true).ignoreBody()
    }

    override suspend fun reopen(cardId: String): RepositoryResult<InboxSpaceReopening> = withContext(NonCancellable) {
        val body = InboxWire.version(null)
        val answer = api.send(HttpMethod.Post, path(cardId, "reopen"), body = body.toString(), goesLast = true)
        (answer as? ApiResponse.Failure)?.changedItem()?.let {
            return@withContext RepositoryResult.Content(InboxSpaceReopening.ItemChanged(it))
        }
        answer.decode<InboxItemDto>().map { item ->
            InboxSpaceReopening.Reopened(item.keptItems.map { it.label })
        }
    }

    private fun path(cardId: String, action: String) = "/api/proposals/${cardId.encodeURLPathPart()}/$action"
}

private fun ApiResponse.Failure.confirmRefusal(): InboxSpaceRefusal? = when {
    status == AuthenticatedApi.NOT_FOUND_STATUS -> InboxSpaceRefusal.NOT_FOUND
    errorCode() == VALIDATION_CODE && detailsText("field") == PROJECT_FIELD -> InboxSpaceRefusal.PROJECT_UNAVAILABLE
    // The card is not a proposal any more: it was discarded, or it is computed again.
    errorCode() == VALIDATION_CODE && detailsText("field") == STATUS_FIELD -> InboxSpaceRefusal.CARD_CHANGED
    else -> errorCode()?.let(CONFIRM_REFUSALS::get)
}

/** The name of the item whose change since the confirmation refuses its undo; a conflict of the card names none. */
private fun ApiResponse.Failure.changedItem(): String? =
    if (errorCode() == VERSION_CONFLICT_CODE) detailsText("label") else null
