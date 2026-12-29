package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.CopyPreview
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HttpSharedCopiesRepositoryTest {
    private val server = ScriptedTenants().apply {
        projects = listOf(Shared("s1", "root"))
        add(MINE, Scripted("ada", "people", mapOf("name" to "Ada")), Scripted("bob", "people", mapOf("name" to "Bob")))
        add(MINE, Scripted("house", "projects", mapOf("name" to "House")))
        add("s1", Scripted("f1", "files", mapOf("name" to "Plan")))
    }

    private val repository = HttpSharedCopiesRepository(
        api = server::apiOf,
        reads = { HttpCollectionReads(server.apiOf(it)) },
        writes = server.shared::writesOf,
        copies = server.shared.copies,
        tenants = server.shared.tenants,
    )

    private fun <T> RepositoryResult<T>.value(): T = (this as RepositoryResult.Content<T>).value

    private suspend fun own() = repository.own("s1", "people", "").value().map { it.id }

    @Test fun `what is copied to the space already is not offered as the person's own`() = runTest {
        server.copies = listOf(Triple("s1", "ada", "ada-copy"))

        assertEquals(listOf("bob"), own())
    }

    @Test fun `all pages are searched before already copied people are removed`() = runTest {
        val people = (1..35).map { Scripted("p$it", "people", mapOf("name" to "Person $it")) }
        server.add(MINE, *people.toTypedArray())
        server.copies = people.take(25).map { Triple("s1", it.id, "copy-${it.id}") }

        val result = repository.own("s1", "people", "").value()

        assertTrue(result.any { it.id == "p35" })
        assertTrue(result.none { it.id == "p1" })
    }

    @Test fun `a preview asks with a dry run and a copy that was brought is remembered in its space`() = runTest {
        assertEquals(CopyPreview(true, 2, 1), repository.preview("root", "bob").value())
        assertTrue("dryRun" in server.bodies.last().second)
        assertEquals(listOf("ada", "bob"), own())

        val made = repository.bring("root", "bob").value()

        assertEquals(ItemAddress("made", Tenant.Space("s1")), made)
        assertEquals(Tenant.Space("s1"), server.shared.tenants.of("made", Tenant.Personal))
        assertEquals(setOf("s1"), server.shared.copies.copies(anew = false).of("bob").keys)
    }

    @Test fun `the person's own link is written by the inverse relation at their item`() = runTest {
        repository.linkOwn("s1", "f1", "projects", "house").value()

        assertTrue("$MINE PUT /api/items/house/relations/files/f1" in server.requests, "${server.requests}")
    }

    @Test fun `a failed read of the own link is told as it failed and not as not found`() = runTest {
        listOf("s1 GET /api/schema", "$MINE GET /api/schema", "s1 GET /api/items/f1").forEach { broken ->
            server.failingRequests.clear()
            server.failingRequests += broken

            val answer = repository.linkOwn("s1", "f1", "projects", "house")

            assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), answer, broken)
        }
    }

    @Test fun `a take out is sent to the tenant of the item it was asked at`() = runTest {
        repository.takeOut(ItemAddress("f1", Tenant.Space("s1")), "s1", "projects", "root", "f1").value()
        repository.takeOut(ItemAddress("ada", Tenant.Personal), "s1", "projects", "root", "ada").value()

        assertEquals(
            listOf(
                "s1 DELETE /api/items/f1/relations/projects/root",
                "$MINE DELETE /api/items/ada/relations/projects/root",
            ),
            server.requests.filter { " DELETE " in it },
        )
    }
    @Test fun `taking out purges the copy only after the server accepts the relation removal`() = runTest {
        for (personal in listOf(false, true)) {
            for (fails in listOf(false, true)) {
                val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
                val layer = OfflineLayer(store, backgroundScope)
                val server = ScriptedTenants(layer).apply {
                    copies = listOf(Triple("s1", "original", "copy"))
                    if (fails) failingRequests += "DELETE /api/items/"
                }
                val repository = HttpSharedCopiesRepository(
                    api = server::apiOf, reads = { HttpCollectionReads(server.apiOf(it)) },
                    writes = server.shared::writesOf, copies = server.shared.copies, tenants = server.shared.tenants,
                )
                val account = accountKey(StoredSession("https://s.example", "tok"))
                val key = ApiRequest(HttpMethod.Get, "/api/items/copy", space = "s1").key()
                store.answers.keep(account, key, KeptAnswer(200, """{"id":"copy","sharedRecord":{}}""", null))
                val item = if (personal) ItemAddress("original", Tenant.Personal)
                else ItemAddress("copy", Tenant.Space("s1"))

                val result = repository.takeOut(item, "s1", "projects", "root", item.itemId)

                if (fails) {
                    assertTrue(result is RepositoryResult.Failure)
                    assertNotNull(store.answers.answer(account, key))
                } else {
                    assertTrue(result is RepositoryResult.Content)
                    assertNull(store.answers.answer(account, key))
                }
            }
        }
    }

    @Test fun `a take out forgets the project of the copy once the server has removed it`() = runTest {
        for (fails in listOf(false, true)) {
            val server = ScriptedTenants().apply {
                copies = listOf(Triple("s1", "original", "copy"))
                copyProjects["copy"] = listOf("root")
                if (fails) failingRequests += "DELETE /api/items/"
            }
            val repository = HttpSharedCopiesRepository(
                api = server::apiOf, reads = { HttpCollectionReads(server.apiOf(it)) },
                writes = server.shared::writesOf, copies = server.shared.copies, tenants = server.shared.tenants,
            )
            server.shared.copies.copies(anew = true)

            repository.takeOut(ItemAddress("original", Tenant.Personal), "s1", "projects", "root", "original")

            val linked = server.shared.copies.copies(anew = false).linkedTo("original", "root").map { it.copyId }
            assertEquals(if (fails) listOf("copy") else emptyList(), linked, "fails=$fails")
        }
    }

    @Test fun `a first read of the copies asked before a take out is not kept`() = runTest {
        server.copies = listOf(Triple("s1", "original", "copy"))
        server.copyProjects["copy"] = listOf("root")
        val asked = CompletableDeferred<Unit>()
        val answer = CompletableDeferred<Unit>()
        server.beforeAnswer = {
            if (it == "$MINE GET /api/shared-projects/copies" && asked.complete(Unit)) answer.await()
        }
        val first = async { server.shared.copies.copies(anew = true) }
        asked.await()

        repository.takeOut(ItemAddress("copy", Tenant.Space("s1")), "s1", "projects", "root", "copy")
        answer.complete(Unit)
        first.await()
        // The answer held back was the old one; what the server says from here on has the link removed.
        server.copyProjects.remove("copy")

        assertEquals(emptyList(), server.shared.copies.copies(anew = false).linkedTo("original", "root"))
    }

    @Test fun `a take out that is offline fails without queuing a write`() = runTest {
        server.unreachable = true
        val result = repository.takeOut(ItemAddress("f1", Tenant.Space("s1")), "s1", "projects", "root", "f1")
        assertTrue(result is RepositoryResult.Failure)
        assertTrue(server.requests.none { " DELETE " in it })
    }
    @OptIn(ExperimentalAtomicApi::class)
    @Test fun `original record and spaces are read from copies`() = runTest {
        server.shared.states.of(Tenant.Personal).copies.store(
            KeptCopies(CopyList(listOf(CopyDto("s1", "original", "copy", HEALTH_RECORD_KIND)))),
        )
        assertEquals("original", repository.originalRecord("copy"))
        assertNull(repository.originalRecord("other"))
        server.copies = listOf(Triple("s1", "original", "copy"), Triple("s2", "original", "other"))
        assertEquals(setOf("s1", "s2"), repository.spacesShowing("original"))
        server.failingRequests += "$MINE GET /api/shared-projects/copies"
        assertNull(repository.spacesShowing("original"))
    }

    @Test fun `current copies never uses a kept answer when the server is offline`() = runTest {
        val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
        val layer = OfflineLayer(store, backgroundScope)
        val server = ScriptedTenants(layer)
        val account = accountKey(StoredSession("https://s.example", "tok"))
        val path = "/api/shared-projects/copies"
        val key = ApiRequest(HttpMethod.Get, path).key()
        store.answers.keep(account, key, KeptAnswer(200, """{"copies":[]}""", null))
        layer.observed(UNANSWERED)
        server.unreachable = true
        assertTrue(server.api.send(HttpMethod.Get, path) is ApiResponse.Success)
        assertNull(server.shared.copies.current())
    }

    @Test fun `creating a record requires its database and learns its personal tenant`() = runTest {
        val reads = HttpCollectionReads(server.apiOf(Tenant.Personal))
        val item = reads.item("ada", emptyList()).value()
        var created = 0
        val writes = object : CollectionWrites by server.shared.writesOf(Tenant.Personal) {
            override suspend fun create(
                database: CollectionDatabase,
                title: String,
                relation: Pair<String, String>?,
            ): RepositoryResult<CollectionItem> {
                created += 1
                assertEquals("healthRecords", database.key)
                assertEquals("Record", title)
                return RepositoryResult.Content(item)
            }
        }
        fun repo(source: CollectionReads) = HttpSharedCopiesRepository(
            api = server::apiOf, reads = { source }, writes = { writes },
            copies = server.shared.copies, tenants = server.shared.tenants,
        )
        val missing = object : CollectionReads by reads {
            override suspend fun schema(): RepositoryResult<CollectionSchema> =
                RepositoryResult.Content(reads.schema().value().copy(databases = emptyList()))
        }
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), repo(missing).createRecord("Record"))
        assertEquals(0, created)
        server.shared.tenants.learn(listOf(item.id), Tenant.Space("s1"))
        assertEquals(item, repo(reads).createRecord("Record").value())
        assertEquals(Tenant.Personal, server.shared.tenants.of(item.id, Tenant.Space("s1")))
        assertEquals(1, created)
    }
}
