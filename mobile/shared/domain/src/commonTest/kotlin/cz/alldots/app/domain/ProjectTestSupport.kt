package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

/** The Projects database as the server describes it once projects nest: with `parent` and the `systemActive` marker. */
val nestedProjectsDatabase = CollectionDatabase(
    id = "db-projects",
    key = PROJECTS_DATABASE_KEY,
    name = "Projects",
    icon = null,
    color = null,
    searchPlaceholder = null,
    properties = listOf(
        CollectionProperty("id-name", "name", "Name", PropertyKind.TITLE, emptyList(), null, false, false),
        CollectionProperty(
            "id-status", "status", "Status", PropertyKind.SELECT,
            listOf(
                PropertyOption("inProgress", "In progress", null),
                PropertyOption("done", "Done", null),
                PropertyOption("archived", "Archived", null),
            ),
            null, false, true,
        ),
        CollectionProperty("id-color", "color", "Color", PropertyKind.TEXT, emptyList(), null, false, false),
        CollectionProperty(
            "id-parent", "parent", "Parent", PropertyKind.RELATION, emptyList(), "db-projects", false, true,
        ),
        CollectionProperty("id-sys", "systemActive", "System", PropertyKind.CHECKBOX, emptyList(), null, true, false),
    ),
    quickFilters = emptyList(),
    defaultSort = SortSpec(null, "createdAt", true),
    dateLabels = null,
    collectionFilter = null,
    pickerFilter = null,
)

/** A project item with the values the tree reads; [parent] is the id of its parent, [system] marks `systemActive`. */
fun treeItem(
    id: String,
    title: String = id,
    parent: String? = null,
    status: String = "inProgress",
    system: Boolean? = null,
    version: String = "v-$id",
): CollectionItem = CollectionItem(
    id = id,
    databaseId = "db-projects",
    values = buildMap {
        put("name", FieldValue.Text(title))
        put("status", FieldValue.Choices(listOf(status)))
        parent?.let {
            put("parent", FieldValue.Targets(listOf(RelationTarget(it, PROJECTS_DATABASE_KEY, "of $it", null))))
        }
        system?.let { put("systemActive", FieldValue.Flag(it)) }
    },
    origins = emptyMap(),
    createdAt = "2026-12-01",
    version = version,
)

fun node(id: String, parent: String? = null, closed: Boolean = false, system: Boolean = false) =
    ProjectNode(id, "Name $id", parent, closed = closed, system = system)

/** A [CollectionWrites] that records the writes the project use cases make and answers them from [onMove]/[onUpdate]. */
class RecordingWrites(
    var onMove: () -> RepositoryResult<ProjectMoveOutcome> = { RepositoryResult.Content(ProjectMoveOutcome.Moved) },
    var onUpdate: (String) -> RepositoryResult<CollectionItem> = { RepositoryResult.Content(treeItem(it)) },
) : CollectionWrites {
    val moves = mutableListOf<Pair<String, String?>>()
    val movedOver = mutableListOf<ShownTarget?>()
    val updates = mutableListOf<Triple<String, String, Map<String, FieldValue?>>>()

    override suspend fun moveProject(
        projectId: String,
        parentId: String?,
        over: ShownTarget?,
    ): RepositoryResult<ProjectMoveOutcome> {
        moves += projectId to parentId
        movedOver += over
        return onMove()
    }

    override suspend fun update(
        database: CollectionDatabase,
        itemId: String,
        version: String,
        changes: Map<String, FieldValue?>,
        over: Map<String, FieldValue?>?,
    ): RepositoryResult<CollectionItem> {
        updates += Triple(itemId, version, changes)
        return onUpdate(itemId)
    }

    override suspend fun create(
        database: CollectionDatabase,
        title: String,
        relation: Pair<String, String>?,
    ) = notAsked()
    override suspend fun setRelation(itemId: String, propertyKey: String, targetId: String?, over: ShownTarget?) =
        notAsked()
    override suspend fun link(itemId: String, propertyKey: String, targetId: String) = notAsked()
    override suspend fun unlinkEdge(itemId: String, propertyKey: String, targetId: String) = notAsked()
    override suspend fun unlinkValue(itemId: String, propertyKey: String) = notAsked()
    override suspend fun relinkValue(itemId: String, propertyKey: String) = notAsked()
    override suspend fun delete(itemId: String) = notAsked()
    override fun author(): String? = notAsked()
    override suspend fun replacePage(itemId: String, markdown: String, etag: String, base: String, author: String?) =
        notAsked()
    override suspend fun upload(filename: String, mimeType: String, bytes: ByteArray, attachTo: Pair<String, String>?) =
        notAsked()
    override suspend fun addOption(property: CollectionProperty, label: String) = notAsked()
    override suspend fun updateOption(
        property: CollectionProperty,
        key: String,
        label: String?,
        color: String?,
        icon: String?,
    ) = notAsked()
    override suspend fun removeOption(property: CollectionProperty, key: String) = notAsked()

    private fun notAsked(): Nothing = error("not asked")
}

fun failure(kind: FailureKind = FailureKind.UNAVAILABLE) = RepositoryResult.Failure(kind)
