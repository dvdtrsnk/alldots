package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

enum class ProjectMailPhase { LOADING, CONTENT, EMPTY, ERROR }

/**
 * One conversation of a project's mail. [addedByName] is the member who added it, `null` for the person themselves;
 * [subprojectName] names the project below the listed one that it belongs to.
 */
data class ProjectMailThreadItem(
    val threadId: String,
    val subject: String,
    val senderName: String,
    val senderAddress: String,
    val lastMessageAt: String,
    val preview: String?,
    val messageCount: Int,
    val hasAttachment: Boolean,
    val addedByName: String?,
    val subprojectName: String?,
)

/**
 * The conversations of a project, newest first. A failed first load is [ProjectMailPhase.ERROR]; [failure] is also set
 * while the list is shown after a failed refresh or "more", which keep it.
 */
data class ProjectMailState(
    val phase: ProjectMailPhase = ProjectMailPhase.LOADING,
    val failure: FailureKind? = null,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    val hasMore: Boolean = false,
    val threads: List<ProjectMailThreadItem> = emptyList(),
)

sealed interface ProjectMailAction {
    data object Retry : ProjectMailAction
    data object Refresh : ProjectMailAction
    data object LoadMore : ProjectMailAction
    data class Open(val threadId: String) : ProjectMailAction
}

sealed interface ProjectMailEffect {
    data class OpenThread(val threadId: String, val spaceId: String) : ProjectMailEffect
}
