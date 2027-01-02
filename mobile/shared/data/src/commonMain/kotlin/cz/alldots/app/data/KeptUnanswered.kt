package cz.alldots.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

private const val UNANSWERED = "unanswered"

/**
 * The [KeptPage.unanswered] texts, each in `<account>/unanswered/` under the name of its page's file. The releases up
 * to v0.2.2 take a page file with a field they do not know for damaged and delete it, so the text is not in that one.
 *
 * A text counts only beside a local text and the version it was sent against. It is written after its page and deleted
 * after it, so an app that ends between the two leaves one that does not count, or none. Every call is made with the
 * store's lock held.
 */
internal class KeptUnanswered(private val store: OfflineStore) {
    /** Writes the unanswered text of [page], which is in the file [name], or deletes the one before when it has none. */
    fun write(account: String, name: String, page: KeptPage) {
        if (page.unanswered == null) return delete(account, name)
        val file = UnansweredFile(OFFLINE_FILE_VERSION, account, page.itemId, page.space, page.etag, page.unanswered)
        store.write(path(account, name), store.json.encodeToString(UnansweredFile.serializer(), file))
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
