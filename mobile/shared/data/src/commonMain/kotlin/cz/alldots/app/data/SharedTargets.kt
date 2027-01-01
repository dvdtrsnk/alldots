package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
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
 * Names the targets the personal tenant answers by their space alone, on the person's own items: each gets the database
 * its relation points to and a name, from the shared project of that id, else from a project the answer on copies names,
 * else from its title in its own space. One without a name is left out. Nothing is done without a shared project.
 */
internal class SharedTargets(private val shared: SharedContent) {
    /**
     * [items] of [database] with their targets named; titles are read side by side, each target once. The answer on
     * copies is asked for where [askCopies], or where a database that holds copies has a target that is no shared root;
     * else the one already read is taken.
     */
    suspend fun named(
        database: CollectionDatabase,
        items: List<CollectionItem>,
        projects: List<SharedProject>,
        askCopies: Boolean = false,
    ): List<CollectionItem> {
        val personal = items.filter { it.tenant == Tenant.Personal }
        val nameless = personal.flatMap { it.nameless() }.distinctBy { it.target.id }
        if (projects.isEmpty() || nameless.isEmpty()) return items
        val roots = projects.associateBy { it.id }
        val ask = askCopies || database.key in COPIED_DATABASES && nameless.any { it.target.id !in roots }
        val copies = if (ask) shared.copies.copies(anew = false) else shared.copies.kept()
        val copied = copies.copies.flatMap { it.projects }.associateBy { it.id }
        val known = nameless.mapNotNull { (_, target) ->
            val name = roots[target.id]?.name ?: copied[target.id]?.name ?: return@mapNotNull null
            val color = copied[target.id]?.color
            target.id to target.copy(databaseKey = PROJECTS_DATABASE_KEY, title = name, color = color)
        }.toMap()
        val names = known + readInSpaces(database, nameless.filter { it.target.id !in known })
        return items.map { item ->
            if (item.tenant != Tenant.Personal) return@map item
            item.mapTargets { _, targets ->
                targets.mapNotNull { target ->
                    if (target.isNameless()) names[target.id]?.takeIf { it.title.isNotBlank() } else target
                }
            }
        }
    }

    /** The targets of [asked] whose titles their spaces answer, by id. */
    @Suppress("ReturnCount") // Each early return is a case with nothing to read.
    private suspend fun readInSpaces(database: CollectionDatabase, asked: List<Nameless>): Map<String, RelationTarget> {
        if (asked.isEmpty()) return emptyMap()
        val schema = (shared.personalReads.schema() as? RepositoryResult.Content)?.value ?: return emptyMap()
        // A database the person made has no key, so it is found by its id.
        val own = database.key?.let(schema::database) ?: schema.databaseById(database.id) ?: return emptyMap()
        val pointed = asked.mapNotNull { (relation, target) ->
            val to = own.property(relation)?.targetDatabaseId?.let(schema::databaseById) ?: return@mapNotNull null
            target to to
        }
        val answers = shared.reads.send(
            pointed.map { (target, _) ->
                TenantRequest(target.tenant, HttpMethod.Get, "/api/items/${target.id.encodeURLPathPart()}")
            },
        )
        return pointed.zip(answers).mapNotNull { (pair, answer) ->
            val (target, to) = pair
            val item = (answer.decode<CollectionItemDto>() as? RepositoryResult.Content)?.value
            val title = to.title?.let { item?.properties?.get(it.key) }?.let(::textOf) ?: return@mapNotNull null
            target.id to target.copy(databaseKey = to.key, title = title)
        }.toMap()
    }

    /** A target of the relation [relation] that names no database, so it is known by its space alone. */
    private data class Nameless(val relation: String, val target: RelationTarget)

    private fun RelationTarget.isNameless(): Boolean = tenant != Tenant.Personal && databaseKey == null

    private fun CollectionItem.nameless(): List<Nameless> = values.flatMap { (relation, value) ->
        (value as? FieldValue.Targets)?.targets.orEmpty().filter { it.isNameless() }.map { Nameless(relation, it) }
    }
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
