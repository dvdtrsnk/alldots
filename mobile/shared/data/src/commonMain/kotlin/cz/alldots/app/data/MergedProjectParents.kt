package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.FilterTree
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.RelatedCollection
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant

private const val COLOR_KEY = "color"

@Suppress("ReturnCount") // Each early return is a case with nothing more to do.
internal fun resolves(itemId: String, project: SharedProject, known: Map<String, String?>): Boolean {
    var current: String? = itemId
    val visited = mutableSetOf<String>()
    while (current != null && visited.add(current)) {
        if (current == project.id || project.places[current]?.areas != null) return true
        if (current !in known) return false
        current = known[current]
    }
    return true
}

internal fun CollectionItem.parentId(): String? =
    (values[PROJECT_PARENT_KEY] as? FieldValue.Targets)?.targets?.firstOrNull()?.id

/** [found] as the target of a shared root; [roots] are the ids of the shared projects. */
internal fun parentTarget(database: CollectionDatabase, found: CollectionItem, roots: Set<String>) = RelationTarget(
    found.id,
    PROJECTS_DATABASE_KEY,
    (database.title?.let { title -> found.values[title.key] } as? FieldValue.Text)?.text.orEmpty(),
    (found.values[COLOR_KEY] as? FieldValue.Text)?.text,
    tenant = found.tenant,
    shared = found.tenant != Tenant.Personal && found.id in roots,
)

/** Whether the way up from [project] leads to [projectId], over [parentOf] a project and the [roots] shared. */
internal fun leadsTo(
    project: SharedProject,
    projectId: String,
    parentOf: Map<String, String?>,
    roots: Map<String, SharedProject>,
    theirs: Map<String, String?>,
): Boolean {
    var current = project.parentId
    val visited = mutableSetOf<String>()
    while (current != null && current != projectId && visited.add(current)) {
        val root = roots[current]
        current = parentOf[current] ?: if (root != null) root.parentId else theirs[current]
    }
    return current == projectId
}

internal fun CollectionDatabase.kindOfParent() = property(PROJECT_PARENT_KEY)?.kind

/**
 * Adds the rows of one tenant, whose filters name its copy where [inPersonal] says the person's item stands, and
 * returns the database keys it added to.
 */
internal fun MutableMap<String, RelatedCollection>.add(
    found: List<RelatedCollection>,
    schema: CollectionSchema,
    inPersonal: Map<String, String>,
): List<String> = found.mapNotNull { row ->
    val key = row.databaseKey ?: return@mapNotNull null
    val database = schema.database(key) ?: return@mapNotNull null
    val current = this[key]
    this[key] = current?.copy(count = current.count + row.count)
        ?: RelatedCollection(
            key,
            database.id,
            row.count,
            row.filter?.let { FilterTree(replacing(ApiJson.parseToJsonElement(it.json), inPersonal).toString()) },
        )
    key
}
