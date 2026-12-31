package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpCollectionReads
import cz.alldots.app.data.HttpJournalRepository
import cz.alldots.app.data.HttpNotePageRepository
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.map
import cz.alldots.app.domain.note.PageChanges
import cz.alldots.app.presentation.NoteEditorPathStep
import cz.alldots.app.presentation.NoteEditorSource
import cz.alldots.app.presentation.NoteEditorViewModel
import cz.alldots.app.presentation.NoteEditorViewModelFactory
import cz.alldots.app.presentation.UndoCenter

/**
 * The note editor of [HomeSDK]. Every call creates a new ViewModel that the caller owns; it reads its page again when
 * [pages] names it, and again on every change of the window's items. A page that is not found after an app module that
 * owns databases was switched off since it opened leaves its screen.
 */
class NoteEditorSDK internal constructor(
    api: AuthenticatedApi,
    pages: PageChanges,
    undo: UndoCenter,
    access: SpaceAccess? = null,
    changeMarks: SempChangeMarks? = null,
) {
    private val viewModels = HttpJournalRepository(api).let { journal ->
        NoteEditorViewModelFactory(
            HttpNotePageRepository(api, journal),
            journal,
            pages.events,
            api.changes.events,
            api.switchedOffAppModules,
            undo,
            access,
            if (access == null) null else { id ->
                HttpCollectionReads(api).item(id, emptyList()).map { it.sharedRecord != null }
            },
            changeMarks,
        )
    }

    /** What leads to the subpage [itemId] (`NoteEditorViewModelFactory.pagePath`). */
    suspend fun pagePath(itemId: String): List<NoteEditorPathStep>? = viewModels.pagePath(itemId)

    fun noteEditorViewModel(source: NoteEditorSource): NoteEditorViewModel = viewModels.noteEditorViewModel(source)
}
