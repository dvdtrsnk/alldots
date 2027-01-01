package cz.alldots.app.presentation

import cz.alldots.app.core.SharedRecord
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.CopyPreview
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant

val S1_TENANT = Tenant.Space("s1")

const val HEALTH_DB = "db-health"

private fun relation(key: String, target: String) =
    CollectionProperty("id-$key", key, key, PropertyKind.RELATION, emptyList(), target, false, true)

private val title = CollectionProperty("id-name", "name", "Name", PropertyKind.TITLE, emptyList(), null, false, false)

val healthDb = CollectionDatabase(
    id = HEALTH_DB,
    key = "healthRecords",
    name = "Health",
    icon = null,
    color = null,
    searchPlaceholder = null,
    properties = listOf(
        title,
        CollectionProperty("id-note", "note", "Note", PropertyKind.LONG_TEXT, emptyList(), null, false, true),
        relation("projects", PROJECTS),
        relation("tasks", TASKS_DB),
    ),
    quickFilters = emptyList(),
    defaultSort = SortSpec("name", null, descending = false),
    dateLabels = null,
    collectionFilter = null,
    pickerFilter = null,
)

private val projectsWithRecords =
    projectsDb.copy(properties = projectsDb.properties + relation("healthRecords", HEALTH_DB))

val recordSchema = CollectionSchema("2026-12-01", listOf(projectsWithRecords, peopleDb, healthDb, tasksDb))

fun item(
    id: String,
    database: String,
    name: String,
    tenant: Tenant = S1_TENANT,
    values: Map<String, FieldValue> = emptyMap(),
    record: SharedRecord? = null,
) = CollectionItem(
    id,
    database,
    mapOf<String, FieldValue>("name" to FieldValue.Text(name)) + values,
    emptyMap(),
    "2026-12-01",
    "v-$id",
    tenant = tenant,
    sharedRecord = record,
)

fun targets(vararg targets: RelationTarget) = FieldValue.Targets(targets.toList())

fun target(id: String, databaseKey: String, name: String, tenant: Tenant = S1_TENANT) =
    RelationTarget(id, databaseKey, name, null, tenant = tenant)

/** A scripted [SharedCopiesRepository]; [calls] holds what was asked of the server. */
class FakeSharedCopies : SharedCopiesRepository {
    var ownAnswer: Map<String, List<RelationTarget>> = mapOf(
        "people" to listOf(target("p-own", "people", "Jana", Tenant.Personal)),
        "healthRecords" to listOf(target("h-own", "healthRecords", "Allergy", Tenant.Personal)),
    )
    var ownFailure: cz.alldots.app.core.FailureKind? = null
    var previewAnswer: RepositoryResult<CopyPreview> = RepositoryResult.Content(CopyPreview(true, 2, 0))
    var bringAnswer: RepositoryResult<ItemAddress> = RepositoryResult.Content(ItemAddress("copy", S1_TENANT))
    var takeOutAnswer: RepositoryResult<Unit> = RepositoryResult.Content(Unit)
    var original: String? = null
    var shownIn: Set<String>? = emptySet()
    val calls = mutableListOf<String>()
    val searches = mutableListOf<String>()

    /** Requests recorded by [asked] that returned; preview and creation do not use [asked]. */
    val answered = mutableListOf<String>()

    /** What calls that use [asked] wait for before being answered. */
    var beforeAnswer: suspend (String) -> Unit = {}
    private var records = 0

    private suspend fun asked(call: String) {
        calls += call
        beforeAnswer(call)
        answered += call
    }

    override suspend fun own(
        spaceId: String,
        databaseKey: String,
        search: String,
    ): RepositoryResult<List<RelationTarget>> {
        heldBack()?.let { return it }
        beforeAnswer("own:$databaseKey")
        searches += search
        return ownFailure?.let { RepositoryResult.Failure(it) }
            ?: RepositoryResult.Content(ownAnswer[databaseKey].orEmpty().filter { it.title.contains(search, true) })
    }

    override suspend fun preview(projectId: String, itemId: String): RepositoryResult<CopyPreview> {
        heldBack()?.let { return it }
        calls += "preview:$projectId:$itemId"
        return previewAnswer
    }

    override suspend fun bring(projectId: String, itemId: String): RepositoryResult<ItemAddress> {
        heldBack()?.let { return it }
        asked("bring:$projectId:$itemId")
        return bringAnswer
    }

    override suspend fun linkOwn(
        spaceId: String,
        itemId: String,
        propertyKey: String,
        targetId: String,
    ): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        asked("linkOwn:$itemId:$propertyKey:$targetId")
        return RepositoryResult.Content(Unit)
    }

    /** What the server refuses the next new record with. */
    var createRefusal: cz.alldots.app.core.FailureKind? = null

    override suspend fun createRecord(title: String): RepositoryResult<CollectionItem> {
        heldBack()?.let { return it }
        calls += "createRecord:$title"
        return createRefusal?.let { RepositoryResult.Failure(it) } ?: RepositoryResult.Content(newRecord(title))
    }

    private fun newRecord(title: String): CollectionItem {
        records += 1
        val id = if (records == 1) "h-new" else "h-new$records"
        return item(id, HEALTH_DB, title, Tenant.Personal)
    }

    override suspend fun originalRecord(copyId: String): String? = original

    override suspend fun spacesShowing(originalId: String): Set<String>? = shownIn

    override suspend fun takeOut(
        item: ItemAddress,
        spaceId: String,
        propertyKey: String,
        targetId: String,
        recordId: String,
    ): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        asked("takeOut:$spaceId:${item.itemId}:$propertyKey:$targetId:$recordId")
        return takeOutAnswer
    }
}

/** The screens of a person with [role] in the space `s1`, whose root project `p-shared` is shared. */
class BringFixture(role: SpaceRole = SpaceRole.EDITOR) {
    val reads = FakeCollections().apply { schemaAnswer = { RepositoryResult.Content(recordSchema) } }
    val work = FakeWork()
    val copies = FakeSharedCopies()
    val access = SpaceAccess { role }
    val tenants = ItemTenants()
    private val moves = FakeItemMoves()

    init {
        SharedProjectsFixture(work)
    }

    fun choices(own: Tenant = S1_TENANT) = ProjectChoices(own, work.catalog, moves, copies)

    fun serve(vararg items: CollectionItem) {
        reads.itemAnswer = { id -> RepositoryResult.Content(items.first { it.id == id }) }
    }

    fun factory(own: Tenant = S1_TENANT) = CollectionViewModelFactory(
        reads,
        reads,
        access = access.takeIf { own == S1_TENANT },
        tenants = tenants,
        own = own,
        choices = choices(own),
    )
}
