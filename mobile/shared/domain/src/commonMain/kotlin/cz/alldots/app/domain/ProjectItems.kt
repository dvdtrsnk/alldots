package cz.alldots.app.domain

/** The canonical key of the Projects database and of the properties of a project the tree reads. */
const val PROJECTS_DATABASE_KEY = "projects"
const val PROJECT_PARENT_KEY = "parent"
const val PROJECT_STATUS_KEY = "status"
private const val PROJECT_COLOR_KEY = "color"
private const val PROJECT_SYSTEM_KEY = "systemActive"

/** The statuses of a project that is over: it is neither offered to tie work to nor counted as active. */
val CLOSED_PROJECT_STATUSES: Set<String> = setOf("done", "archived")

/** Whether [this] is the Projects database, with the relation a project is nested by. */
val CollectionDatabase.nestsProjects: Boolean
    get() = key == PROJECTS_DATABASE_KEY && property(PROJECT_PARENT_KEY)?.kind == PropertyKind.RELATION

/** The values of a shared project that are the person's own, so one who only reads it still writes them. */
private val PLACE_KEYS = setOf("tags", "pinned")

/**
 * Whether [this] is a project of a shared one the person only reads that still takes [key] from them: their area,
 * their pin and, at its root, its parent.
 */
fun CollectionItem.takesFromViewer(database: CollectionDatabase, key: String): Boolean =
    readOnly && database.nestsProjects && (key in PLACE_KEYS || (key == PROJECT_PARENT_KEY && shared))

/** Whether the person may put this project elsewhere: the parent of a shared root is theirs even where they read. */
val CollectionItem.takesNewParent: Boolean
    get() = !readOnly || shared

/**
 * The project this item of [database] is, as the tree reads it: its parent is the one target of its `parent` relation
 * (a trashed or missing parent comes back as none), it is closed when its status is done or archived, and it is a
 * system project when it carries `systemActive`, set or not, as the server's guard reads it.
 */
fun CollectionItem.toProjectNode(database: CollectionDatabase): ProjectNode = ProjectNode(
    id = id,
    title = (database.title?.let { values[it.key] } as? FieldValue.Text)?.text.orEmpty(),
    parentId = (values[PROJECT_PARENT_KEY] as? FieldValue.Targets)?.targets?.firstOrNull()?.id,
    color = (values[PROJECT_COLOR_KEY] as? FieldValue.Text)?.text,
    closed = (values[PROJECT_STATUS_KEY] as? FieldValue.Choices)?.keys?.any { it in CLOSED_PROJECT_STATUSES } == true,
    system = PROJECT_SYSTEM_KEY in values,
    tenant = tenant,
    shared = shared,
    readOnly = readOnly,
)

/**
 * This project item with [parent] as its one parent, or with none for `null`: what the server holds once a move to
 * [parent] has been written.
 */
fun CollectionItem.nestedUnder(parent: ProjectNode?): CollectionItem = copy(
    values = if (parent == null) {
        values - PROJECT_PARENT_KEY
    } else {
        values + (
            PROJECT_PARENT_KEY to
                FieldValue.Targets(listOf(RelationTarget(parent.id, PROJECTS_DATABASE_KEY, parent.title, parent.color)))
            )
    },
)

/** Every live project of the Projects database, as items (with their versions) and as the tree they form. */
class ProjectContext(
    val database: CollectionDatabase,
    val items: List<CollectionItem>,
    val unavailableProjects: List<String> = emptyList(),
) {
    val tree: ProjectTree = ProjectTree.of(items.map { it.toProjectNode(database) })

    fun item(id: String): CollectionItem? = items.firstOrNull { it.id == id }

    /** The same projects with [item] in place of the one of its id. */
    fun replacing(item: CollectionItem): ProjectContext =
        ProjectContext(database, items.map { if (it.id == item.id) item else it }, unavailableProjects)
}

/** Reads every project of [database] with its `parent`, in [sort] order, for the tree. */
class LoadProjectContext(private val reads: CollectionReads) {
    private val all = QueryAllItems(reads)

    suspend operator fun invoke(
        database: CollectionDatabase,
        sort: List<SortSpec> = emptyList(),
    ): RepositoryResult<ProjectContext> =
        all.whole(database, CollectionQuery(sort = sort, expand = listOf(PROJECT_PARENT_KEY))).map { read ->
            ProjectContext(database, read.items, read.unavailableProjects)
        }
}
