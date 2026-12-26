package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECT_STATUS_KEY
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Editing the items of a collection from its table: one value set on one or more items, and one or more items moved to
 * the trash. A change is shown at once and written item by item, each with the version it was read at. An item whose
 * write is refused is shown as it was, unless a newer read replaced it meanwhile, and the others go on; the failure is
 * shown once. A change of an item this flow is still writing shows too and is written after it, with the version the
 * first write answers. A change or a deletion of an item another flow is writing waits for that write to end, because
 * it would carry the older version. A change names what the person saw where the item holds something else by the time
 * it is written, as another member may have written it meanwhile. What went through is one step of the undo center,
 * whatever the number of items. A status written to one project alone may be offered to the projects below it
 * ([offers]).
 */
internal class CollectionTableFlow(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    private val writes: CollectionWrites,
    private val loaded: () -> CollectionLoaded?,
    private val show: (CollectionLoaded) -> Unit,
    private val change: (Inputs.() -> Inputs) -> Unit,
    private val writing: WritingItems,
    private val undo: CollectionUndo? = null,
    private val offers: CollectionCloseOffers? = null,
) {
    /**
     * An item being written: as it is shown, the changes [writing] that are on their way, and those that came since
     * with what the person saw in their place ([seen]). [statusAlone] is whether its status, when that is among the
     * changes, was set on this one item.
     */
    private class Edited(var shown: CollectionItem, var writing: Map<String, FieldValue?>, var statusAlone: Boolean) {
        var waiting: Map<String, FieldValue?> = emptyMap()
        var seen: Map<String, FieldValue?> = emptyMap()

        /** [read], which may be newer than [shown], with every change that is not answered yet. */
        fun over(read: CollectionItem): CollectionItem = read.changedBy(writing + waiting)

        /** The changes that waited, which the caller now writes. */
        fun take(): Map<String, FieldValue?> = waiting.also {
            writing = it
            waiting = emptyMap()
            seen = emptyMap()
        }
    }

    private val edited = mutableMapOf<String, Edited>()

    fun handle(action: CollectionAction.Table) {
        when (action) {
            CollectionAction.Table.Show -> change { copy(isTable = true) }
            is CollectionAction.Table.Sort ->
                change { copy(column = action.propertyKey?.let { ColumnSort(it, action.descending) }) }
            is CollectionAction.Table.Subprojects -> offers?.handle(action)
            is CollectionAction.Table.Edit -> loaded()?.opened?.database?.let { edit(action, it) }
        }
    }

    private fun edit(action: CollectionAction.Table.Edit, database: CollectionDatabase) {
        when (action) {
            is CollectionAction.Table.SetText ->
                if (action.propertyKey == database.title?.key) {
                    set(action.itemIds, titleChange(database, action.text), action.typedOver(database))
                } else {
                    val change = typedChange(database, action.propertyKey, action.text)
                    set(action.itemIds, change, action.typedOver(database))
                }
            is CollectionAction.Table.SetNumber ->
                set(action.itemIds, mapOf(action.propertyKey to action.number?.let { FieldValue.Number(it) }))
            is CollectionAction.Table.SetFlag ->
                set(action.itemIds, mapOf(action.propertyKey to FieldValue.Flag(action.on)))
            is CollectionAction.Table.SetChoices ->
                set(action.itemIds, mapOf(action.propertyKey to choiceValue(action.keys)))
            is CollectionAction.Table.ChangeChoices -> database.property(action.propertyKey)?.let { property ->
                set(action.itemIds, property.key) { item ->
                    val held = (item.values[property.key] as? FieldValue.Choices)?.keys.orEmpty()
                    choiceValue(changedChoices(property, held, action.added, action.removed))
                }
            }
            is CollectionAction.Table.Delete -> delete(action.itemIds)
        }
    }

    private fun set(ids: List<String>, changes: Map<String, FieldValue?>, seen: Map<String, FieldValue?> = emptyMap()) =
        changes.forEach { (key, value) -> set(ids, key, seen = seen) { value } }

    /**
     * Sets the property [key] of each of the items [ids] to what [valueOf] makes of the item with the changes that are
     * not answered yet. [alone] is whether the change is of one item, and [seen] what the person saw in the property, by
     * the id of each item that shows something else by now.
     */
    private fun set(
        ids: List<String>,
        key: String,
        alone: Boolean = ids.size == 1,
        seen: Map<String, FieldValue?> = emptyMap(),
        valueOf: (CollectionItem) -> FieldValue?,
    ) {
        val current = loaded() ?: return
        val database = current.opened.database
        // A read that came while an item is written may show it without what is on its way.
        val items = ids.mapNotNull(current::item).map { edited[it.id]?.over(it) ?: it }
        val property = database.property(key)
        val readOnly = host.state.readOnly
        val writable = items.filter { property != null && it.writableOn(database, property, readOnly) }
        if (writable.size < items.size) host.update { it.copy(writeFailure = Failed(FailureKind.REJECTED)) }
        val changing = writable.filter { it.values[key] != valueOf(it) }
        val (written, free) = changing.partition { it.id in edited }
        written.forEach { item ->
            val change = mapOf(key to valueOf(item))
            val now = edited.getValue(item.id)
            now.shown = item.changedBy(change)
            if (key !in now.waiting) now.seen += key to if (item.id in seen) seen[item.id] else item.values[key]
            now.waiting += change
            if (key == PROJECT_STATUS_KEY) now.statusAlone = alone
        }
        val (busy, starting) = free.partition { writing.isWriting(it.id) }
        val shown = busy.associate { it.id to it.values[key] } + seen
        afterWrites(busy) { set(it, key, alone, shown, valueOf) }
        starting.forEach { item ->
            val change = mapOf(key to valueOf(item))
            edited[item.id] = Edited(item.changedBy(change), change, alone)
        }
        show(current.replacing((written + starting).associate { it.id to edited.getValue(it.id).shown }))
        val over = seen.mapValues { (_, value) -> mapOf(key to value) }
        if (starting.isNotEmpty()) write(database, starting, over) { mapOf(key to valueOf(it)) }
    }

    /** Writes what [changeOf] says to each of [items], over what the person [saw] in it, by the item's id. */
    private fun write(
        database: CollectionDatabase,
        items: List<CollectionItem>,
        saw: Map<String, Map<String, FieldValue?>>,
        changeOf: (CollectionItem) -> Map<String, FieldValue?>,
    ) =
        start(items) {
            val undone = mutableListOf<UndoWrite>()
            val redone = mutableListOf<UndoWrite>()
            try {
                for (item in items) {
                    var held = item
                    var change = changeOf(item)
                    var seen = saw[item.id].orEmpty()
                    while (change.isNotEmpty()) {
                        val before = change.mapValues { (key, _) -> held.values[key] }
                        val saved = save(database, held, change, seen) ?: break
                        undo?.let {
                            undone += it.update(database, item.id, before, over = change)
                            redone += it.update(database, item.id, change, over = before)
                        }
                        held = saved
                        val waited = edited.getValue(item.id).seen
                        val next = edited.getValue(item.id).take()
                        // Over this very write, the person saw what it wrote, however the server answers it.
                        seen = waited + change.filterKeys { it in next }
                        change = next
                    }
                    edited.remove(item.id)
                }
            } finally {
                // The screen that closes cancels the write; nothing waits for it any more.
                items.forEach { edited.remove(it.id) }
                // What went through can be taken back also then. The last change of an item is taken back first.
                undo?.record(UndoKind.EDIT_ITEM, undone.reversed(), redone)
            }
        }

    /**
     * Writes [change] of [held] and shows what came of it: the item as saved, or for `null` as it was before. The write
     * names what the person saw ([seen]) when [held] holds something else there or was not read since its last write.
     */
    private suspend fun save(
        database: CollectionDatabase,
        held: CollectionItem,
        change: Map<String, FieldValue?>,
        seen: Map<String, FieldValue?>,
    ): CollectionItem? {
        val over = change.keys.associateWith { if (it in seen) seen[it] else held.values[it] }
            .takeIf { writing.showsAnswer(held) || seen.any { (key, value) -> value != held.values[key] } }
        val answered = answer { writes.update(database, held.id, held.version, change, over) }
        currentCoroutineContext().ensureActive()
        val now = edited.getValue(held.id)
        // The answer of a write carries no relation targets, and one from the queue maybe the change alone, so it goes
        // over what the row shows.
        val saved = (answered as? Answer.Done)?.value
            ?.let { it.copy(values = held.changedBy(change).values + it.values) }
        saved?.let(writing::answered)
        val next = saved?.changedBy(now.waiting) ?: held
        swap(now.shown, next)
        now.shown = next
        if (saved != null && now.statusAlone) offers?.offer(database, held.id, change)
        if (answered is Answer.Rejected) host.update { it.copy(writeFailure = Failed(answered.kind)) }
        return saved
    }

    /** Runs [work] with the ids of [items] once nothing writes them any more. */
    private fun afterWrites(items: List<CollectionItem>, work: (List<String>) -> Unit) {
        if (items.isEmpty()) return
        writing.waits(
            host.scope.launch {
                items.forEach { writing.finished(it.id) }
                work(items.map { it.id })
            },
        )
    }

    private fun delete(ids: List<String>) {
        val current = loaded() ?: return
        // What the person only reads is not theirs to delete.
        val chosen = ids.mapNotNull(current::item)
        val own = chosen.filterNot { it.readOnly }
        if (own.size < chosen.size) host.update { it.copy(writeFailure = Failed(FailureKind.REJECTED)) }
        val refusal = when {
            own.any { it.calendarLock != null } -> LockRefusal.EVENT_LOCKED
            own.any { it.sharedRecord != null } -> LockRefusal.RECORD_LOCKED
            else -> null
        }
        val locked = refusal != null
        if (locked) host.update { it.copy(refusal = refusal) }
        val (busy, items) = own.filterNot { locked }.partition { writing.isWriting(it.id) }
        afterWrites(busy, ::delete)
        if (items.isEmpty()) return
        val gone = items.map { it.id }.toSet()
        show(current.withItems(current.items.filter { it.id !in gone }))
        start(items) {
            val deleted = mutableListOf<String>()
            try {
                for (item in items) {
                    val answered = answer { writes.delete(item.id) }
                    currentCoroutineContext().ensureActive()
                    when (answered) {
                        is Answer.Done -> deleted += item.id
                        is Answer.Rejected -> host.update { it.copy(writeFailure = Failed(answered.kind)) }
                    }
                }
            } finally {
                undo?.deleted(deleted)
            }
            // An item that was refused comes back in its place, and a tree follows the projects that lost a parent.
            change { this }
        }
    }

    /** Runs [work] as the write of every item of [items]; it is known as theirs before it can end. */
    private fun start(items: List<CollectionItem>, work: suspend () -> Unit) {
        val job = host.scope.launch(start = CoroutineStart.LAZY) { work() }
        items.forEach { writing.started(it.id, job) }
        job.start()
    }

    /** Shows [next] in place of [shown], unless a newer read replaced [shown] meanwhile. */
    private fun swap(shown: CollectionItem, next: CollectionItem) {
        val current = loaded() ?: return
        if (current.item(shown.id) == shown) show(current.replacing(mapOf(shown.id to next)))
    }
}

/** The values of the texts the person began to type over, by the id of the item. */
private fun CollectionAction.Table.SetText.typedOver(database: CollectionDatabase): Map<String, FieldValue?> =
    shown.mapNotNull { (id, text) ->
        typedValue(database, propertyKey, text).entries.firstOrNull()?.let { id to it.value }
    }.toMap()

/** The loaded item [id]: a row of the list, or a project the tree knows besides them. */
private fun CollectionLoaded.item(id: String): CollectionItem? =
    items.firstOrNull { it.id == id } ?: projects?.item(id)

/** The same answer with each item of [changed] in place of the one of its id, in the list and in the tree. */
private fun CollectionLoaded.replacing(changed: Map<String, CollectionItem>): CollectionLoaded {
    val listed = withItems(items.map { changed[it.id] ?: it })
    val context = projects ?: return listed
    return listed.withProjects(changed.values.fold(context) { all, item -> all.replacing(item) })
}

private fun CollectionItem.changedBy(changes: Map<String, FieldValue?>): CollectionItem {
    val kept = values - changes.keys
    return copy(values = kept + changes.mapNotNull { (key, value) -> value?.let { key to it } })
}
