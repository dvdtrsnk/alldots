package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CALENDAR_DECIDED_KEYS
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.FindRelationTargets
import cz.alldots.app.domain.HEALTH_RECORDS_KEY
import cz.alldots.app.domain.ItemDetail
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.LoadItemDetail
import cz.alldots.app.domain.LoadProjectContext
import cz.alldots.app.domain.MoveProject
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PersonalLinksRepository
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ReturnedPagesRepository
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.broughtKindLinked
import cz.alldots.app.domain.broughtKindOf
import cz.alldots.app.domain.choosesProject
import cz.alldots.app.domain.deleteRefusal
import cz.alldots.app.domain.movesItemTo
import cz.alldots.app.domain.nestsProjects
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.takesFromViewer
import cz.alldots.app.domain.then
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

private const val THREADS_KEY = "threads"

/**
 * One item of any database: its properties with the origin of every value that is not its own, its related collections,
 * its page, a preview of its file and the relation picker. A value that follows another item shows that and is changed,
 * unlinked or taken over again through the item's link endpoints; writing a followed value ends the link, as the server
 * decides. The page, the preview, the picker, the deletion and the writes of choices are flows of their own over this
 * ViewModel's state. Edits are written one after the other, each over the item as it was read after the one before, so
 * an edit that comes too early waits ([WaitingEdits]). A newer read supersedes an older one, and an answer that arrives
 * after the ViewModel was closed or superseded is dropped.
 *
 * An item of an app module's database leaves when the app module is switched off ([switchedOff]), unless it is gone
 * already: the state goes back to its start with [ItemState.deleted] set, so nothing of the item is shown,
 * [ItemEffect.Close] is sent once, and the ViewModel closes. An item that is still being read when its app module goes
 * off leaves when the read answers, with the item read before the switch or with not found, and never shows either;
 * one that was opened while its app module was off already shows the failure of its read. While the first read is
 * under way the app module of the item is known only from [databaseKeyHint], the key of the database the caller
 * expects it in, which every route that opens an item from a collection or a relation passes; an item opened without
 * one is attributed to its app module once its read has answered with it. An item that is not found before the window
 * has learned its app modules ([modulesLoaded]) is read again once it has.
 */
