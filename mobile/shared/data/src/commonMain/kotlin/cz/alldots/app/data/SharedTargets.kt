package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.json.JsonElement

/**
 * What the targets of an item's relations say of other tenants: a shared project says so, and a target the server
 * names by its space alone gets the title that space has for it; one the space no longer has is left out. [database]
 * gives the schema a tenant's title is read by.
 */
internal class SharedTargets(private val reads: TenantReads, private val schema: CollectionSchema) {
    suspend fun of(item: CollectionItem, projects: List<SharedProject>): CollectionItem {
        val titles = titlesOf(item.targets().filter { it.tenant != Tenant.Personal })
        return item
            .mapTargets { _, targets -> targets.mapNotNull { titled(it, titles) } }
            .withSharedProjects(projects)
    }

    private fun titled(target: RelationTarget, titles: Map<String, String?>): RelationTarget? =
        if (target.id in titles) titles[target.id]?.let { target.copy(title = it) } else target

    /** The title of each of [targets] in its own tenant; `null` for one the tenant has no more. */
    private suspend fun titlesOf(targets: List<RelationTarget>): Map<String, String?> {
        val asked = targets.distinctBy { it.id }
        val answers = reads.send(
            asked.map { TenantRequest(it.tenant, HttpMethod.Get, "/api/items/${it.id.encodeURLPathPart()}") },
        )
        return buildMap {
            asked.zip(answers).forEach { (target, answer) ->
                val failure = answer as? ApiResponse.Failure
                if (failure?.status == AuthenticatedApi.NOT_FOUND_STATUS) {
                    put(target.id, null)
                } else {
                    val dto = (answer.decode<CollectionItemDto>() as? RepositoryResult.Content)?.value
                    val title = dto?.let { item ->
                        val database = schema.database(target.databaseKey.orEmpty())
                        database?.title?.let { item.properties[it.key] }?.let(::textOf)
                    }
                    if (title != null) put(target.id, title)
                }
            }
        }
    }

    private fun CollectionItem.targets(): List<RelationTarget> =
        values.values.filterIsInstance<FieldValue.Targets>().flatMap { it.targets }
}

/**
 * What an item's targets say of other tenants without asking anything: a shared project carries its mark and the tenant
 * of its space, and another project of the space the item is of names that tenant.
 */
internal fun CollectionItem.withSharedProjects(projects: List<SharedProject>): CollectionItem {
    val roots = projects.associateBy { it.id }
    return mapTargets { key, targets ->
        // A shared root's parent is a project of the person; every other target of a space is of that space.
        val above = key == PROJECT_PARENT_KEY && id in roots
        targets.map { target ->
            val project = target.databaseKey == PROJECTS_DATABASE_KEY
            val root = roots[target.id].takeIf { project }
            when {
                root != null -> target.copy(tenant = Tenant.Space(root.space.id), shared = true)
                project && !above && target.tenant == Tenant.Personal -> target.copy(tenant = tenant)
                else -> target
            }
        }
    }
}

/**
 * This item of the person's own with the projects its copies are linked to among its projects, after its own and each
 * once; those of a space that is not among [projects] are left out.
 */
internal fun CollectionItem.withProjectsOfCopies(copies: CopyList, projects: List<SharedProject>): CollectionItem {
    val spaces = projects.mapTo(mutableSetOf()) { it.space.id }
    val added = copies.projectsOf(id).filter { it.tenant.spaceId in spaces }
    if (added.isEmpty()) return this
    val own = (values[ITEM_PROJECTS_KEY] as? FieldValue.Targets)?.targets.orEmpty()
    val known = own.mapTo(mutableSetOf()) { it.id }
    return copy(values = values + (ITEM_PROJECTS_KEY to FieldValue.Targets(own + added.filter { it.id !in known })))
}

/**
 * [items] of [database] read with [expand], those of the person's own with the projects of their copies, marked. The
 * copies are those last read, which a list and the related read of a page ask anew.
 */
internal suspend fun SharedContent.withCopyProjects(
    database: CollectionDatabase,
    items: List<CollectionItem>,
    expand: List<String>,
    projects: List<SharedProject>,
): List<CollectionItem> {
    val shows = projects.isNotEmpty() && database.key in COPIED_DATABASES && ITEM_PROJECTS_KEY in expand
    if (!shows || items.none { it.tenant == Tenant.Personal }) return items
    val copies = copies.copies(anew = false)
    return items.map {
        if (it.tenant != Tenant.Personal) it
        else it.withProjectsOfCopies(copies, projects).withSharedProjects(projects)
    }
}

private fun CollectionItem.mapTargets(
    change: (key: String, targets: List<RelationTarget>) -> List<RelationTarget>,
): CollectionItem = copy(
    values = values.mapValues { (key, value) ->
        if (value is FieldValue.Targets) FieldValue.Targets(change(key, value.targets)) else value
    },
)

private fun textOf(element: JsonElement): String? =
    (decodeValue(PropertyKind.TEXT, element) as? FieldValue.Text)?.text
