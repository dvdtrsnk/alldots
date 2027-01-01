package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val FIRST = StoredSession("https://s.example", "first")
private val NEXT = StoredSession("https://s.example", "next")

/** The page of an item and of a note, each written for the account that was signed in when its text was made. */
@OptIn(ExperimentalCoroutinesApi::class)
class PageAuthorTest {
    private val storage = InMemorySessionStorage()
    private val tokens = mutableListOf<String?>()

    /** What the server answers a write with, and what happens on the device meanwhile. */
    private var status = HttpStatusCode.OK
    private var meanwhile: () -> Unit = {}

    /** One way the text of a page goes out: who is signed in now, and the write for an author. */
    private class Way(val author: () -> String?, val write: suspend (String?) -> RepositoryResult<PageWrite>)

    private fun TestScope.ways(kept: Boolean): Map<String, Way> {
        val engine = MockEngine { request ->
            tokens += request.headers[HttpHeaders.Authorization]
            meanwhile()
            respond("{}", status, headersOf(HttpHeaders.ETag, "\"v2\""))
        }
        val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
        val layer = if (kept) OfflineLayer(store, backgroundScope) else null
        val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
        val item = HttpCollectionWrites(api, HttpCollectionReads(api))
        val note = HttpNotePageRepository(api, HttpJournalRepository(api))
        return mapOf(
            "item, kept: $kept" to Way(item::author) { item.replacePage("p1", "Mine", "\"v1\"", "Old", it) },
            "note, kept: $kept" to Way(note::author) { note.replace("p1", "Mine", "\"v1\"", "Old", it) },
        )
    }

    @Test fun `a page is written only for the account signed in`() = runTest {
        val refused = RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        listOf(true, false).flatMap { ways(it).entries }.forEach { (name, way) ->
            tokens.clear()
            storage.save(FIRST)
            val author = way.author()
            storage.save(NEXT)
            assertEquals(refused, way.write(author), name)
            assertEquals(refused, way.write(null), name)
            assertEquals(emptyList(), tokens, name)

            assertEquals(RepositoryResult.Content(PageWrite.Saved("\"v2\"")), way.write(way.author()), name)
            assertEquals(listOf<String?>("Bearer next"), tokens, name)
        }
    }

    // The refused version would be read again and merged.
    @Test fun `a write under way sends nothing with the session that followed`() = runTest {
        status = HttpStatusCode.Conflict
        meanwhile = { storage.save(NEXT) }
        ways(kept = true).forEach { (name, way) ->
            tokens.clear()
            storage.save(FIRST)
            way.write(way.author())
            assertEquals(listOf<String?>("Bearer first"), tokens, name)
        }
    }
}