@Suppress("TooManyFunctions") // The one owner of the item: each way it is read and written is a function.
class ItemViewModel internal constructor(
    private val itemId: String,
    private val databaseKeyHint: String?,
    private val loadDetail: LoadItemDetail,
    findTargets: FindRelationTargets,
    reads: CollectionReads,
    private val writes: CollectionWrites,
    changes: Flow<Unit> = emptyFlow(),
    switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val undo: CollectionUndo? = null,
    private val access: SpaceAccess? = null,
    private val directory: SpaceDirectory? = null,
    private val modulesLoaded: Flow<Boolean> = flowOf(true),
    moves: ItemMoveRepository? = null,
    private val tenants: ItemTenants = ItemTenants(),
    private val own: Tenant = Tenant.Personal,
    private val personalLinks: PersonalLinksRepository? = null,
    choices: ProjectChoices? = null,
    returnedPages: ReturnedPagesRepository? = null,
    private val lastingIds: LastingIds = LastingIds.Unchanged,
    private val changeMarks: SempChangeMarks? = null,
) : ScreenViewModel<ItemState, ItemAction, ItemEffect>(
    ItemState().inSpaceOf(access, access?.readOnly?.value == true),
) {
    private var readOnly = access?.readOnly?.value == true
    private var detail: ItemDetail? = null
    private var names: MemberNames? = null
    private var loadJob: Job? = null
    private var writeJob: Job? = null
    private var linksJob: Job? = null
    private var writeRuns = false

    /**
     * From the start of a write until the item was read after it: the next edit needs the version and the values it
     * left.
     */
    private var unsettled = false
    private val waiting = WaitingEdits()

    /** The edit that is starting when it waited for others: a failure that is shown is then not its to clear. */
    private var waited: WaitingEdit? = null
    private val host = FlowHost<ItemState, ItemEffect>(viewModelScope, { state.value }, { update(it) }, { emit(it) })
    private val moveProject = MoveProject(writes)
    private val loadProjects = LoadProjectContext(reads)
    private val page = ItemPageFlow(host, reads, writes, itemId)
    private val preview = ItemPreviewFlow(host, reads)
    private val deletion = ItemDeletionFlow(host, reads, writes, itemId, undo)
    private val returned = ItemReturnedPagesFlow(host, returnedPages, itemId)
    private val moveFlow: ItemMoveFlow? = moves?.let { repository ->
        ItemMoveFlow(viewModelScope, repository, { view -> update { it.copy(move = view) } }) { _, _ ->
            load(quiet = true)
        }
    }
    /** [itemId] as the server knew it at the last read, for what the page compares it with on the device. */
    private var lastingId = itemId
    private val project =
        ItemProjectFlow(host, writes, { lastingId }, { detail }, { load(quiet = true) }, moveFlow)
    private val copies = choices?.copies
    private val picker =
        ItemPickerFlow(host, findTargets, writes, itemId, { detail?.database }, ::take, ::ownTargets)
    private val bringing = bringFlow(viewModelScope, choices, { asked -> update { it.copy(bring = asked) } }) { kind ->
        update { it.copy(writeFailure = ItemWriteFailure(null, kind)) }
    }
    private val records = ItemRecordFlow(host, copies, reads, itemId, ::loadQuietly, ::inTurn) { detail }
    private val reader = reads
    private val choiceFlow = ItemChoiceFlow(host, reads, writes, { detail }, ::isBlocked) { key, call ->
        // A choice added is set on the item, which the edits that wait then saw.
        val chosen: (Any?) -> Unit = { saved -> (saved as? CollectionItem)?.let { seen(key, it.values[key]) } }
        mutate(key, choice = true, afterDone = chosen, call = call)
    }

    /** The property that follows its source again since the item was read, so its value is not known yet. */
    private var relinked: String? = null

    init {
        followReadOnly(access) { only ->
            readOnly = only
            update { s -> s.copy(fields = fieldsOf(s.fields)) }
        }
        followRole(access) { update { it } }
        reloadOnChanges(changes, reading = { loadJob }) { onAction(ItemAction.Refresh) }
        access?.let { followRecordRefusals(it) }
        finishWhenSwitchedOff(
            switchedOff,
            module = { detail?.takeIf { !state.value.deleted }?.let { AppModuleKey.owningDatabase(it.database.key) } },
            last = ItemState(deleted = true),
            farewell = ItemEffect.Close,
        )
        followChangeMarks()
        load(quiet = false)
    }

    /** The page is read again when the marks on it end, as taking the reply back changes its text. */
    private fun followChangeMarks() {
        val marks = changeMarks ?: return
        viewModelScope.launch {
            var shown = false
            marks.current.collect {
                val here = changesMarked()
                if (here == shown) return@collect
                shown = here
                update { it }
                if (!here) onAction(ItemAction.Refresh)
            }
        }
    }

    private fun changesMarked(): Boolean =
        changeMarks?.current?.value?.review?.let { it.itemId == itemId && it.segments.isNotEmpty() } == true

    private fun followRecordRefusals(space: SpaceAccess) {
        viewModelScope.launch {
            space.recordRefusals.drop(1).collect {
                update { it.copy(refusal = LockRefusal.RECORD_LOCKED) }
                load(quiet = true)
            }
        }
    }

    private fun loadQuietly() = load(quiet = true)

    override val lifelong: (ItemState) -> ItemState
        get() = { state ->
            state.inSpaceOf(access, readOnly || detail?.item?.sharedRecord != null)
                .copy(changesMarked = changesMarked())
        }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: ItemAction) {
        if (isClosed) return
        if (readOnly && action.editsOthers() && !placesProject(action)) return
        if (!records.locks(action, readOnly, state.value.picker?.propertyKey)) dispatch(action)
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    private fun dispatch(action: ItemAction) {
        when (action) {
            ItemAction.ConfirmBring -> bringing?.confirm()
            ItemAction.LinkOnlyForMe -> bringing?.onlyForMe()
            ItemAction.DismissBring -> bringing?.dismiss()
            ItemAction.ConfirmTakeOut -> records.confirm()
            ItemAction.DismissTakeOut -> records.dismiss(all = false)
            ItemAction.ConfirmMove -> moveFlow?.confirm()
            ItemAction.DismissMove -> moveFlow?.dismiss()
            ItemAction.Retry -> load(quiet = false)
            ItemAction.Refresh -> {
                load(quiet = true)
                if (access != null) viewModelScope.launch { access.refresh() }
            }
            ItemAction.DismissWriteFailure ->
                update { it.copy(writeFailure = null, choiceFailure = null, refusal = null) }
            is ItemAction.Edit -> take(action)
            is ItemAction.Picker -> picker.handle(action)
            is ItemAction.Page -> page.handle(action)
            is ItemAction.Preview -> preview.handle(action)
            is ItemAction.Deletion -> if (detail?.item?.deleteRefusal == null) deletion.handle(action)
            is ItemAction.Project -> project.handle(action)
            is ItemAction.Navigate -> navigate(action)
        }
    }

    /** Reads the item and its related collections; [quiet] keeps what is on screen until the answer replaces it. */
    private fun load(quiet: Boolean) {
        loadJob?.cancel()
        if (!quiet) {
            writeJob?.cancel()
            writeRuns = false
            unsettled = false
            detail = null
            linksJob?.cancel()
            returned.cancel()
            moveFlow?.dismiss()
            bringing?.dismiss()
            records.dismiss(all = true)
            update { ItemState(saving = !waiting.isEmpty, move = it.move) }
        }
        loadJob = viewModelScope.launch {
            val answered = answerOnceModulesLoaded(modulesLoaded) {
                answer { loadDetail(itemId, databaseKeyHint, project.includeSubprojects) }
            }
            lastingId = lastingIds.of(itemId)
            ensureActive()
            when (answered) {
                // An item another window or device deleted closes its screen, as a delete made here does.
                is Answer.Rejected -> if (quiet) stayed(answered.kind) else failed(answered.kind)
                // An item read before the switch, arriving after it, is not shown.
                is Answer.Done -> if (!finishIfSwitchedOff(AppModuleKey.owningDatabase(answered.value.database.key))) {
                    names = directory?.namesFor(answered.value.item.mentionedUsers(), names) ?: names
                    ensureActive()
                    detail = answered.value
                    relinked?.let { seen(it, answered.value.item.values[it]) }
                    relinked = null
                    waiting.read()
                    update { itemState(answered.value, it, project.includeSubprojects, readOnly, names) }
                    if (quiet) page.reread() else page.load()
                    loadLinks(answered.value)
                    returned.load(answered.value)
                    goOn()
                }
            }
        }
    }

    /** Reads what the person alone has tied to a project of a space; a failed read changes nothing shown. */
    private fun loadLinks(loaded: ItemDetail) {
        val repository = personalLinks ?: return
        if (access == null || !loaded.database.nestsProjects) return
        linksJob?.cancel()
        linksJob = viewModelScope.launch {
            val read = answer { repository.links(itemId, project.includeSubprojects) }
            ensureActive()
            val found = (read as? Answer.Done)?.value ?: return@launch
            val groups = found.map { links ->
                val items = links.items.map { PersonalLinkItem(it.id, it.title) }
                PersonalLinkGroup(links.databaseId, links.databaseKey, links.databaseName, links.count, items)
            }
            update { it.copy(personalLinks = groups) }
        }
    }

    /** A quiet read failed with [kind]: what is on screen stays, unless the item is gone. */
    private fun stayed(kind: FailureKind?) = when {
        kind == FailureKind.NOT_FOUND -> {
            waiting.clear()
            update { it.copy(saving = false, deleted = true) }
            emit(ItemEffect.Close)
        }
        // Nothing was read yet that could stay on screen, so this fails as the first read does.
        detail == null -> update { itemFailure(kind).copy(move = it.move) }
        else -> stayUnsettled(kind)
    }

    /**
     * The first read failed with [kind], or one made in its place. The edits made while the item was awaited go on
     * waiting: no write changed the item since, and they are written once a read answers.
     */
    private fun failed(kind: FailureKind?) {
        // The first read of an item whose app module went off meanwhile: the switch is the answer.
        val isSwitchedOff = kind == FailureKind.NOT_FOUND &&
            finishIfSwitchedOff(AppModuleKey.owningDatabase(databaseKeyHint), sinceOpening = true)
        if (!isSwitchedOff) update { itemFailure(kind).copy(move = it.move) }
    }

    /** Starts [edit], or keeps it until the item is read and the edits before it are written. */
    private fun take(edit: ItemAction.Edit) {
        if (access != null && edit.leavesAsOpened()) return
        if (detail == null || unsettled) {
            waiting.add(edit, shownFor(edit))
            update {
                val waits = it.copy(saving = it.phase != ItemPhase.ERROR)
                // While a write runs, its failure is still to come and the ones before it are cleared already.
                if (writeRuns) waits else waits.copy(writeFailure = null, choiceFailure = null)
            }
            // The read after the last write failed, so nothing else would let the edit go.
            if (detail != null && !writeRuns && loadJob?.isActive != true) load(quiet = true)
        } else {
            edit(edit)
        }
    }

    /**
     * The item could not be read again for the reason [kind]. After a write its version is not known, so the edits that
     * waited fail with the read; the next one reads the item first.
     */
    private fun stayUnsettled(kind: FailureKind?) {
        if (writeRuns) return
        val failure = ItemWriteFailure(null, kind).takeIf { !waiting.isEmpty }
        waiting.clear()
        // The person never saw what the source left, so an edit from now on names what is on screen.
        relinked = null
        update { it.copy(saving = false, writeFailure = failure ?: it.writeFailure) }
    }

    /** An own write left [value] in the property [key], so that is what the edits that wait replace. */
    private fun seen(key: String, value: FieldValue?) = waiting.written(mapOf(key to value))

    /** The item was read: when no write runs, the edits that waited go, up to the first that has something to write. */
    private fun goOn() {
        if (writeRuns || detail == null) return
        unsettled = false
        while (!unsettled) {
            val next = waiting.next(detail?.database?.title?.key) { it.changes(detail?.database) } ?: break
            waited = next
            edit(next.edit)
        }
        waited = null
        update { it.copy(saving = unsettled) }
    }

    @Suppress("CyclomaticComplexMethod") // One branch per edit.
    private fun edit(action: ItemAction.Edit) {
        // The space may have become read-only while the edit waited.
        if (readOnly && action.editsOthers() && !placesProject(action)) {
            return refusedToViewer(action.key, action is ItemAction.Edit.Choice)
        }
        when (action) {
            is ItemAction.Edit.Rename ->
                write(null, titleChange(detail?.database, action.title), shown = seenBy(action))
            is ItemAction.Edit.SetText ->
                write(
                    action.propertyKey,
                    typedChange(detail?.database, action.propertyKey, action.text),
                    shown = seenBy(action),
                )
            is ItemAction.Edit.SetNumber ->
                write(
                    action.propertyKey,
                    mapOf(action.propertyKey to action.number?.let { FieldValue.Number(it) }),
                    shown = seenBy(action),
                )
            is ItemAction.Edit.SetFlag ->
                write(action.propertyKey, mapOf(action.propertyKey to FieldValue.Flag(action.on)))
            is ItemAction.Edit.SetMembers ->
                write(
                    action.propertyKey,
                    mapOf(action.propertyKey to FieldValue.Members(action.userIds.distinct())),
                    shown = seenBy(action),
                )
            is ItemAction.Edit.SetChoices -> choose(action.propertyKey, action.keys, seenBy(action))
            is ItemAction.Edit.ToggleChoice ->
                detail?.toggled(action.propertyKey, action.key)?.let { choose(action.propertyKey, it, waited?.shown) }
            // Its writes go through [mutate] like those of every other edit, whose turn this is.
            is ItemAction.Edit.Choice ->
                choiceFlow.handle(action, detail?.let { shownInstead(it, setOf(action.propertyKey)) })
            is ItemAction.Edit.Unlink -> mutate(action.propertyKey) { writes.unlinkValue(itemId, action.propertyKey) }
            is ItemAction.Edit.Relink ->
                mutate(action.propertyKey, afterDone = { relinked = action.propertyKey }) {
                    writes.relinkValue(itemId, action.propertyKey)
                }
            is ItemAction.Edit.AddTarget -> {
                supersedeMove(action.propertyKey, action.targetId)
                addTarget(action)
            }
            is ItemAction.Edit.RemoveTarget -> {
                supersedeMove(action.propertyKey, action.targetId)
                if (writesParent(action.propertyKey)) {
                    moveParent(null)
                } else {
                    records.remove(action.propertyKey, action.targetId) {
                        mutate(action.propertyKey, afterDone = { seenTargets(action.propertyKey, emptyList()) }) {
                            writes.unlinkEdge(itemId, action.propertyKey, action.targetId)
                        }
                    }
                }
            }
        }
    }

    private fun addTarget(action: ItemAction.Edit.AddTarget) {
        when {
            writesParent(action.propertyKey) -> moveParent(action.targetId)
            bringsFirst(action) -> Unit
            movesToProject(action) -> Unit
            else -> {
                val shown = shownTarget(action.propertyKey)
                val now = RelationTarget(action.targetId, databaseKey = null, title = "", color = null)
                mutate(action.propertyKey, afterDone = { seenTargets(action.propertyKey, listOf(now)) }) {
                    picker.target(action.propertyKey, action.targetId, shown)
                }
            }
        }
    }

    /** A new choice of the project of the item ends what was asked about an older one. */
    private fun supersedeMove(propertyKey: String, targetId: String) {
        val parent = writesParent(propertyKey)
        if (parent || choosesProject(propertyKey, picker.found(targetId)?.databaseKey)) moveFlow?.dismiss()
    }
    /**
     * The person's own targets the shared project has no copy of, for a relation to people, companies or health
     * records on an item of a space; a member who only reads is offered none.
     */
    private suspend fun ownTargets(
        property: CollectionProperty,
        search: String,
    ): RepositoryResult<List<RelationTarget>> {
        val spaceId = detail?.item?.tenant?.spaceId
        val source = copies
        if (spaceId == null || source == null || readOnly) return RepositoryResult.Content(emptyList())
        return reader.schema().then { schema ->
            val key = property.targetDatabaseId?.let { schema.databaseById(it)?.key }
                ?.takeIf { broughtKindOf(it) != null }
            if (key == null) RepositoryResult.Content(emptyList()) else source.own(spaceId, key, search)
        }
    }

    /**
     * Asks before [action] shows something of the person's own to the members of a shared project: an own person or
     * company chosen in one, an own health record linked to one of its projects, from either side. `false` for every
     * other choice, which is written as it stands.
     */
    private fun bringsFirst(action: ItemAction.Edit.AddTarget): Boolean {
        val request = detail?.let { ownChosen(it, action) ?: sharedProjectChosen(it, action) }
        val asking = bringing.takeIf { request != null }
        request?.let { asking?.ask(it) }
        return asking != null
    }

    /** An item of the person's own picked on an item of a space. */
    private fun ownChosen(current: ItemDetail, action: ItemAction.Edit.AddTarget): BringRequest? {
        val spaceId = current.item.tenant.spaceId
        val found = picker.found(action.targetId)?.takeIf { picker.isOwn(action.targetId) }
        val kind = broughtKindLinked(found?.databaseKey, current.database.key)?.toBringKind()
        if (spaceId == null || found == null || kind == null) return null
        val key = action.propertyKey
        val shown = shownTarget(key)
        return BringRequest(
            itemId = action.targetId,
            name = found.title,
            kind = kind,
            spaceId = spaceId,
            projectId = current.item.id.takeIf { kind == BringKind.HEALTH_RECORD },
            // The record is in the project by being brought; a person or company is linked to the item then.
            link = { copy ->
                if (kind == BringKind.HEALTH_RECORD) {
                    RepositoryResult.Content(Unit)
                } else {
                    picker.target(key, copy.itemId, shown)
                }
            },
            onlyForMe = { writes.link(itemId, key, action.targetId) },
            finished = ::loadQuietly,
        )
    }

    /** A shared project picked for the projects of a health record of the person's own. */
    private fun sharedProjectChosen(current: ItemDetail, action: ItemAction.Edit.AddTarget): BringRequest? {
        val ofOwnRecord = current.database.key == HEALTH_RECORDS_KEY && current.item.tenant == Tenant.Personal
        val tenant = picker.found(action.targetId)?.tenant ?: tenants.of(action.targetId)
        val spaceId = tenant.spaceId?.takeIf { ofOwnRecord && choosesProject(action.propertyKey, null) } ?: return null
        return BringRequest(
            itemId = itemId,
            name = state.value.header?.title.orEmpty(),
            kind = BringKind.HEALTH_RECORD,
            spaceId = spaceId,
            projectId = action.targetId,
            onlyForMe = { writes.link(itemId, action.propertyKey, action.targetId) },
            finished = ::loadQuietly,
        )
    }

    /** Whether [key] is the parent of a project, which is written as a move of the project. */
    private fun writesParent(key: String): Boolean =
        key == PROJECT_PARENT_KEY && detail?.database?.nestsProjects == true

    private fun moveParent(parentId: String?) {
        val current = detail ?: return
        val shown = shownTarget(PROJECT_PARENT_KEY)
        val target = parentId?.let { RelationTarget(it, databaseKey = null, title = "", color = null) }
        val moved: (Any?) -> Unit = { outcome ->
            // Nothing is asked about a parent the person has chosen another one over since.
            val superseded = outcome != ProjectMoveOutcome.Moved && waiting.choosesTarget(PROJECT_PARENT_KEY)
            if (outcome is ProjectMoveOutcome && !superseded) {
                project.moved(outcome, current.item, state.value.header?.title.orEmpty()) {
                    seenTargets(PROJECT_PARENT_KEY, listOfNotNull(target))
                }
            }
        }
        val tree = current.projects?.tree
        mutate(PROJECT_PARENT_KEY, afterDone = moved) {
            // A tree the page could not read is read again, so no parent is written without its checks.
            val id = lastingIds.of(itemId)
            if (tree != null) moveProject(tree, id, parentId, shown)
            else loadProjects(current.database).then { moveProject(it.tree, id, parentId, shown) }
        }
    }

    /**
     * Starts the move of the item into the tenant of the project [action] gives it where that is one; `false` for every
     * other choice, which is a link.
     */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private fun movesToProject(action: ItemAction.Edit.AddTarget): Boolean {
        val current = detail ?: return false
        val moves = moveFlow ?: return false
        val found = picker.found(action.targetId)
        val from = current.item.tenant
        val tenant = found?.tenant ?: tenants.of(action.targetId, from)
        if (!movesItemTo(current.database.key, action.propertyKey, found?.databaseKey, from, tenant)) return false
        val to = ProjectRef(action.targetId, found?.title.orEmpty(), spaceId = tenant.spaceId)
        moves.request(itemId, state.value.header?.title.orEmpty(), from, to)
        return true
    }

    /**
     * Whether a person who only reads may still do [action]: it changes their own area or pin of a shared project, or
     * the parent of its root.
     */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private fun placesProject(action: ItemAction): Boolean {
        val current = detail ?: return false
        // The property the action is about; any other action of the picker is about the one it is open for.
        val key = (action as? ItemAction.Picker.Open)?.propertyKey
            ?: (action as? ItemAction.Picker)?.let { state.value.picker?.propertyKey }
            ?: (action as? ItemAction.Edit)?.key
        if (key == null || !current.item.takesFromViewer(current.database, key)) return false
        return key != PROJECT_PARENT_KEY || current.projects != null
    }

    /** The tenant of the item [id] the person opens from here: what a relation or a project of this page says. */
    private fun tenantOfOpened(id: String): Tenant {
        val current = detail
        val told = current?.item?.values?.values.orEmpty().filterIsInstance<FieldValue.Targets>()
            .flatMap { it.targets }.firstOrNull { it.id == id }?.tenant
            ?: current?.projects?.item(id)?.tenant
        // Without a word of another tenant, the target is where the page is, unless the reads saw it elsewhere.
        return told?.takeIf { it != Tenant.Personal } ?: tenants.of(id, current?.item?.tenant ?: own)
    }

    private fun choose(propertyKey: String, keys: List<String>, shown: Map<String, FieldValue?>?) =
        write(propertyKey, mapOf(propertyKey to choiceValue(keys)), shown) { project.offerClose(propertyKey, keys) }

    /** An own write left the relation [key] with [targets]; only one that holds a single target is compared. */
    private fun seenTargets(key: String, targets: List<RelationTarget>) = seen(key, FieldValue.Targets(targets))

    private fun navigate(action: ItemAction.Navigate) {
        when (action) {
            is ItemAction.Navigate.OpenTarget ->
                records.open(action.id, action.databaseKey, tenantOfOpened(action.id)) { emit(it) }
            is ItemAction.Navigate.OpenPersonalLink ->
                emit(ItemEffect.OpenItem(action.itemId, action.databaseKey))
            is ItemAction.Navigate.OpenRelated -> openRelated(action)
            is ItemAction.Navigate.OpenReturnedPage -> returned.open(action.id)
        }
    }

    /**
     * Opens a related collection. The mail of a project of a space is not a collection there: it opens as the
     * project's conversations. [ItemAction.Navigate.OpenRelated.projectId] picks the row of a shared project below.
     */
    private fun openRelated(action: ItemAction.Navigate.OpenRelated) {
        val current = detail ?: return
        val row = current.related.firstOrNull {
            it.database.id == action.databaseId && it.projectMail?.projectId == action.projectId
        } ?: return
        val spaceId = current.item.tenant.spaceId
        val mail = row.projectMail
        val effect = when {
            mail != null -> ItemEffect.OpenProjectMail(mail.projectId, mail.spaceId)
            row.database.key == THREADS_KEY && current.database.key == PROJECTS_DATABASE_KEY && spaceId != null ->
                ItemEffect.OpenProjectMail(current.item.id, spaceId)
            else -> ItemEffect.OpenCollection(row.database.id, row.database.key, row.filter?.json, row.relationKey)
        }
        emit(effect)
    }

    /**
     * Writes [changes] of the item; a property the person cannot edit (system-owned, derived) is refused. [afterDone]
     * runs once the write went through, before the item is read again. [shown] is what the person saw of the item when
     * that is not what it holds now.
     */
    private fun write(
        propertyKey: String?,
        changes: Map<String, FieldValue?>,
        shown: Map<String, FieldValue?>? = waited?.shown,
        afterDone: () -> Unit = {},
    ) {
        val current = detail
        if (current == null || changes.isEmpty()) return
        val refused = changes.keys.any {
            current.database.property(it)?.personal != true && !current.item.takesFromViewer(current.database, it)
        }
        if (readOnly && refused) {
            return refusedToViewer(propertyKey)
        }
        if (changes.keys.any { isBlocked(current, it) }) {
            update { it.copy(writeFailure = ItemWriteFailure(propertyKey, FailureKind.REJECTED)) }
        } else {
            val before = changes.mapValues { (key, _) -> current.item.values[key] }
            val recorded: suspend (Any?) -> Unit = {
                afterDone()
                waiting.written(changes)
                undo?.edited(current.database, itemId, before, changes)
            }
            val over = shownInstead(current, changes.keys, shown)
            mutate(propertyKey, choice = false, afterDone = recorded) {
                writes.update(current.database, itemId, current.item.version, changes, over)
            }
        }
    }

    /** The values the item is shown with, and in the property of [edit] the one its person began to type over. */
    private fun shownFor(edit: ItemAction.Edit): Map<String, FieldValue?>? =
        detail?.let { it.item.values + edit.typedOver(it.database) }

    /** What the person saw when they made [edit], whose turn it is: kept since when it waited. */
    private fun seenBy(edit: ItemAction.Edit): Map<String, FieldValue?>? =
        if (waited == null) shownFor(edit) else waited?.shown

    /** What [shown] holds of the properties [keys] when [current] holds something else in one of them, else `null`. */
    private fun shownInstead(
        current: ItemDetail,
        keys: Set<String>,
        shown: Map<String, FieldValue?>? = waited?.shown,
    ): Map<String, FieldValue?>? = shown?.let { keys.associateWith(shown::get) }
        ?.takeIf { seen -> seen.any { (key, value) -> value != current.item.values[key] } }

    /** The target of the relation [propertyKey] the person saw, `null` when the item was not read with the relation. */
    private fun shownTarget(propertyKey: String): ShownTarget? {
        val values = waited?.shown ?: detail?.item?.values
        return (values?.get(propertyKey) as? FieldValue.Targets)?.let { ShownTarget(it.targets.firstOrNull()?.id) }
    }

    /**
     * The person became a viewer of the space while their edit of [propertyKey] waited: it is said to be refused, as a
     * [choice] one or as any other. An edit that did not wait is one the screen no longer offers.
     */
    private fun refusedToViewer(propertyKey: String?, choice: Boolean = false) {
        if (waited == null) return
        val failure = ItemWriteFailure(propertyKey, FailureKind.REJECTED)
        update { if (choice) it.copy(choiceFailure = failure) else it.copy(writeFailure = failure) }
    }

    /** [fields] as the item's detail shows them to a member who can only read, or can write again. */
    private fun fieldsOf(fields: List<FieldView>): List<FieldView> =
        detail?.let { it.item.fieldViews(it.database, readOnly, names) } ?: fields

    /**
     * Whether the person cannot write the property here: it is system-owned, derived, not in the item's database, or
     * the calendar of the event keeps it. The title is not among the fields, so the last is told by the item itself.
     */
    private fun isBlocked(current: ItemDetail, propertyKey: String): Boolean =
        current.database.property(propertyKey)?.system != false ||
            (current.item.calendarLock != null && propertyKey in CALENDAR_DECIDED_KEYS) ||
            state.value.fields.firstOrNull { it.propertyKey == propertyKey }?.editable == false

    /**
     * Takes the turn of the writes for [read], which says what an edit writes, so that no later edit is written before
     * it. The write it answers runs in the same turn; without one the edits that waited go on.
     */
    private fun inTurn(read: suspend () -> (() -> Unit)?) {
        val queued = waited
        writeRuns = true
        unsettled = true
        update {
            val next = it.copy(saving = true)
            if (queued != null) next else next.copy(writeFailure = null, choiceFailure = null)
        }
        writeJob = viewModelScope.launch {
            val write = read()
            ensureActive()
            writeRuns = false
            if (write == null) {
                goOn()
            } else {
                // The write of an edit that had waited clears no failure.
                waited = queued
                write()
                waited = null
            }
        }
    }

    /**
     * Runs the write of the edit whose turn it is, one at a time as [take] and [goOn] hand them out, then reads the
     * item again so its values, origins and version are the server's. A refused write reads it again too: the usual
     * refusal is a version another writer (Semp filling in a new book) moved on, and the person's next attempt must
     * carry the version the server has now. The failure of a [choice] write is its [ItemState.choiceFailure], and
     * [afterDone] gets what the write that went through answered.
     */
    private fun mutate(
        propertyKey: String?,
        choice: Boolean = false,
        afterDone: suspend (Any?) -> Unit = {},
        call: suspend () -> RepositoryResult<Any?>,
    ) {
        writeRuns = true
        unsettled = true
        update {
            val next = it.copy(saving = true)
            if (waited != null) next else next.copy(writeFailure = null, choiceFailure = null)
        }
        writeJob = viewModelScope.launch {
            val result = answer(call)
            ensureActive()
            writeRuns = false
            when (result) {
                is Answer.Rejected -> {
                    val failure = ItemWriteFailure(propertyKey, result.kind)
                    update { if (choice) it.copy(choiceFailure = failure) else it.copy(writeFailure = failure) }
                }
                is Answer.Done -> afterDone(result.value)
            }
            load(quiet = true)
        }
    }
}

