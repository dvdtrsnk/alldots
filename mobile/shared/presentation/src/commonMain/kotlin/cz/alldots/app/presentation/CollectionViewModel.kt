package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FacetResult
import cz.alldots.app.domain.HEALTH_RECORDS_KEY
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.NewItemRule
import cz.alldots.app.domain.OpenCollection
import cz.alldots.app.domain.OpenedCollection
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.newItemRule
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

private const val PROJECTS_RELATION = "projects"

/**
 * One collection of any database: a list, gallery or board of its items, with the quick filters, search, order and
 * filter sheet the server's schema offers. It is configured, not subclassed: Projects, People, Companies, Events and
 * Files are this same ViewModel over different targets. A database that declares a section property has its list
 * sectioned by that property's values, and moving a row between those sections writes the item's new value at once
 * on screen, puts the item back as it was when the write fails, and takes the saved item when it succeeds. A newer
 * query supersedes an older one, and an answer that arrives after the ViewModel was closed or superseded is dropped.
 *
 * A collection of an app module's database leaves when the app module is switched off ([switchedOff]), or when the
 * server stops answering a read because it was ([FailureKind.NOT_FOUND]): the state goes back to its start, so nothing
 * of the collection and no error is shown, [CollectionEffect.Close] is sent once, and the ViewModel closes. A
 * collection that is still reading when its app module goes off leaves when the read answers, with the rows it was
 * read before the switch or with not found, and never shows either; one that was opened while its app module was off
 * already shows the failure of its read. Which app module a collection belongs to is known from its target before the
 * schema is read, by the database key or by [CollectionTarget.ownerModuleId], which a collection opened by its id (as
 * the overview opens one) carries; the database the first open finds is remembered for a retry. A collection whose
 * target names neither is attributed to its app module only once its schema read has answered with the database. A
 * database that is not found before the window has learned its app modules ([modulesLoaded]) is looked for again once
 * it has.
 *
 * The whole Projects database also comes as a tree ([CollectionState.tree]): projects nest under one another through
 * their parent, and the tree needs every project to know where each one belongs, so that collection reads its whole
 * list and every project besides, and has no next page. A project that matches while the project above it does not is
 * shown under it, dimmed. Putting a project under another, or at the top level, is [CollectionAction.Tree.Move] and
 * [CollectionAction.Tree.ClearParent].
 */
