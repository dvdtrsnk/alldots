package cz.alldots.app.presentation

import cz.alldots.app.domain.ItemDetail
import cz.alldots.app.domain.ReturnedPagesRepository
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private val DATABASES_WITH_RETURNED_PAGES = setOf("people", "companies")

/**
 * The pages ended sharings left at a person or company of the person's own, read again with every read of the item.
 * [repository] is `null` where there are none, as on an item of a shared project. Without an answer the list is empty
 * and no failure is told.
 */
internal class ItemReturnedPagesFlow(
    private val host: FlowHost<ItemState, ItemEffect>,
    private val repository: ReturnedPagesRepository?,
    private val itemId: String,
) {
    private var job: Job? = null

    fun load(loaded: ItemDetail) {
        val source = repository ?: return
        val own = loaded.item.tenant == Tenant.Personal && loaded.database.key in DATABASES_WITH_RETURNED_PAGES
        if (!own) return
        cancel()
        job = host.scope.launch {
            val read = answer { source.returnedPages(itemId) }
            ensureActive()
            host.update { it.copy(returnedPages = (read as? Answer.Done)?.value.orEmpty()) }
        }
    }

    fun cancel() {
        job?.cancel()
    }

    fun open(id: String) {
        val page = host.state.returnedPages.firstOrNull { it.id == id } ?: return
        host.emit(ItemEffect.OpenPage(page.id, page.title))
    }
}
