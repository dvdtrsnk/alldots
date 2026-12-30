package cz.alldots.app.data

import cz.alldots.app.domain.SessionUser
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class OfflineStoreTest {
    private val directory = newTestDirectory()
    private val answer = KeptAnswer(200, """{"items":[]}""", "\"v1\"")

    private fun TestScope.store(maxAnswers: Int = MAX_KEPT_ANSWERS) =
        OfflineStore(directory, StandardTestDispatcher(testScheduler), maxAnswers)

    private fun answerFile(account: String, key: String) =
        "$directory/offline/$account/answers/${keptAnswerFileName(key)}"

    private fun pageFile(account: String, itemId: String) =
        "$directory/offline/$account/pages/${keptAnswerFileName(itemId)}"

    @Test fun `a kept answer is found again by a store created anew over the same directory`() = runTest {
        store().answers.keep("a1", "k1", answer)
        assertEquals(answer, store().answers.answer("a1", "k1"))
    }

    @Test fun `a key that was never kept reads as nothing`() = runTest {
        store().answers.keep("a1", "k1", answer)
        assertNull(store().answers.answer("a1", "k2"))
    }

    @Test fun `keeping for one account removes the answers of every other`() = runTest {
        store().answers.keep("a1", "k1", answer)
        store().answers.keep("a2", "k2", answer)
        assertNull(store().answers.answer("a1", "k1"))
        assertEquals(answer, store().answers.answer("a2", "k2"))
    }

    @Test fun `the least recently kept answer goes first past the limit`() = runTest {
        val store = store(maxAnswers = 2)
        store.answers.keep("a1", "k1", answer)
        store.answers.keep("a1", "k2", answer)
        store.answers.keep("a1", "k3", answer)
        assertNull(readCacheFile(answerFile("a1", "k1")))
        val reopened = store(maxAnswers = 2)
        assertNull(reopened.answers.answer("a1", "k1"))
        assertEquals(answer, reopened.answers.answer("a1", "k2"))
        assertEquals(answer, reopened.answers.answer("a1", "k3"))
    }

    @Test fun `keeping a key again moves it to the front`() = runTest {
        val store = store(maxAnswers = 2)
        store.answers.keep("a1", "k1", answer)
        store.answers.keep("a1", "k2", answer)
        store.answers.keep("a1", "k1", answer)
        store.answers.keep("a1", "k3", answer)
        val reopened = store(maxAnswers = 2)
        assertEquals(answer, reopened.answers.answer("a1", "k1"))
        assertNull(reopened.answers.answer("a1", "k2"))
    }

    @Test fun `an answer too long to keep leaves the one kept before`() = runTest {
        store().answers.keep("a1", "k1", answer)
        val long = KeptAnswer(200, "x".repeat(MAX_KEPT_ANSWER_BYTES + 1), null)
        store().answers.keep("a1", "k1", long)
        assertEquals(answer, store().answers.answer("a1", "k1"))
    }

    @Test fun `an answer of exactly the limit is kept`() = runTest {
        val limit = KeptAnswer(200, "x".repeat(MAX_KEPT_ANSWER_BYTES), null)
        store().answers.keep("a1", "k1", limit)
        assertEquals(limit, store().answers.answer("a1", "k1"))
    }

    @Test fun `a long text of few characters but many bytes is not kept`() = runTest {
        // Each of these characters takes three bytes of UTF-8, so the text is over the limit with a third of the length.
        val wide = KeptAnswer(200, "€".repeat(MAX_KEPT_ANSWER_BYTES / 3 + 1), null)
        store().answers.keep("a1", "k1", wide)
        assertNull(store().answers.answer("a1", "k1"))
    }

    @Test fun `a file that cannot be decoded reads as nothing and is deleted`() = runTest {
        store().answers.keep("a1", "k1", answer)
        writeCacheFile(answerFile("a1", "k1"), "not json")
        assertNull(store().answers.answer("a1", "k1"))
        assertNull(readCacheFile(answerFile("a1", "k1")))
    }

    @Test fun `a file of another key reads as nothing and is deleted`() = runTest {
        store().answers.keep("a1", "k1", answer)
        val other = readCacheFile(answerFile("a1", "k1"))?.replace("\"k1\"", "\"k9\"")
        writeCacheFile(answerFile("a1", "k1"), checkNotNull(other))
        assertNull(store().answers.answer("a1", "k1"))
        assertNull(readCacheFile(answerFile("a1", "k1")))
    }

    @Test fun `a file of another version reads as nothing`() = runTest {
        store().answers.keep("a1", "k1", answer)
        val older = readCacheFile(answerFile("a1", "k1"))?.replace("\"version\":1", "\"version\":0")
        writeCacheFile(answerFile("a1", "k1"), checkNotNull(older))
        assertNull(store().answers.answer("a1", "k1"))
    }

    @Test fun `a text written over a page that moved since it was read is not kept where the page was`() = runTest {
        val store = store()
        store.pages.keep("a1", KeptPage("p1", "base", "e1", "one"))
        val read = checkNotNull(store.pages.page("a1", "p1", null))
        store.moves.moved("p1", null, SPACE_A)
        store.move("a1", "p1", null, SPACE_A)

        val left = PagePlace(null, "p1", null, null, read)
        assertNull(store.pages.keepWritten("a1", read.copy(local = "one two"), "one two", left))

        assertNull(store.pages.page("a1", "p1", null))
        val there = checkNotNull(store.pages.page("a1", "p1", SPACE_A))
        assertEquals("one", there.local)
        val place = PagePlace(null, "p1", null, SPACE_A, there)
        val sent = store.pages.keepWritten("a1", there.copy(local = "one two"), "one two", place)
        assertEquals("one two", sent?.held)
    }

    @Test fun `a text written over a page that took in another text since it was read is not kept over it`() = runTest {
        val store = store()
        store.pages.keep("a1", KeptPage("p1", "base", "e1", null, SPACE_A))
        store.pages.keep("a1", KeptPage("p1", "base", "e1", "base\n\nbrought"))
        val read = checkNotNull(store.pages.page("a1", "p1", SPACE_A))
        store.move("a1", "p1", null, SPACE_A)

        val place = PagePlace(null, "p1", null, SPACE_A, read)
        assertNull(store.pages.keepWritten("a1", read.copy(local = "typed"), "typed", place))

        assertEquals("base\n\nbrought", store.pages.page("a1", "p1", SPACE_A)?.local)
    }

    @Test fun `a text written under an id the device made is not kept there once the server's id is known`() = runTest {
        val store = store()
        val create = ApiRequest(HttpMethod.Post, "/api/databases/d1/items", body = """{"properties":{"name":"T"}}""")
        val write = QueuedWrite.of("w1", create, "made", "2026-11-23T10:00:00Z")
        store.queue.append("a1", write)
        store.pages.keep("a1", KeptPage("made", null, null, "one"))
        val read = store.pages.gathered("a1", "made", null)
        store.queue.complete("a1", write, "p1")

        val page = checkNotNull(read.page)
        assertNull(store.pages.keepWritten("a1", page.copy(local = "one two"), "one two", read))

        assertEquals("one", store.pages.gathered("a1", "made", null).page?.local)
        assertNull(store.pages.page("a1", "made", null))
    }

    @Test fun `a file of another account reads as nothing`() = runTest {
        store().answers.keep("a1", "k1", answer)
        val foreign = readCacheFile(answerFile("a1", "k1"))?.replace("\"account\":\"a1\"", "\"account\":\"a2\"")
        writeCacheFile(answerFile("a1", "k1"), checkNotNull(foreign))
        assertNull(store().answers.answer("a1", "k1"))
    }

    @Test fun `an answer file the index does not name is deleted once the index is read`() = runTest {
        store().answers.keep("a1", "k1", answer)
        writeCacheFile("$directory/offline/a1/answers/orphan.json", "{}")
        store().answers.keep("a1", "k2", answer)
        assertNull(readCacheFile("$directory/offline/a1/answers/orphan.json"))
        assertEquals(answer, store().answers.answer("a1", "k1"))
    }

    @Test fun `forget removes the kept answer`() = runTest {
        val store = store()
        store.answers.keep("a1", "k1", answer)
        store.answers.forget("a1", "k1")
        assertNull(store.answers.answer("a1", "k1"))
        assertNull(store().answers.answer("a1", "k1"))
    }

    @Test fun `clear removes everything and the ended account keeps nothing afterwards`() = runTest {
        val store = store()
        store.answers.keep("a1", "k1", answer)
        store.clear()
        assertTrue(listCacheDirectory("$directory/offline").isEmpty())
        store.answers.keep("a1", "k1", answer)
        assertNull(store.answers.answer("a1", "k1"))
        assertTrue(listCacheDirectory("$directory/offline").isEmpty())
    }

    @Test fun `clearing the answers removes those of every account and leaves the rest and the keeping`() = runTest {
        val store = store()
        val write = QueuedWrite(id = "w1", method = "PATCH", path = "/api/items/i1", queuedAt = "2026-12-10T10:00:00Z")
        store.answers.keep("a1", "k1", answer)
        store.answers.keep("a1", "k2", answer)
        store.people.keep("a1", person)
        store.pages.keep("a1", KeptPage("p1", base = "base", etag = "\"v1\"", local = "waiting"))
        store.queue.append("a1", write)
        // The answers of another account are removed too; one the store has not touched in this run is only on disk.
        writeCacheFile(
            answerFile("a2", "k1"),
            checkNotNull(readCacheFile(answerFile("a1", "k1"))).replace("\"account\":\"a1\"", "\"account\":\"a2\""),
        )

        store.clearAnswers()

        assertNull(store.answers.answer("a1", "k1"))
        assertNull(store().answers.answer("a1", "k2"))
        assertTrue(listCacheDirectory("$directory/offline/a1/answers").isEmpty())
        assertTrue(listCacheDirectory("$directory/offline/a2/answers").isEmpty())
        assertEquals(person, store().people.person("a1"))
        assertEquals(listOf("waiting"), store().pages.waiting("a1").map { it.second })
        assertEquals(listOf(write), store().queue.state("a1")?.writes)
    }

    @Test fun `clearing the answers removes the pages without a local text of every account and keeps the others`() =
        runTest {
            val store = store()
            val waiting = KeptPage("p1", base = "base", etag = "\"v1\"", local = "waiting")
            store.pages.keep("a1", waiting)
            store.pages.keep("a1", KeptPage("p2", base = "served", etag = "\"v2\"", local = null))
            // A page of another account is removed too; one the store has not touched in this run is only on disk.
            val served = checkNotNull(readCacheFile(pageFile("a1", "p2")))
            writeCacheFile(pageFile("a2", "p2"), served.replace("\"account\":\"a1\"", "\"account\":\"a2\""))

            store.clearAnswers()

            assertNull(readCacheFile(pageFile("a1", "p2")))
            assertNull(readCacheFile(pageFile("a2", "p2")))
            assertNull(store().pages.page("a1", "p2", null))
            assertEquals(waiting.copy(order = 1), store().pages.page("a1", "p1", null))
        }

    @Test fun `a page read from the server that went out before the answers were cleared is not kept`() = runTest {
        val store = store()
        val before = store.answersClearedNow()
        store.clearAnswers()

        store.pages.keep("a1", KeptPage("p1", base = "served", etag = "\"v1\"", local = null), before)
        assertNull(store().pages.page("a1", "p1", null))

        val page = KeptPage("p1", base = "served", etag = "\"v1\"", local = null)
        store.pages.keep("a1", page, store.answersClearedNow())
        assertEquals(page.copy(order = 1), store().pages.page("a1", "p1", null))
    }

    @Test fun `a base of the server comes after every copy of its page and a text leaves the order`() = runTest {
        val store = store()
        suspend fun order(space: String?) = store.pages.page("a1", "p1", space)?.order

        store.pages.keep("a1", KeptPage("p1", "one", "e1", null))
        store.pages.keep("a1", KeptPage("p1", "two", "e2", null, SPACE_A))
        store.pages.keep("a1", KeptPage("p2", "other", "e1", null, SPACE_B))
        assertEquals(listOf<Long?>(1, 2), listOf(order(null), order(SPACE_A)))

        val typed = checkNotNull(store.pages.page("a1", "p1", null)).copy(local = "one more")
        store.pages.keep("a1", typed)
        assertEquals(1, order(null))
        store.pages.took("a1", typed.copy(etag = "e3"), SentText("one more", "one more", "one")) {}
        assertEquals(KeptPage("p1", "one more", "e3", null, null, order = 3), store.pages.page("a1", "p1", null))
        store.pages.relocate("a1", listOf("p1"), null, SPACE_B)
        assertEquals(3, order(SPACE_B))
    }

    @Test fun `moved copies that cannot be joined on the disk are deleted unless one holds a text`() = runTest {
        val left = KeptPage("p1", "newer", "e2", null, SPACE_A)
        val there = KeptPage("p1", "older", "e1", null)
        val rows = listOf(left to there, left.copy(local = "typed") to there, left to there.copy(local = "typed"))
        for ((from, to) in rows) {
            val store = store()
            store.pages.keep("a1", to)
            store.pages.keep("a1", from)
            suspend fun kept() = listOf(SPACE_A, null).map { store.pages.page("a1", "p1", it) }
            val before = kept()
            val disk = "$directory/offline/a1/pages"
            val files = listCacheDirectory(disk).associateWith { checkNotNull(readCacheFile("$disk/$it")) }
            fun repair() {
                deleteCachePath(disk)
                files.forEach { (name, text) -> writeCacheFile("$disk/$name", text) }
            }
            var changes = 0
            store.beforeFileChange = {
                when (++changes) {
                    // A file in place of the directory: the joined page has nowhere to go.
                    1 -> {
                        deleteCachePath(disk)
                        writeCacheFile(disk, "")
                    }
                    2 -> repair()
                }
            }

            store.pages.relocate("a1", listOf("p1"), SPACE_A, null)

            store.beforeFileChange = {}
            if (from.local == null && to.local == null) {
                assertEquals(3, changes)
                assertEquals(listOf<KeptPage?>(null, null), kept())
            } else {
                assertEquals(1, changes)
                repair()
                assertEquals(before, kept())
            }
        }
    }

    @Test fun `after the answers were cleared the account keeps answers again`() = runTest {
        val store = store()
        store.answers.keep("a1", "k1", answer)
        store.clearAnswers()
        store.answers.keep("a1", "k2", answer)
        assertEquals(answer, store.answers.answer("a1", "k2"))
        assertEquals(answer, store().answers.answer("a1", "k2"))
        assertNull(store().answers.answer("a1", "k1"))
    }

    @Test fun `an answer whose request went out before the answers were cleared is not kept`() = runTest {
        val store = store()
        val before = store.answersClearedNow()
        store.clearAnswers()

        store.answers.keep("a1", "k1", answer, before)
        assertNull(store.answers.answer("a1", "k1"))
        assertNull(store().answers.answer("a1", "k1"))

        store.answers.keep("a1", "k1", answer, store.answersClearedNow())
        assertEquals(answer, store.answers.answer("a1", "k1"))
        assertEquals(answer, store().answers.answer("a1", "k1"))
    }

    @Test fun `the databases an app module owns are those the catalog pages kept give its key as their owner`() =
        runTest {
            val store = store()
            val catalog = ApiRequest(HttpMethod.Get, "/api/databases", listOf("limit" to "200"))
            val next = ApiRequest(HttpMethod.Get, "/api/databases", listOf("limit" to "200", "cursor" to "c1"))
            store.answers.keep(
                "a1",
                catalog.key(),
                KeptAnswer(
                    200,
                    """{"databases":[{"id":"d1","key":"books","ownerModuleId":"books"},
                        {"id":"d2","ownerModuleId":"people"},{"id":"d3"}],"nextCursor":"c1"}""",
                    null,
                ),
            )
            store.answers.keep(
                "a1",
                next.key(),
                KeptAnswer(200, """{"databases":[{"id":"d4","key":"recipes","ownerModuleId":"recipes"}]}""", null),
            )
            // An answer that is no catalog read, and a catalog read that cannot be decoded, name no database.
            val overview = ApiRequest(HttpMethod.Get, "/api/overview")
            val named = """{"databases":[{"id":"d5","key":"movies","ownerModuleId":"movies"}]}"""
            store.answers.keep("a1", overview.key(), KeptAnswer(200, named, null))
            store.answers.keep("a1", "[\"GET\",\"/api/databases\",[],null]", KeptAnswer(200, "not json", null))

            val owned = OwnedDatabases(setOf("d1", "d4"), setOf("books", "recipes"))
            assertEquals(owned, store().appModules.ownedDatabases("a1"))
            assertEquals(OwnedDatabases(), store().appModules.ownedDatabases("a2"))
        }

    @Test fun `clearing the answers of a store that kept nothing is no failure`() = runTest {
        store().clearAnswers()
        assertTrue(listCacheDirectory("$directory/offline").isEmpty())
    }

    @Test fun `after a clear another account keeps its answers`() = runTest {
        val store = store()
        store.answers.keep("a1", "k1", answer)
        store.clear()
        store.answers.keep("a2", "k1", answer)
        assertEquals(answer, store.answers.answer("a2", "k1"))
    }
    private val person = SessionUser("u1", "a@b.cz", "cs", "member", "Alena")

    @Test fun `a kept person is found again by a store created anew`() = runTest {
        store().people.keep("a1", person)
        assertEquals(person, store().people.person("a1"))
        assertNull(store().people.person("a2"))
    }

    @Test fun `keeping a person removes the answers of every other account`() = runTest {
        store().answers.keep("a1", "k1", answer)
        store().people.keep("a2", person)
        assertNull(store().answers.answer("a1", "k1"))
    }

    @Test fun `a kept person of another account reads as nothing and is deleted`() = runTest {
        store().people.keep("a1", person)
        val path = "$directory/offline/a1/session.json"
        writeCacheFile(path, checkNotNull(readCacheFile(path)).replace("\"account\":\"a1\"", "\"account\":\"a9\""))
        assertNull(store().people.person("a1"))
        assertNull(readCacheFile(path))
    }

    @Test fun `a kept person that cannot be decoded reads as nothing`() = runTest {
        store().people.keep("a1", person)
        writeCacheFile("$directory/offline/a1/session.json", "[]")
        assertNull(store().people.person("a1"))
    }

    @Test fun `clear removes the kept person`() = runTest {
        val store = store()
        store.people.keep("a1", person)
        store.clear()
        assertNull(store().people.person("a1"))
    }
}
