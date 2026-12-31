package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.JournalRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.note.NotePageRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates note editors, whose constructor is internal, for the SDK in the umbrella module. Hidden from Objective-C
 * and Swift so that the domain types it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class NoteEditorViewModelFactory(
    private val pages: NotePageRepository,
    private val journal: JournalRepository,
    private val pageChanges: Flow<String> = emptyFlow(),
    itemChanges: Flow<Unit> = emptyFlow(),
    private val switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
    undo: UndoCenter? = null,
    private val access: SpaceAccess? = null,
    private val sharedRecord: (suspend (String) -> RepositoryResult<Boolean>)? = null,
    private val changeMarks: SempChangeMarks? = null,
) {
    private val noteUndo = undo?.let { NoteUndo(pages, it) }

    /** The page is read again after an undo or redo too, which writes it without the editor's own store. */
    private val itemChanges: Flow<Unit> =
        undo?.let { merge(itemChanges, it.replays.drop(1).map {}) } ?: itemChanges

    /**
     * Leads to the subpage [itemId] from its outermost item, the subpage itself last; empty for any other item, and
     * `null` when the page could not be read.
     */
    suspend fun pagePath(itemId: String): List<NoteEditorPathStep>? =
        when (val result = pages.info(itemId)) {
            is RepositoryResult.Content -> result.value.path.toPath()
            is RepositoryResult.Failure -> null
        }

    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun noteEditorViewModel(source: NoteEditorSource): NoteEditorViewModel =
        NoteEditorViewModel(
            source,
            pages,
            journal,
            NoteEditorSettings(),
            pageChanges,
            itemChanges,
            switchedOff,
            noteUndo,
            access,
            sharedRecord,
            changeMarks,
        )
}
