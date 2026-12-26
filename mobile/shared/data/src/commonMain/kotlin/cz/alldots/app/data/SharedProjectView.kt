package cz.alldots.app.data

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant

/**
 * A project of a space as the person knows it: its areas are the person's own places of it, its root stands below the
 * project of theirs the place names, and it says which tenant it is of. Every project read from a space goes through
 * this before anything else sees it.
 */
internal class SharedProjectView(private val project: SharedProject) {
    /**
     * [item], a project of this space decoded by the person's own projects database. [parentOf] names the parent of a
     * project inside the space, and [parent] is the project of the person the root stands below, `null` when it is not
     * among them.
     */
    fun of(item: CollectionItem, parentOf: (String) -> String?, parent: RelationTarget?): CollectionItem {
        val root = item.id == project.id
        val areas = project.areasOf(item.id, parentOf)
        var values = item.values - WorkKeys.TAGS
        if (areas.isNotEmpty()) values = values + (WorkKeys.TAGS to FieldValue.Choices(areas))
        if (root) {
            values = values - PROJECT_PARENT_KEY
            if (parent != null) values = values + (PROJECT_PARENT_KEY to FieldValue.Targets(listOf(parent)))
        }
        return item.copy(
            values = values,
            origins = item.origins - WorkKeys.TAGS,
            tenant = Tenant.Space(project.space.id),
            shared = root,
            readOnly = project.space.role == SpaceRole.VIEWER,
        )
    }
}

/**
 * [this], the schema of a space, with the `tags` of its projects replaced by those of [own], the person's own, id and
 * options included, so that an area is one of theirs wherever it is shown.
 */
internal fun CollectionSchema.withAreasOf(own: CollectionSchema): CollectionSchema {
    val tags = own.database(PROJECTS_DATABASE_KEY)?.property(WorkKeys.TAGS) ?: return this
    return copy(
        databases = databases.map { database ->
            if (database.key == PROJECTS_DATABASE_KEY) database.withProperty(tags) else database
        },
    )
}

private fun CollectionDatabase.withProperty(replacement: CollectionProperty): CollectionDatabase =
    copy(properties = properties.map { if (it.key == replacement.key) replacement else it })
