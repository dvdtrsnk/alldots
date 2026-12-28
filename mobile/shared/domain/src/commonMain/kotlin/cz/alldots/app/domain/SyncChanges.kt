package cz.alldots.app.domain

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * Data a screen shows that the server reports as changed when it changes outside this window. [MAIL_THREADS] is a
 * change of a mail thread's row in the thread lists. [ITEMS] is a change of any item, link or page outside the mail
 * databases, of an Inbox card or of the overview's counts: the screens that follow the writes of their window
 * ([ItemChanges]) follow it too. [APPROVALS] is a request of Semp that began to wait for a decision or got one.
 */
enum class SyncTopic { CALENDAR, INVITATIONS, MAIL_ACCOUNTS, MAIL_THREADS, ITEMS, APPROVALS }

/**
 * The change bus of the sync socket: one revision per [Tenant] and [SyncTopic], raised when the server reports a change
 * of that data, whoever made it (another device, Semp, a background sync). A screen that shows the data of a tenant
 * reloads when the revision of its topic in that tenant moves, and not when another tenant's does; a screen of every
 * space follows [changesOfSpaces].
 */
@OptIn(ExperimentalAtomicApi::class)
class SyncChanges {
    private val tenants = AtomicReference<Map<Tenant, Map<SyncTopic, MutableStateFlow<Int>>>>(emptyMap())

    /**
     * Emits once after each raise of [topic] in [tenant] that follows the start of the collection. Raises that come
     * faster than the collector reads them arrive as one, so a burst of changes costs one reload.
     */
    fun changes(topic: SyncTopic, tenant: Tenant = Tenant.Personal): Flow<Unit> =
        revisions(tenant).getValue(topic).drop(1).map { }

    /**
     * Emits once after each raise of [topic] in any space that follows the start of the collection, for a screen that
     * shows the data of every space the person is in, whichever they are when it reads.
     */
    fun changesOfSpaces(topic: SyncTopic): Flow<Unit> = spaceRevisions.getValue(topic).drop(1).map { }

    fun raise(topics: Set<SyncTopic>, tenant: Tenant = Tenant.Personal) {
        val revisions = revisions(tenant)
        topics.forEach { topic -> revisions.getValue(topic).update { it + 1 } }
        if (tenant is Tenant.Space) topics.forEach { topic -> spaceRevisions.getValue(topic).update { it + 1 } }
    }

    private val spaceRevisions: Map<SyncTopic, MutableStateFlow<Int>> =
        SyncTopic.entries.associateWith { MutableStateFlow(0) }

    private fun revisions(tenant: Tenant): Map<SyncTopic, MutableStateFlow<Int>> {
        while (true) {
            val current = tenants.load()
            current[tenant]?.let { return it }
            val created = SyncTopic.entries.associateWith { MutableStateFlow(0) }
            if (tenants.compareAndSet(current, current + (tenant to created))) return created
        }
    }
}
