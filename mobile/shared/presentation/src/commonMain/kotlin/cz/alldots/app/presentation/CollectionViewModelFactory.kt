package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FindRelationTargets
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.LoadItemDetail
import cz.alldots.app.domain.OpenCollection
import cz.alldots.app.domain.PersonalLinksRepository
import cz.alldots.app.domain.ReturnedPagesRepository
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the ViewModels of the generic collection screens, whose constructors are internal, for the SDK in the
 * umbrella module. Hidden from Objective-C and Swift so that the domain ports it takes stay out of the exported API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class CollectionViewModelFactory(
    private val reads: CollectionReads,
    private val writes: CollectionWrites,
    private val changes: Flow<Unit> = emptyFlow(),
    private val switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
    items: ItemRepository? = null,
    undo: UndoCenter? = null,
    private val access: SpaceAccess? = null,
    private val directory: SpaceDirectory? = null,
    private val modulesLoaded: Flow<Boolean> = flowOf(true),
    private val moves: ItemMoveRepository? = null,
    private val tenants: ItemTenants = ItemTenants(),
    private val own: Tenant = Tenant.Personal,
    private val personalLinks: PersonalLinksRepository? = null,
    private val choices: ProjectChoices? = null,
    private val returnedPages: ReturnedPagesRepository? = null,
    private val lastingIds: LastingIds = LastingIds.Unchanged,
    private val changeMarks: SempChangeMarks? = null,
) {
    private val collectionUndo = if (items != null && undo != null) CollectionUndo(reads, writes, items, undo) else null

    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun collectionViewModel(target: CollectionTarget): CollectionViewModel =
        CollectionViewModel(
            target.toConfig(),
            OpenCollection(reads),
            reads,
            writes,
            changes,
            switchedOff,
            collectionUndo,
            access,
            modulesLoaded,
            moves,
            tenants,
            own,
            choices,
            lastingIds,
        )

    /** One new ViewModel per call; the caller owns it. [databaseKeyHint] is the key of the item's database. */
    fun itemViewModel(itemId: String, databaseKeyHint: String?): ItemViewModel =
        ItemViewModel(
            itemId,
            databaseKeyHint,
            LoadItemDetail(reads),
            FindRelationTargets(reads),
            reads,
            writes,
            changes,
            switchedOff,
            collectionUndo,
            access,
            directory,
            modulesLoaded,
            moves,
            tenants,
            own,
            personalLinks,
            choices,
            returnedPages,
            lastingIds,
            changeMarks,
        )
}