/**
 * Whether [this] changes something of the item that is not the member's own: a member who can only read does none of
 * it, and writes the personal properties (pin, private note, reminder, alarm) through [ItemAction.Edit] instead.
 */
private fun ItemAction.editsOthers(): Boolean = when (this) {
    ItemAction.ConfirmBring,
    ItemAction.LinkOnlyForMe,
    ItemAction.DismissBring,
    ItemAction.ConfirmTakeOut,
    ItemAction.DismissTakeOut,
    -> false
    ItemAction.ConfirmMove,
    is ItemAction.Picker,
    is ItemAction.Project,
    is ItemAction.Deletion,
    is ItemAction.Page.Save,
    is ItemAction.Edit.Choice,
    is ItemAction.Edit.Unlink,
    is ItemAction.Edit.Relink,
    is ItemAction.Edit.AddTarget,
    is ItemAction.Edit.RemoveTarget,
    is ItemAction.Edit.SetMembers,
    -> true
    ItemAction.Retry,
    ItemAction.Refresh,
    ItemAction.DismissWriteFailure,
    ItemAction.DismissMove,
    ItemAction.Page.Reload,
    is ItemAction.Preview,
    is ItemAction.Navigate,
    is ItemAction.Edit.Rename,
    is ItemAction.Edit.SetText,
    is ItemAction.Edit.SetNumber,
    is ItemAction.Edit.SetFlag,
    is ItemAction.Edit.SetChoices,
    is ItemAction.Edit.ToggleChoice,
    -> false
}

