package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectTransferObstacle
import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemMoveResult
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val ACCEPTED_STATUS = 202

@Serializable
private data class MovePreviewAnswerDto(val preview: MovePreviewDto)

@Serializable
private data class MovePreviewDto(val changesAudience: Boolean, val contents: ProjectSharingContentsDto? = null)

@Serializable
private data class MovedAnswerDto(val item: MovedItemDto)

@Serializable
private data class MovedItemDto(val id: String)

@Serializable
private data class MoveTransferAnswerDto(val transfer: MoveTransferDto)

@Serializable
private data class MoveTransferDto(val id: String)

private val REFUSALS = mapOf(
    "space_read_only" to ItemMoveRefusal.READ_ONLY,
    "space_owner_required" to ItemMoveRefusal.OWNER_REQUIRED,
    "project_shared" to ItemMoveRefusal.PROJECT_SHARED,
    "project_transfer_running" to ItemMoveRefusal.TRANSFER_RUNNING,
)

/** `POST /api/items/:id/move-to-project`, sent to the tenant that holds the item. */
internal class HttpItemMoveRepository(
    private val api: (Tenant) -> AuthenticatedApi,
    private val tenants: ItemTenants,
) : ItemMoveRepository {
    override suspend fun preview(
        itemId: String,
        from: Tenant,
        projectId: String?,
    ): RepositoryResult<ItemMoveOutcome<ItemMovePreview>> =
        api(from).send(
            HttpMethod.Post, path(itemId), body = body(projectId, dryRun = true), readsOnly = true,
        ).outcome(from) {
            decodeEveryField<MovePreviewAnswerDto>().map {
                ItemMovePreview(it.preview.changesAudience, it.preview.contents?.toContents())
            }
        }

    override suspend fun move(
        itemId: String,
        from: Tenant,
        projectId: String?,
        to: Tenant,
    ): RepositoryResult<ItemMoveOutcome<ItemMoveResult>> {
        val asked = tenants.asking()
        val answer = api(from).send(HttpMethod.Post, path(itemId), body = body(projectId), goesLast = true)
        if (answer is ApiResponse.Success && answer.status != ACCEPTED_STATUS) {
            // The server moved the item whatever its body says, so both tenants' screens read again.
            tenants.learn(listOf(itemId), to, asked)
            // The write was announced before the new tenant was known, so the screens of both read once more.
            api(from).changes.announce()
            api(to).changes.announce()
        }
        return answer.outcome(from) {
            if (status == ACCEPTED_STATUS) {
                decode<MoveTransferAnswerDto>().map { ItemMoveResult.Preparing(it.transfer.id) }
            } else {
                decode<MovedAnswerDto>().map { ItemMoveResult.Moved }
            }
        }
    }

    private fun path(itemId: String) = "/api/items/${itemId.encodeURLPathPart()}/move-to-project"

    private fun body(projectId: String?, dryRun: Boolean = false) = buildJsonObject {
        put("projectId", projectId)
        if (dryRun) put("dryRun", true)
    }.toString()

    private suspend inline fun <T> ApiResponse.outcome(
        from: Tenant,
        read: ApiResponse.Success.() -> RepositoryResult<T>,
    ): RepositoryResult<ItemMoveOutcome<T>> = when (this) {
        is ApiResponse.Success -> read().map { ItemMoveOutcome.Done(it) }
        is ApiResponse.Failure -> {
            val blocking = blocking().takeIf { errorCode() == "item_not_shareable" }
            val refusal = if (status == AuthenticatedApi.NOT_FOUND_STATUS) {
                ItemMoveRefusal.NOT_FOUND
            } else {
                REFUSALS[errorCode()] ?: blocking?.obstacle?.refusal()
            }
            // The api counts a read-only refusal against the space asked, but it may be the target's: ask again.
            if (refusal == ItemMoveRefusal.READ_ONLY && from is Tenant.Space) {
                api(from).spaceAccess(from.id).refreshFromServer()
            }
            when {
                refusal != null ->
                    RepositoryResult.Content(ItemMoveOutcome.Refused(refusal, blocking?.events.orEmpty()))
                errorCode() != null && isRefused() -> RepositoryResult.Failure(FailureKind.REJECTED)
                else -> RepositoryResult.Failure(kind)
            }
        }
    }
}

/** A move is refused for events only; a full storage is found out by the transfer, not by the request. */
private fun ProjectTransferObstacle.refusal(): ItemMoveRefusal? = when (this) {
    ProjectTransferObstacle.EVENTS_NOT_SAVED -> ItemMoveRefusal.EVENTS_NOT_SAVED
    ProjectTransferObstacle.CALENDAR_SIGN_IN -> ItemMoveRefusal.CALENDAR_SIGN_IN
    ProjectTransferObstacle.STORAGE_FULL -> null
}
