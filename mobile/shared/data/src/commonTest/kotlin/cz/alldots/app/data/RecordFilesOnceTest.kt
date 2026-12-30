package cz.alldots.app.data

import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.SpaceRole
import cz.alldots.app.domain.SpaceSearch
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** A shown health record's photo, which the answer on copies names beside the record, stands once on the device. */
class RecordFilesOnceTest {
    /** The answer names each kind of copy, or one the client does not know. */
    private val kinds = listOf("file", "somethingNew")

    private fun owner(fileKind: String) = ScriptedTenants().apply {
        projects = listOf(Shared("s1", "root"))
        add(MINE, file("photo"), record("record"))
        add("s1", file("photo-copy"), record("record-copy"))
        copies = listOf(Triple("s1", "record", "record-copy"), Triple("s1", "photo", "photo-copy"))
        copyKinds["record-copy"] = "healthRecord"
        copyKinds["photo-copy"] = fileKind
        search[MINE] = matches("photo")
        search["s1"] = matches("photo-copy")
        related[MINE] = mapOf("files" to 1)
        related["s1"] = mapOf("files" to 1)
        relatedFilters[MINE] = """{"property":"healthRecords","op":"eq","value":"record"}"""
    }

    private fun member() = ScriptedTenants().apply {
        projects = listOf(Shared("s1", "root"))
        add("s1", file("photo-copy"), record("record-copy"))
    }

    private fun file(id: String) = Scripted(id, "files", mapOf("name" to "photo"))

    private fun record(id: String) = Scripted(id, "healthRecords", mapOf("name" to "Checkup"))

    private fun matches(id: String) =
        """{"groups":[{"type":"file","total":1,"items":[{"itemId":"$id","title":"photo"}]}]}"""

    private fun <T> RepositoryResult<T>.value(): T = assertIs<RepositoryResult.Content<T>>(this).value

    private suspend fun ScriptedTenants.files(text: String? = null): List<String> {
        val reads = reads()
        val database = database(reads, "files")
        val query = CollectionQuery(sort = listOf(SortSpec("name", null, false)), search = text)
        return reads.query(database, query).value().items.map { it.id }
    }

    private suspend fun ScriptedTenants.found(): List<String?> {
        val spaces = listOf(
            SpaceSearch(
                Space("s1", SpaceRole.EDITOR, "UTC", SpaceProject("root", "root")),
                SearchEverything(HttpSearchRepository(apiOf(Tenant.Space("s1")))),
            ),
        )
        val search = SearchEverywhere(
            SearchEverything(HttpSearchRepository(apiOf(Tenant.Personal))),
            BatchedSpaceSearches(shared) { spaces },
        )
        val answer = search("photo", SearchGroupType.FILE).value()
        return answer.groups.flatMap { group -> group.results.map { it.itemId } }
    }

    @Test fun `the files, the narrowed files, the search and the record's files hold the photo once`() = runTest {
        for (kind in kinds) {
            val server = owner(kind)
            assertEquals(listOf("photo"), server.files(), "list, $kind")
            assertEquals(listOf("photo"), server.files(text = "photo"), "narrowed list, $kind")
            assertEquals(listOf<String?>("photo"), server.found(), "search, $kind")

            val reads = server.reads()
            server.database(reads, "files")
            val scope = CollectionScope.Related("healthRecords", "record")
            val files = server.database(reads, "files")
            val listed = reads.query(files, CollectionQuery(scope = scope)).value().items.map { it.id }
            val counted = reads.related("record", includeSubprojects = false).value()

            assertEquals(listOf("photo"), listed, "related files, $kind")
            assertEquals(listOf(1), counted.filter { it.databaseKey == "files" }.map { it.count }, "count, $kind")
        }
    }

    @Test fun `a member who has no pair sees the copy once`() = runTest {
        val server = member()

        assertEquals(listOf("photo-copy"), server.files())
    }

    @Test fun `removing a project from the original file's page sends nothing to the copy`() = runTest {
        val server = owner("file")
        val repository = HttpSharedCopiesRepository(
            api = server::apiOf,
            reads = { HttpCollectionReads(server.apiOf(it)) },
            writes = server.shared::writesOf,
            copies = server.shared.copies,
            tenants = server.shared.tenants,
        )
        server.shared.copies.copies(anew = true)

        repository.takeOut(ItemAddress("photo", Tenant.Personal), "s1", "projects", "root", "photo").value()

        assertEquals(
            listOf("$MINE DELETE /api/items/photo/relations/projects/root"),
            server.requests.filter { " DELETE " in it },
        )
    }
}