/** The property the edit is of, `null` for the title. */
private val ItemAction.Edit.key: String?
    get() = when (this) {
        is ItemAction.Edit.Rename -> null
        is ItemAction.Edit.SetText -> propertyKey
        is ItemAction.Edit.SetNumber -> propertyKey
        is ItemAction.Edit.SetFlag -> propertyKey
        is ItemAction.Edit.SetMembers -> propertyKey
        is ItemAction.Edit.SetChoices -> propertyKey
        is ItemAction.Edit.ToggleChoice -> propertyKey
        is ItemAction.Edit.Choice -> propertyKey
        is ItemAction.Edit.Unlink -> propertyKey
        is ItemAction.Edit.Relink -> propertyKey
        is ItemAction.Edit.AddTarget -> propertyKey
        is ItemAction.Edit.RemoveTarget -> propertyKey
    }

/** The user ids an item names: the members of its member properties, its creator and who last changed it. */
private fun CollectionItem.mentionedUsers(): List<String> =
    values.values.filterIsInstance<FieldValue.Members>().flatMap { it.userIds } + listOfNotNull(createdBy, lastEditedBy)

/** [this] as the item of the space of [access] shows it, or of the personal tenant for `null`. */
private fun ItemState.inSpaceOf(access: SpaceAccess?, readOnly: Boolean) =
    copy(inSpace = access != null, ownsSpace = access?.owner?.value == true, readOnly = readOnly)
