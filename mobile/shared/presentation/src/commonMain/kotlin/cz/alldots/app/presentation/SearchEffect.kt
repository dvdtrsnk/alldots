package cz.alldots.app.presentation

import cz.alldots.app.core.SearchGroupType

sealed interface SearchEffect {
    /** The person picked a result; the app opens what it stands for, for a page of the diary its [journalPage]. */
    data class OpenResult(
        val type: SearchGroupType,
        val itemId: String?,
        val threadId: String?,
        val databaseKey: String?,
        val journalPage: JournalPageRef?,
        /** The space the match is in; `null` for a personal match. */
        val spaceId: String? = null,
    ) : SearchEffect
}
