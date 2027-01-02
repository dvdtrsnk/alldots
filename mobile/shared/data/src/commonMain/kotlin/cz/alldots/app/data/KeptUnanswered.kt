package cz.alldots.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

private const val UNANSWERED = "unanswered"

/**
 * The [KeptPage.unanswered] texts, each in `<account>/unanswered/` under the name of its page's file. The releases up
 * to v0.2.2 take a page file with a field they do not know for damaged and delete it, so the text is not in that one.
 *
 * A text counts only beside a local text and the version it was sent against. It is written after its page and deleted
 * after it. An app that ends between the two leaves no text, one that does not count, or the one before of the same
 * version, which still counts: the save of the newer one did not go out yet. Every call is made with the store's lock
 * held.
 */
internal class KeptUnanswered(
    private val store: OfflineStore,
    private val writeFile: (path: String, text: String) -> Boolean = store::write,
) {
    /**
     * Writes the unanswered text of [page], which is in the file [name], over the one before. That one is deleted when
     * the page has none or the new one cannot be written, as it is not the text that was sent last.
     */
    fun write(account: String, name: String, page: KeptPage) {
        if (page.unanswered == null) return delete(account, name)
        val file = UnansweredFile(OFFLINE_FILE_VERSION, account, page.itemId, page.space, page.etag, page.unanswered)
        val text = store.json.encodeToString(UnansweredFile.serializer(), file)
        if (!writeFile(path(account, name), text)) delete(account, name)
    }

    /** The unanswered text of [page], as its file [name] holds it. */
    fun textOf(account: String, name: String, page: KeptPage): String? {
        val kept = if (page.local == null) null else readCacheFile(path(account, name))
        val file = kept?.let(::decoded)
        val isOfPage = file?.version == OFFLINE_FILE_VERSION && file.account == account &&
            file.itemId == page.itemId && file.space == page.space && file.etag == page.etag
        return file?.text.takeIf { isOfPage }
    }

    fun delete(account: String, name: String) {
        val path = path(account, name)
        if (readCacheFile(path) != null) store.delete(path)
    }

    /** Deletes every text whose page's file begins with [prefix], also one whose page an older release deleted. */
    fun deleteAll(account: String, prefix: String) {
        listCacheDirectory("${store.root}/$account/$UNANSWERED").filter { it.startsWith(prefix) }
            .forEach { store.delete(path(account, it)) }
    }

    private fun path(account: String, name: String) = "${store.root}/$account/$UNANSWERED/$name"

    private fun decoded(text: String): UnansweredFile? = try {
        store.json.decodeFromString(UnansweredFile.serializer(), text)
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

@Serializable
private data class UnansweredFile(
    val version: Int,
    val account: String,
    val itemId: String,
    val space: String? = null,
    val etag: String? = null,
    val text: String,
)