@Suppress("TooManyFunctions") // One function per write or read.
class CollectionViewModel internal constructor(
    private val config: CollectionConfig,
    private val openCollection: OpenCollection,
    private val reads: CollectionReads,
    writes: CollectionWrites,
    changes: Flow<Unit> = emptyFlow(),
    switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
    undo: CollectionUndo? = null,
    private val access: SpaceAccess? = null,
    private val modulesLoaded: Flow<Boolean> = flowOf(true),
    moves: ItemMoveRepository? = null,
    private val tenants: ItemTenants = ItemTenants(),
    private val own: Tenant = Tenant.Personal,
    choices: ProjectChoices? = null,
    private val lastingIds: LastingIds = LastingIds.Unchanged,
) : ScreenViewModel<CollectionState, CollectionAction, CollectionEffect>(
    CollectionState(inSpace = access != null, readOnly = access?.readOnly?.value == true),
) {
    private var readOnly = access?.readOnly?.value == true
    private var inputs = Inputs()
    private var loaded: CollectionLoaded? = null

    /**
     * The app module the collection belongs to, `null` for a database of none: what the target says before the schema
     * is read, replaced by what the database an open finds says, and kept across a retry, so the open step can tell
     * that a database the schema no longer lists was the one of the module that was switched off.
     */
    private var owner: AppModuleKey? =
        if (config.databaseKey != null) {
            AppModuleKey.owningDatabase(config.databaseKey)
        } else {
            AppModuleKey.ofModule(config.ownerModuleId)
        }
    private var facets: List<FacetResult> = emptyList()

    /** [CollectionConfig.subtreeOf] as the server knew it at the last read. */
    private var subtreeOf = config.subtreeOf
    private var loadJob: Job? = null
    private var moreJob: Job? = null
    private var sheetJob: Job? = null
    private val host =
        FlowHost<CollectionState, CollectionEffect>(viewModelScope, { state.value }, { update(it) }, { emit(it) })
    private val adding =
        CollectionWriteFlow(host, writes, ::relationOfNew, { loaded?.opened?.database }, ::query, undo, own)
    private val reader = CollectionReader(reads, config)
    private val schema = CollectionSchemaFollower(reads, openCollection, config)
    private val showSaving: () -> Unit = {
        // Closing cancels the writes, and the state keeps its last value.
        if (!isClosed) update { it.copy(saving = writing.isBusy || edits.isSaving || offers.isClosing) }
    }
    private val writing: WritingItems = WritingItems { showSaving() }
    private val moveFlow: ItemMoveFlow? = moves?.let { repository ->
        ItemMoveFlow(viewModelScope, repository, { view -> update { it.copy(move = view) } }) { _, _ -> query() }
    }
    private val tree =
        CollectionTreeFlow(
            host,
            writes,
            { loaded },
            ::show,
            ::query,
            writing,
            undo,
            superseded = { moveFlow?.dismiss() },
        ) { item, title, outcome -> moveFlow?.takeOver(item, title, outcome) }
    private val edits: CollectionSectionEdits = CollectionSectionEdits(
        host,
        { openCollection(config.databaseKey, config.databaseId) },
        reads,
        writes,
        { loaded },
        ::show,
        undo,
        changed = { showSaving() },
    )
    private val offers: CollectionCloseOffers =
        CollectionCloseOffers(host, reads, writes, ::query, changed = { showSaving() })
    private val sections = CollectionSectionChanges(
        tree,
        CollectionSectionMoves(host, writes, { loaded }, ::show, tree, writing, undo),
        edits,
        CollectionTableFlow(host, writes, { loaded }, ::show, ::change, writing, undo, offers),
        offers,
    )

    private val copies = choices?.copies
    private val bringing = bringFlow(viewModelScope, choices, { asked -> update { it.copy(bring = asked) } }) { kind ->
        update { it.copy(writeFailure = Failed(kind)) }
    }

    init {
        access?.let { followRecordRefusals(it) }
        followReadOnly(access) { only ->
            readOnly = only
            update { it }
            val current = loaded ?: return@followReadOnly
            // A table is built by the role; a list only marks its rows, so a failed or running read stays shown.
            if (state.value.table != null) {
                show(current)
            } else {
                update { it.copy(sections = it.sections.marked(current, it.sectionsMovable, it.readOnly)) }
            }
        }
        reloadOnChanges(changes, reading = { loadJob }) { onAction(CollectionAction.Refresh) }
        finishWhenSwitchedOff(
            switchedOff,
            module = { loaded?.let { AppModuleKey.owningDatabase(it.opened.database.key) } },
            last = CollectionState(),
            farewell = CollectionEffect.Close,
        )
        load()
    }

    override val lifelong: (CollectionState) -> CollectionState
        get() = { state ->
            val rule = newItemRule(state.header?.key, own, recordProject())
            // A list of items that nothing new can be tied to takes no new item and no upload.
            val linked = config.scope !is CollectionScope.Matching || relationOfNew() != null
            state.copy(
                inSpace = access != null,
                readOnly = readOnly,
                canCreate = state.canCreate && rule != NewItemRule.NONE && linked,
                canUpload = state.canUpload && linked,
            )
        }

    /** What a new item or an uploaded file is linked by; `null` before the database is read. */
    private fun relationOfNew(): Pair<String, String>? =
        loaded?.let { reads.relationOfNew(it.opened.database, config.scope) }

    private fun recordProject(): String? = relationOfNew()?.takeIf { it.first == PROJECTS_RELATION }?.second

    private fun followRecordRefusals(space: SpaceAccess) {
        viewModelScope.launch {
            space.recordRefusals.drop(1).collect {
                update { it.copy(refusal = LockRefusal.RECORD_LOCKED) }
                query()
            }
        }
    }

    @Suppress("CyclomaticComplexMethod") // One branch per case.
    override fun onAction(action: CollectionAction) {
        val placed = action.placedItemId?.let(::shownItem)
        if (action.ignoredBy(this, readOnly, placed)) return
        // A copy of a health record is not moved between sections.
        if (placed?.sharedRecord != null) return
        when (action) {
            CollectionAction.Retry -> load()
            CollectionAction.Refresh -> query()
            is CollectionAction.Search -> change { copy(search = action.text.trim()) }
            is CollectionAction.SelectQuickFilter -> change { copy(quickKey = action.key) }
            is CollectionAction.SelectSort -> sort(action.axis)
            is CollectionAction.SelectLayout -> relayout(action.layout)
            CollectionAction.LoadMore -> loadMore()
            is CollectionAction.OpenItem -> open(action.id)
            CollectionAction.ConfirmMove -> moveFlow?.confirm()
            CollectionAction.DismissMove -> moveFlow?.dismiss()
            CollectionAction.DismissWriteFailure -> {
                update { it.copy(writeFailure = null, uploadFailure = null, refusal = null) }
                tree.dismissRefusal()
            }
            is CollectionAction.Filter -> filter(action)
            is CollectionAction.Write -> if (!createsOwnRecord(action)) adding.handle(action)
            CollectionAction.ConfirmBring -> bringing?.confirm()
            CollectionAction.LinkOnlyForMe -> bringing?.onlyForMe()
            CollectionAction.DismissBring -> bringing?.dismiss()
            is CollectionAction.SectionChange -> sections.handle(action)
        }
    }

    /** The item [id] as the screen holds it: a row, or a project of the tree the rows do not include. */
    private fun shownItem(id: String): CollectionItem? =
        loaded?.items?.firstOrNull { it.id == id } ?: loaded?.projects?.item(id)

    private fun open(id: String) {
        val item = shownItem(id)
        val tenant = item?.tenant ?: tenants.of(id, own)
        val key = loaded?.opened?.database?.key
        val source = copies
        if (source == null || item?.sharedRecord?.mine != true) {
            return emit(CollectionEffect.OpenItem(id, key, tenant.spaceId))
        }
        // The person's own record opens as the original, where it is edited.
        viewModelScope.launch {
            val original = source.originalRecord(id)
            ensureActive()
            val opened = original?.let { CollectionEffect.OpenItem(it, key) }
            emit(opened ?: CollectionEffect.OpenItem(id, key, tenant.spaceId))
        }
    }

    /**
     * Makes the new health record of the project of a shared one as the person's own and asks before it is shown
     * there; `false` for every other write.
     */
    private fun createsOwnRecord(action: CollectionAction.Write): Boolean {
        val asking = bringing
        val source = copies
        val spaceId = own.spaceId
        val projectId = recordProject()
        val brought = newItemRule(state.value.header?.key, own, projectId) == NewItemRule.OWN_THEN_BROUGHT
        val named = (action as? CollectionAction.Write.Create)?.takeIf { brought }
        return when {
            asking == null -> false
            source == null -> false
            spaceId == null -> false
            projectId == null -> false
            named == null -> false
            else -> {
                val title = named.title.trim()
                if (title.isNotEmpty() && !state.value.creating) {
                    createOwnRecord(asking, source, spaceId, projectId, title)
                }
                true
            }
        }
    }

    private fun createOwnRecord(
        asking: BringCopyFlow,
        source: SharedCopiesRepository,
        spaceId: String,
        projectId: String,
        title: String,
    ) {
        update { it.copy(creating = true, writeFailure = null) }
        viewModelScope.launch {
            val created = answer { source.createRecord(title) }
            ensureActive()
            when (created) {
                is Answer.Rejected -> {
                    update { it.copy(creating = false, writeFailure = Failed(created.kind)) }
                    emit(CollectionEffect.CreateRefused)
                }
                is Answer.Done -> {
                    update { it.copy(creating = false) }
                    val id = created.value.id
                    asking.ask(
                        BringRequest(
                            itemId = id,
                            name = title,
                            kind = BringKind.HEALTH_RECORD,
                            spaceId = spaceId,
                            projectId = projectId,
                            onlyForMe = { source.linkOwn(spaceId, projectId, HEALTH_RECORDS_KEY, id) },
                            finished = { emit(CollectionEffect.OpenItem(id, HEALTH_RECORDS_KEY)) },
                        ),
                    )
                }
            }
        }
    }

    /** Opens the database and runs the first query; also what a retry after a failure does. */
    private fun load() {
        loadJob?.cancel()
        moreJob?.cancel()
        sheetJob?.cancel()
        sections.cancel()
        tree.reset()
        moveFlow?.dismiss()
        loaded = null
        facets = emptyList()
        // An item or a file on its way to the server goes on.
        update { CollectionState(creating = it.creating, move = it.move, bring = it.bring, refusal = it.refusal) }
        loadJob = viewModelScope.launch {
            val opening = answerOnceModulesLoaded(modulesLoaded) {
                answer { openCollection(config.databaseKey, config.databaseId) }
            }
            ensureActive()
            when (opening) {
                is Answer.Rejected -> {
                    val gone = opening.kind == FailureKind.NOT_FOUND && finishIfSwitchedOff(owner, sinceOpening = true)
                    if (!gone) update { collectionFailure(opening.kind).adding(it) }
                }
                is Answer.Done -> {
                    val database = opening.value.database
                    owner = AppModuleKey.owningDatabase(database.key)
                    val chip = database.quickFilters.firstOrNull { it.isDefault } ?: database.quickFilters.firstOrNull()
                    inputs = Inputs(quickKey = chip?.key, isTable = inputs.isTable)
                    val page = reader.read(inputs, database, null)
                    val opened = schema.follow(opening.value, page.items())
                    askSubtree()
                    ensureActive()
                    publish(opened, page, previous = emptyList())
                }
            }
        }
    }

    private suspend fun askSubtree() {
        subtreeOf = config.subtreeOf?.let { lastingIds.of(it) }
    }

    /** Runs the current inputs again from the first page, over the rows that are still shown. */
    private fun query() {
        val current = loaded ?: return
        loadJob?.cancel()
        moreJob?.cancel()
        update { it.copy(refreshing = true) }
        loadJob = viewModelScope.launch {
            val page = reader.read(inputs, current.opened.database, null)
            val opened = schema.follow(current.opened, page.items())
            askSubtree()
            ensureActive()
            publish(opened, page, previous = emptyList())
            if (state.value.filterSheet != null) loadFacets()
        }
    }

    private fun sort(axis: SortAxis) {
        val current = loaded ?: return
        change { sorted(axis, current.opened.database) }
    }

    private fun change(transform: Inputs.() -> Inputs) {
        inputs = inputs.transform()
        query()
    }

    private fun relayout(layout: CollectionLayout) {
        val current = loaded ?: return
        if (layout !in state.value.layouts) return
        inputs = inputs.copy(layout = layout)
        update { collectionState(current, inputs, facets, it, tree, subtreeOf) }
    }

    private fun loadMore() {
        val current = loaded
        val cursor = current?.nextCursor
        val busy = moreJob?.isActive == true || loadJob?.isActive == true
        if (current == null || cursor == null || busy) return
        update { it.copy(loadingMore = true) }
        moreJob = viewModelScope.launch {
            val database = current.opened.database
            val page = reader.read(inputs, database, cursor)
            val opened = schema.follow(current.opened, page.items())
            askSubtree()
            ensureActive()
            when (page) {
                is Answer.Rejected -> update { it.copy(loadingMore = false) }
                is Answer.Done -> publish(opened, page, previous = current.items)
            }
        }
    }

    private fun filter(action: CollectionAction.Filter) {
        when (action) {
            CollectionAction.Filter.Open -> {
                update { it.copy(filterSheet = FilterSheet(loading = true, failure = null, groups = emptyList())) }
                loadFacets()
            }
            CollectionAction.Filter.Close -> update { it.copy(filterSheet = null) }
            is CollectionAction.Filter.Toggle ->
                change { copy(selections = selections.toggled(action.propertyKey, action.value)) }
            is CollectionAction.Filter.ToggleDate ->
                change { copy(selections = selections.presetToggled(action.propertyKey, action.preset)) }
            is CollectionAction.Filter.Clear -> change { copy(selections = selections.cleared(action.propertyKey)) }
            CollectionAction.Filter.ClearAll -> change { copy(selections = Selections()) }
        }
    }

    private fun loadFacets() {
        val current = loaded ?: return
        sheetJob?.cancel()
        val database = current.opened.database
        val keys = database.filterProperties().filter { it.kind != PropertyKind.DATE }.map { it.key }
        sheetJob = viewModelScope.launch {
            val answered = answer { reads.facets(database, inputs.queryOf(config, database, null), keys) }
            ensureActive()
            if (state.value.filterSheet == null) return@launch
            when (answered) {
                is Answer.Rejected ->
                    update { it.copy(filterSheet = FilterSheet(false, Failed(answered.kind), emptyList())) }
                is Answer.Done -> {
                    facets = answered.value
                    val groups = filterGroups(database, facets, inputs.selections)
                    update { it.copy(filterSheet = FilterSheet(false, null, groups)) }
                }
            }
        }
    }

    /** Shows [now] as the loaded answer, as a move between sections changes one of its items. */
    private fun show(now: CollectionLoaded) {
        loaded = now
        update { collectionState(now, inputs, facets, it, tree, subtreeOf) }
    }

    private fun publish(opened: OpenedCollection, page: Answer<CollectionRead>, previous: List<CollectionItem>) {
        val module = AppModuleKey.owningDatabase(opened.database.key)
        when (page) {
            // Not found for rows already shown, or for a first read the app module went off under, is the database
            // closing: the switch is the answer, not a failure.
            is Answer.Rejected -> when {
                page.kind == FailureKind.NOT_FOUND && module != null && loaded != null ->
                    finish(CollectionState(), CollectionEffect.Close)
                page.kind == FailureKind.NOT_FOUND && finishIfSwitchedOff(module, sinceOpening = true) -> Unit
                else -> update {
                    collectionFailure(page.kind, opened.database).adding(it)
                        .copy(saving = it.saving, closeOffer = it.closeOffer)
                }
            }
            // Rows read before the switch, arriving after it, are not shown.
            is Answer.Done -> if (!finishIfSwitchedOff(module)) {
                val read = page.value
                val earlier = loaded?.unavailableProjects.takeIf { previous.isNotEmpty() }.orEmpty()
                val now = CollectionLoaded(
                    opened,
                    previous + read.page.items,
                    read.page.nextCursor,
                    read.projects,
                    (earlier + read.page.unavailableProjects).distinct(),
                )
                loaded = now
                update { collectionState(now, inputs, facets, it, tree, subtreeOf) }
            }
        }
    }
}

private fun Answer<CollectionRead>.items(): List<CollectionItem> = (this as? Answer.Done)?.value?.page?.items.orEmpty()
