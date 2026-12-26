package cz.alldots.app.data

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
        val roots = projects.associateBy { it.id }
        val named = item.targets().filter { it.tenant != Tenant.Personal }
        val titles = titlesOf(named)
        val values = item.values.mapValues { (key, value) ->
            if (value !is FieldValue.Targets) {
                value
            } else {
                // A shared root's parent is a project of the person; every other target of a space is of that space.
                val above = key == PROJECT_PARENT_KEY && item.id in roots
                FieldValue.Targets(
                    value.targets.mapNotNull { describe(it, roots, titles) }.map { target ->
                        val here = !above && target.databaseKey == PROJECTS_DATABASE_KEY &&
                            target.tenant == Tenant.Personal
                        if (here && item.tenant != Tenant.Personal) target.copy(tenant = item.tenant) else target
                    },
                )
            }
        }
        return item.copy(values = values)
    }

    private fun describe(
        target: RelationTarget,
        roots: Map<String, SharedProject>,
        titles: Map<String, String?>,
    ): RelationTarget? {
        val root = roots[target.id].takeIf { target.databaseKey == PROJECTS_DATABASE_KEY }
        val titled = if (target.id in titles) titles[target.id]?.let { target.copy(title = it) } else target
        return if (root == null) titled else titled?.copy(tenant = Tenant.Space(root.space.id), shared = true)
    }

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

private fun textOf(element: JsonElement): String? =
    (decodeValue(PropertyKind.TEXT, element) as? FieldValue.Text)?.text
