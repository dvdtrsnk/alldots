package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.FilterTree

/**
 * Which collection a screen shows: a database, named by its canonical key or, for a database a person created, by its
 * id, and the items of it that belong. Projects, People, Companies, Events and Files are this one screen over
 * different targets.
 */
sealed interface CollectionTarget {
    val databaseKey: String?
    val databaseId: String?

    /**
     * The id of the module that owns the database, when the caller knows it before the schema is read: the row of the
     * overview that lists a database by its id carries it. A collection of an app module's database that is opened by
     * its id has no key until its schema read answers, and by then the app module may be switched off and the schema
     * no longer list the database, so this is how the screen knows which app module's switch it is to leave for.
     */
    val ownerModuleId: String? get() = null

    /** Every item of the database. */
    data class Whole(
        override val databaseKey: String?,
        override val databaseId: String?,
        override val ownerModuleId: String? = null,
    ) : CollectionTarget

    /**
     * The items whose relation [relationKey] holds the item [itemId] (the files of a project). For a project,
     * [includeSubprojects] adds the items of the projects below it; it is set only when [itemId] is a project.
     */
    data class OfItem(
        override val databaseKey: String,
        val relationKey: String,
        val itemId: String,
        val includeSubprojects: Boolean = false,
    ) : CollectionTarget {
        override val databaseId: String? get() = null
    }

    /**
     * The items a filter selects, such as the one a related collection of an item carries. [subtreeOf] is the project
     * whose subprojects' items that filter holds too, when it is such a related collection of a project.
     */
    data class Matching(
        override val databaseKey: String?,
        override val databaseId: String?,
        val filterJson: String,
        val subtreeOf: String? = null,
    ) : CollectionTarget
}

internal fun CollectionTarget.toConfig(): CollectionConfig = CollectionConfig(
    databaseKey = databaseKey,
    databaseId = databaseId,
    ownerModuleId = ownerModuleId,
    scope = when (this) {
        is CollectionTarget.Whole -> CollectionScope.Everything
        is CollectionTarget.OfItem -> CollectionScope.Related(relationKey, itemId, includeSubprojects)
        is CollectionTarget.Matching -> CollectionScope.Matching(FilterTree(filterJson))
    },
    subtreeOf = when (this) {
        is CollectionTarget.Whole -> null
        is CollectionTarget.OfItem -> itemId.takeIf { includeSubprojects }
        is CollectionTarget.Matching -> subtreeOf
    },
)
