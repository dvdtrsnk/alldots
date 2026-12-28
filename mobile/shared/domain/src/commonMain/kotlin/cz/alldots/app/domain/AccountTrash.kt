package cz.alldots.app.domain

import cz.alldots.app.core.AccountRestoreStatus
import cz.alldots.app.core.FailureKind

/**
 * An item the person deleted that can still be restored. [databaseKey] and [databaseName] say what it was;
 * [daysLeft] is the number of calendar days until it is deleted for good.
 */
data class AccountTrashItem(
    val id: String,
    val title: String,
    val databaseKey: String?,
    val databaseName: String,
    val deletedAt: String,
    val daysLeft: Int,
    /** The tenant that holds the item. */
    val tenant: Tenant = Tenant.Personal,
    /** The name of the shared project of an item of a space. */
    val projectName: String? = null,
)

/** A deleted database that can be restored with all its items; [daysLeft] is `null` while it has no deadline. */
data class AccountTrashDatabase(
    val id: String,
    val name: String,
    val itemCount: Int,
    val archivedAt: String,
    val daysLeft: Int?,
    val tenant: Tenant = Tenant.Personal,
    val projectName: String? = null,
)

/** A page of the trash: [totalCount] is every item, [nextCursor] is `null` on the last page. */
data class AccountTrashPage(
    val items: List<AccountTrashItem>,
    val totalCount: Int,
    val nextCursor: String?,
    /** The names of the shared projects whose deleted things could not be read. */
    val unavailableProjects: List<String> = emptyList(),
)

/** [failure] says why the request of a `FAILED` id got no answer. */
data class AccountRestoreResult(val id: String, val status: AccountRestoreStatus, val failure: FailureKind? = null)

interface AccountTrashRepository {
    /** This repository for one screen: what it remembers of its reads is that screen's alone. */
    fun forScreen(): AccountTrashRepository = this

    /** The names of the shared projects whose last read failed. */
    val unavailableProjects: List<String> get() = emptyList()

    /** How many deleted items the shared projects hold; one that cannot be read adds nothing. */
    suspend fun sharedCount(): Int = 0

    suspend fun items(cursor: String?): RepositoryResult<AccountTrashPage>

    suspend fun databases(): RepositoryResult<List<AccountTrashDatabase>>

    /** Restores the items and the databases with the given ids in one request. */
    suspend fun restore(itemIds: List<String>, databaseIds: List<String>): RepositoryResult<List<AccountRestoreResult>>
}
