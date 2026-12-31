package cz.alldots.app.data

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private val ID_IN_TEXT = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

/**
 * Deletes from the device what it keeps of the health records shown in the space [space] when the server says that
 * [gone] may name one of them: every kept answer that names a record, a file or a subpage of one, and their kept page
 * texts. Which items those are, the kept answers say (`sharedRecord`). All of them go at once, as an answer does not
 * say which record a file or subpage is of. A page with a text the server does not hold stays: a record of a shared
 * project is read-only and has none, so such a page is one the person wrote that the text of a record only links.
 * Answers whether anything was deleted.
 */
internal suspend fun OfflineStore.purgeRecords(account: String, space: String, gone: MailGone): Boolean {
    val records = answersOf(account, space).flatMapTo(mutableSetOf()) { (_, body) -> recordIdsIn(body) }
    val named = (gone as? MailGone.Named)?.let { it.ids + it.items.map { item -> item.second } }
    if (records.isEmpty() || (named != null && named.none { it in records })) return false
    // A subpage that was only ever opened is named by the text of the page that links it.
    val linked = records.flatMap { id -> linkedFrom(account, id, space) }
    withContext(NonCancellable) {
        purge(account, space, records)
        using(account, keeping = false) { (records + linked).forEach { pages.deleteUnwritten(account, it, space) } }
    }
    return true
}

/** The ids the kept page of [itemId] and the pages it links name. */
private suspend fun OfflineStore.linkedFrom(account: String, itemId: String, space: String): Set<String> {
    val found = mutableSetOf<String>()
    val waiting = ArrayDeque(listOf(itemId))
    while (waiting.isNotEmpty()) {
        val page = pages.page(account, waiting.removeFirst(), space) ?: continue
        val text = page.document().markdown
        ID_IN_TEXT.findAll(text).map { it.value }.filter { it != itemId && found.add(it) }.forEach(waiting::add)
    }
    return found
}

/** The ids of the health records the kept answer [body] shows, and of what names them as the record itself. */
internal fun recordIdsIn(body: String): Set<String> {
    val found = mutableSetOf<String>()
    fun walk(element: JsonElement) {
        when (element) {
            is JsonArray -> element.forEach(::walk)
            is JsonObject -> {
                if (element["sharedRecord"] is JsonObject) {
                    listOfNotNull(element.text("id"), element.text("itemId")).forEach(found::add)
                }
                element.values.forEach(::walk)
            }
            is JsonPrimitive -> Unit
        }
    }
    parseJsonObject(body)?.let(::walk)
    return found
}

private val ITEM_READ = Regex("/api/items/([^/]+)(?:/(?:page|related))?")

/** What a `404` of the request of [key] says is gone of a space: an item, which may be a health record's. */
internal fun itemGoneByNotFound(key: String): Pair<String, MailGone>? {
    val id = requestPathOf(key)?.let(ITEM_READ::matchEntire)?.groupValues?.get(1)
    return requestSpaceOf(key)?.takeIf { id != null }?.let { it to MailGone.Named(setOf(id.orEmpty())) }
}
