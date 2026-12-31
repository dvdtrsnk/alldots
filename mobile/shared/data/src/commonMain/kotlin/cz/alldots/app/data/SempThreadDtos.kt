package cz.alldots.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** `GET /api/semp/threads`. */
@Serializable
internal data class SempThreadListDto(val rows: List<SempThreadRowDto>, val nextCursor: String? = null)

@Serializable
internal data class SempThreadRowDto(
    val id: String,
    val kind: String,
    val title: String? = null,
    /** Either the text of the last message, or `{ key, params }` for a system message. */
    val preview: JsonElement? = null,
    val lastActivityAt: String,
    val hasPendingApproval: Boolean = false,
    val heartbeat: SempListHeartbeatDto? = null,
    val subject: SempSubjectDto? = null,
)

@Serializable
internal data class SempListHeartbeatDto(val projectName: String? = null)

@Serializable
internal data class SempSubjectDto(val inboxItemId: String? = null)

/** `GET /api/semp/threads/:id`. */
@Serializable
internal data class SempThreadDetailDto(
    val id: String,
    val kind: String,
    val title: String? = null,
    val subject: SempSubjectDto? = null,
    val heartbeat: SempHeartbeatDto? = null,
    val activeRun: SempActiveRunDto? = null,
)

@Serializable
internal data class SempHeartbeatDto(
    val id: String,
    val name: String,
    val enabled: Boolean,
    val projectItemId: String,
    val projectName: String? = null,
    val canTrigger: Boolean = false,
)

@Serializable
internal data class SempActiveRunDto(val agentRunId: String)

/** `GET /api/semp/threads/:id/messages`. */
@Serializable
internal data class SempMessageListDto(val rows: List<SempMessageDto>, val nextCursor: String? = null)

@Serializable
internal data class SempMessageDto(
    val id: String,
    val role: String,
    val text: String? = null,
    val system: SempSystemDto? = null,
    val context: List<JsonObject>? = null,
    val replyToMessageId: String? = null,
    val attempt: Int? = null,
    val replaced: Boolean? = null,
    val agentRunId: String? = null,
    val status: String? = null,
    val createdAt: String,
    val changes: List<SempChangeDto>? = null,
    val steps: List<SempStepDto>? = null,
    val outcome: String? = null,
    val error: SempErrorDto? = null,
)

@Serializable
internal data class SempSystemDto(
    val key: String,
    /** The values of the message's text; which there are depends on [key]. */
    val params: JsonObject? = null,
)

@Serializable
internal data class SempChangeDto(
    val itemId: String,
    val databaseId: String,
    val change: String,
    val resolved: SempResolvedDto? = null,
    val spaceId: String? = null,
    val reviewable: Boolean = false,
    val revertible: Boolean = false,
    val revertedAt: String? = null,
)

@Serializable
internal data class SempResolvedDto(
    val label: JsonElement? = null,
    val databaseKey: String? = null,
    val state: String? = null,
)

@Serializable
internal data class SempStepDto(
    val status: String,
    val durationMs: Long = 0,
    val approvalRequestId: String? = null,
    val approval: SempStepApprovalDto? = null,
)

@Serializable
internal data class SempStepApprovalDto(
    val status: String,
    val executionStatus: String,
    val conflictReason: SempConflictDto? = null,
)

@Serializable
internal data class SempConflictDto(val key: String? = null)

@Serializable
internal data class SempErrorDto(val code: String, val message: String)

/** `POST /api/semp/threads` and `POST /api/semp/threads/:id/messages`. */
@Serializable
internal data class SempSendReceiptDto(val threadId: String, val messageId: String, val assistantMessageId: String)

@Serializable
internal data class SempSendBodyDto(
    val text: String,
    val context: List<SempRefBodyDto>? = null,
    val subject: SempSendSubjectDto? = null,
)

@Serializable
internal data class SempSendSubjectDto(val inboxItemId: String)

/** A reference as the server's `context` takes it: `kind` with the id fields of that kind. */
@Serializable
internal data class SempRefBodyDto(
    val kind: String,
    val itemId: String? = null,
    val databaseId: String? = null,
    val threadId: String? = null,
    val agentRunId: String? = null,
    val approvalRequestId: String? = null,
)

/** `POST /api/files`, the parts of the new Files item a message refers to. */
@Serializable
internal data class SempUploadedDto(val id: String, val databaseId: String)

/** `GET /api/mentions`. */
@Serializable
internal data class SempMentionListDto(val results: List<SempMentionDto>)

@Serializable
internal data class SempMentionDto(
    val itemId: String,
    val databaseId: String,
    val databaseKey: String? = null,
    val title: String? = null,
    val projectTitle: String? = null,
)

/** `GET /api/semp/messages/:messageId/changes/:itemId`. */
@Serializable
internal data class SempReviewDto(
    val itemId: String,
    val databaseId: String,
    val databaseKey: String? = null,
    val spaceId: String? = null,
    val title: String? = null,
    val change: String,
    val revertible: Boolean = false,
    val revertedAt: String? = null,
    val properties: List<SempReviewPropertyDto> = emptyList(),
    val segments: List<SempReviewSegmentDto> = emptyList(),
)

@Serializable
internal data class SempReviewPropertyDto(
    val key: String,
    val label: String,
    val before: String? = null,
    val after: String? = null,
)

@Serializable
internal data class SempReviewSegmentDto(val mark: String, val markdown: String)

/** `POST /api/semp/messages/:messageId/revert`. */
@Serializable
internal data class SempRevertDto(
    val revertedAt: String? = null,
    val reverted: List<String> = emptyList(),
    val conflicts: List<SempRevertConflictDto> = emptyList(),
)

@Serializable
internal data class SempRevertConflictDto(val itemId: String, val reason: String)
