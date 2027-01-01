package cz.alldots.app.domain

/**
 * The reading half of the generic item API of the server: the schema, queries over any database, one item with its
 * values, links and relations, its page and its blobs. Every method answers an expected failure as a value.
 */
@Suppress("TooManyFunctions") // The reads of the generic item API.
interface CollectionReads {
    /** The databases and their properties; the answer is kept until [refreshSchema] asks for it again. */
    suspend fun schema(): RepositoryResult<CollectionSchema>

    suspend fun refreshSchema(): RepositoryResult<CollectionSchema>

    /**
     * [database] with the options the reads noted for it since [schema] answered, of the items of other tenants. It
     * asks the server for nothing.
     */
    val withNotedOptions: (CollectionDatabase) -> CollectionDatabase get() = { it }

    suspend fun query(database: CollectionDatabase, query: CollectionQuery): RepositoryResult<CollectionPage>

    /**
     * The relation a new item of [database] in a list of [scope] is linked by, as the property's key and the item's id;
     * `null` for a list of everything and for one whose filter names no relation a creation may set.
     */
    fun relationOfNew(database: CollectionDatabase, scope: CollectionScope): Pair<String, String>? =
        (scope as? CollectionScope.Related)?.let { it.propertyKey to it.itemId }

    /** The choices of each property in [propertyKeys] under [query]'s filter, each facet ignoring its own selection. */
    suspend fun facets(
        database: CollectionDatabase,
        query: CollectionQuery,
        propertyKeys: List<String>,
    ): RepositoryResult<List<FacetResult>>

    /**
     * One item with its relations, value links and derived values. [expand] names the relation properties whose
     * targets come back (at most five).
     */
    suspend fun item(itemId: String, expand: List<String>): RepositoryResult<CollectionItem>

    /**
     * The collections connected to the item, in the order the item's database declares. For a project,
     * [includeSubprojects] counts and selects what is tied to the project or to any project below it; `false` is the
     * project's own items. It changes nothing for any other item.
     */
    suspend fun related(itemId: String, includeSubprojects: Boolean): RepositoryResult<List<RelatedCollection>>

    /** [related], with the shared projects whose part of it is missing. */
    suspend fun relatedAnswer(itemId: String, includeSubprojects: Boolean): RepositoryResult<RelatedAnswer> =
        related(itemId, includeSubprojects).map { RelatedAnswer(it) }

    /** What deleting the item would reach; it changes nothing. */
    suspend fun deleteImpact(itemId: String): RepositoryResult<DeleteImpact>

    suspend fun page(itemId: String): RepositoryResult<PageContent>

    suspend fun blob(blobId: String): RepositoryResult<BlobContent>
}

/**
 * The writing half of the generic item API, with the choices of a property that the items' values pick from; each
 * method answers an expected failure as a value.
 */
@Suppress("TooManyFunctions") // Each write of an item is a function.
interface CollectionWrites : PropertyWrites, ProjectTreeWrites {
    /** Creates an item with its title and, optionally, one relation (a file of a project). */
    suspend fun create(
        database: CollectionDatabase,
        title: String,
        relation: Pair<String, String>?,
    ): RepositoryResult<CollectionItem>

    /**
     * Writes the given values; a `null` value clears the property. [version] is the item's `version`. [over] holds what
     * the person saw of the properties written, by key, passed when the item was read again since: in a space the
     * change is refused when another member wrote one of them.
     */
    suspend fun update(
        database: CollectionDatabase,
        itemId: String,
        version: String,
        changes: Map<String, FieldValue?>,
        over: Map<String, FieldValue?>? = null,
    ): RepositoryResult<CollectionItem>

    /**
     * Makes [targetId] the one target of a single-valued relation, or clears it with `null`. A relation that holds
     * several targets refuses it as `REJECTED`; [link] adds to those. [over] is the target the person saw: in a space
     * the change is refused when another member picked a different one.
     */
    suspend fun setRelation(
        itemId: String,
        propertyKey: String,
        targetId: String?,
        over: ShownTarget? = null,
    ): RepositoryResult<Unit>

    /** Adds an edge from the item to [targetId] on the relation; an edge that exists is left as it is. */
    suspend fun link(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit>

    suspend fun unlinkEdge(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit>

    /** Ends the link that makes the property follow its source; the value stays as the item's own. */
    suspend fun unlinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit>

    /** Makes the property follow its source again. */
    suspend fun relinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit>

    suspend fun delete(itemId: String): RepositoryResult<Unit>

    /** Whether a written page is kept on the device until the server holds it, merged with what changed elsewhere. */
    val keepsPages: Boolean get() = false

    /**
     * Names the account signed in now, `null` when nobody is: what is written later for the person who wrote it is
     * handed over with this name. Signing in again gives another name, also to the same person.
     */
    fun author(): String?

    /**
     * Writes the item's page [markdown], made from the Markdown [base] read at the version [etag], which goes to the
     * server as it was read. Without [keepsPages] a page that is at another version answers [PageWrite.Conflict].
     * A text of another [author] than the account signed in once its turn comes is neither sent nor kept, and fails.
     */
    suspend fun replacePage(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        author: String? = author(),
    ): RepositoryResult<PageWrite>

    /** Uploads a file into the Files collection, optionally attached to an item through one of its relations. */
    suspend fun upload(
        filename: String,
        mimeType: String,
        bytes: ByteArray,
        attachTo: Pair<String, String>?,
    ): RepositoryResult<CollectionItem>
}

/** The writes of a property's own choices; each method answers an expected failure as a value. */
interface PropertyWrites {
    /** Adds a choice with [label] to a select or multi-select [property]; the server makes its key. */
    suspend fun addOption(property: CollectionProperty, label: String): RepositoryResult<PropertyOption>

    /**
     * Writes a new [label], a new [color] (`#RRGGBB`), a new [icon] (an SF Symbol name or an emoji) or any of them of
     * the choice [key] of [property]; a `null` leaves that part as it is, and the key itself never changes.
     */
    suspend fun updateOption(
        property: CollectionProperty,
        key: String,
        label: String?,
        color: String?,
        icon: String?,
    ): RepositoryResult<PropertyOption>

    /** Removes the choice [key] of [property], and with it the key from the value of every item that holds it. */
    suspend fun removeOption(property: CollectionProperty, key: String): RepositoryResult<Unit>
}
