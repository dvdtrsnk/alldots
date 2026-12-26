package cz.alldots.app.presentation

import cz.alldots.app.core.LockRefusal
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

private const val PROJECTS_RELATION = "projects"

internal class CollectionRecordContext(
    val config: CollectionConfig,
    val own: Tenant,
    val tenants: ItemTenants,
    val copies: SharedCopiesRepository?,
    val bringing: BringCopyFlow?,
)

internal class CollectionRecordFlow(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    private val context: CollectionRecordContext,
    private val loaded: () -> CollectionLoaded?,
    private val query: () -> Unit,
) {
    val projectId: String? get() = context.config.relationFor()?.takeIf { it.first == PROJECTS_RELATION }?.second

    fun followRefusals(space: SpaceAccess) {
        host.scope.launch {
            space.recordRefusals.drop(1).collect {
                host.update { it.copy(refusal = LockRefusal.RECORD_LOCKED) }
                query()
            }
        }
    }

    fun open(id: String) {
        val current = loaded()
        val item = current?.items?.firstOrNull { it.id == id } ?: current?.projects?.item(id)
        val tenant = item?.tenant ?: context.tenants.of(id, context.own)
        val key = current?.opened?.database?.key
        val source = context.copies
        if (source == null || item?.sharedRecord?.mine != true) {
            return host.emit(CollectionEffect.OpenItem(id, key, tenant.spaceId))
        }
        host.scope.launch {
            val original = source.originalRecord(id)
            ensureActive()
            val opened = original?.let { CollectionEffect.OpenItem(it, key) }
            host.emit(opened ?: CollectionEffect.OpenItem(id, key, tenant.spaceId))
        }
    }

    fun createsOwnRecord(action: CollectionAction.Write): Boolean {
        val asking = context.bringing
        val source = context.copies
        val spaceId = context.own.spaceId
        val projectId = projectId
        val named = (action as? CollectionAction.Write.Create)?.takeIf { host.state.header?.key == HEALTH_RECORDS }
        if (asking == null || source == null || spaceId == null) return false
        return if (projectId == null || named == null) {
            false
        } else {
            val title = named.title.trim()
            if (title.isNotEmpty() && !host.state.creating) createOwnRecord(asking, source, spaceId, projectId, title)
            true
        }
    }

    private fun createOwnRecord(
        asking: BringCopyFlow,
        source: SharedCopiesRepository,
        spaceId: String,
        projectId: String,
        title: String,
    ) {
        host.update { it.copy(creating = true, writeFailure = null) }
        host.scope.launch {
            val created = answer { source.createRecord(title) }
            ensureActive()
            when (created) {
                is Answer.Rejected -> {
                    host.update { it.copy(creating = false, writeFailure = Failed(created.kind)) }
                    host.emit(CollectionEffect.CreateRefused)
                }
                is Answer.Done -> {
                    host.update { it.copy(creating = false) }
                    val id = created.value.id
                    asking.ask(
                        BringRequest(
                            itemId = id,
                            name = title,
                            kind = BringKind.HEALTH_RECORD,
                            spaceId = spaceId,
                            projectId = projectId,
                            onlyForMe = { source.linkOwn(spaceId, projectId, HEALTH_RECORDS, id) },
                            finished = { host.emit(CollectionEffect.OpenItem(id, HEALTH_RECORDS)) },
                        ),
                    )
                }
            }
        }
    }
}
