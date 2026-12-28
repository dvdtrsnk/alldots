package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

private val OWNED = Space("S1", SpaceRole.OWNER, "Europe/Prague", "en", SpaceProject("p-S1", "Family"))
private val EDITED = Space("S2", SpaceRole.EDITOR, "Europe/Prague", "en", SpaceProject("p-S2", "Team"))
private val VIEWED = Space("S3", SpaceRole.VIEWER, "Europe/Prague", "en", SpaceProject("p-S3", "Club"))

private val UNAVAILABLE = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

/** A request asked for at [minute] past eight, and decided at [decided] past nine when it is given. */
private fun request(id: String, minute: Int, decided: Int? = null) = SempApproval(
    id = id,
    toolName = "item.delete",
    risk = SempApprovalRisk.WRITE,
    requestedAt = "2026-12-22T08:${minute.toString().padStart(2, '0')}:00.000Z",
    description = null,
    call = SempApprovalCall(null, emptyList()),
    runId = "run-$id",
    projectName = null,
    source = SempApprovalSource.CHAT,
    threadId = null,
    threadTitle = null,
    heartbeatName = null,
    breaksLink = false,
    status = if (decided == null) SempApprovalStatus.PENDING else SempApprovalStatus.APPROVED,
    execution = SempApprovalExecution.NOT_RUN,
    conflictKey = null,
    decidedAt = decided?.let { "2026-12-22T09:${it.toString().padStart(2, '0')}:00.000Z" },
)

/** One tenant's requests: [pages] by the cursor that asks for them. Every call is recorded. */
private class TenantApprovals(vararg pages: Pair<String?, RepositoryResult<SempApprovalsPage>>) :
    SempApprovalRepository {
    val pages = pages.toMap().toMutableMap()
    val cursors = mutableListOf<String?>()
    val calls = mutableListOf<String>()
    var count: RepositoryResult<Int> = RepositoryResult.Content(0)

    override suspend fun list(pending: Boolean, cursor: String?): RepositoryResult<SempApprovalsPage> {
        calls += if (pending) "pending" else "decided"
        cursors += cursor
        return pages.getValue(cursor)
    }

    override suspend fun pendingCount(): RepositoryResult<Int> = count.also { calls += "count" }

    override suspend fun get(approvalId: String): RepositoryResult<SempApproval> {
        calls += "get $approvalId"
        return RepositoryResult.Content(request(approvalId, 0))
    }

    override suspend fun current(approvalId: String): RepositoryResult<SempApproval> {
        calls += "current $approvalId"
        return RepositoryResult.Content(request(approvalId, 0))
    }

    override suspend fun decide(approvalId: String, approve: Boolean): RepositoryResult<SempApproval> {
        calls += "decide $approvalId $approve"
        return RepositoryResult.Content(request(approvalId, 0, decided = 0))
    }
}

private fun page(vararg rows: SempApproval, next: String? = null) =
    RepositoryResult.Content(SempApprovalsPage(rows.toList(), next))

class SempApprovalUseCasesTest {
    private val personal = TenantApprovals(null to page())
    private val inSpaces = mutableMapOf<String, TenantApprovals>()
    private var spaces: RepositoryResult<List<Space>> = RepositoryResult.Content(listOf(OWNED, EDITED, VIEWED))

    /** What the server has when the list the device keeps is behind it. */
    private var onServer: RepositoryResult<List<Space>>? = null
    private val refreshed = mutableListOf<String>()
    private val tenants = SempApprovalTenants(
        personal,
        { spaces },
        { spaceId ->
            refreshed += spaceId
            onServer?.let { spaces = it }
        },
        { inSpaces.getValue(it) },
    )
    private val list = ListSempApprovals(tenants)

    private suspend fun content(after: SempApprovalsCursor? = null, pending: Boolean = true): SempApprovalList =
        (list(pending, after) as RepositoryResult.Content).value

    private fun SempApprovalList.shown() = rows.map { it.id to it.space?.name }

    @Test
    fun `the requests of the person and of an owned space are in one list newest first with the space's name`() =
        runTest {
            personal.pages[null] = page(request("p2", 30), request("p1", 10))
            inSpaces["S1"] = TenantApprovals(null to page(request("s1", 20)))

            val shown = content()

            assertEquals(listOf("p2" to null, "s1" to "Family", "p1" to null), shown.shown())
            assertEquals(SempApprovalSpace("S1", "Family"), shown.rows[1].space)
            assertNull(shown.next)
            assertEquals(emptyList(), shown.unavailableSpaces)
        }

    @Test
    fun `rows and unavailable ones are named by the project of the space`() =
        runTest {
            spaces = RepositoryResult.Content(
                listOf(
                    OWNED.copy(project = SpaceProject("p1", "Cottage")),
                    OWNED.copy(id = "S4", project = SpaceProject("p4", "Garden")),
                ),
            )
            inSpaces["S1"] = TenantApprovals(null to page(request("s1", 20)))
            inSpaces["S4"] = TenantApprovals(null to UNAVAILABLE)

            val shown = content()

            assertEquals(listOf("s1" to "Cottage"), shown.shown())
            assertEquals(listOf(SempApprovalSpace("S4", "Garden")), shown.unavailableSpaces)
        }

    @Test
    fun `a space where the person is an editor or a viewer is not asked`() = runTest {
        val edited = TenantApprovals(null to page(request("s2", 5)))
        val viewed = TenantApprovals(null to page(request("s3", 5)))
        inSpaces += mapOf("S1" to TenantApprovals(null to page()), "S2" to edited, "S3" to viewed)

        content()
        CountSempApprovals(tenants)()
        val found = FindSempApproval(tenants)("s2", "S2")

        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), found)
        assertEquals(emptyList(), edited.calls + viewed.calls)
    }

    @Test
    fun `the decided requests are in the order of their decisions`() = runTest {
        personal.pages[null] = page(request("p2", 1, decided = 30), request("p1", 50, decided = 10))
        inSpaces["S1"] = TenantApprovals(null to page(request("s1", 40, decided = 20)))

        assertEquals(listOf("p2", "s1", "p1"), content(pending = false).rows.map { it.id })
        assertEquals(listOf("decided"), personal.calls)
    }

    @Test
    fun `more is read from each tenant by its own cursor in time order and no request comes twice`() = runTest {
        personal.pages[null] = page(request("p4", 50), request("p3", 40), next = "p-next")
        personal.pages["p-next"] = page(request("p2", 25), request("p1", 5))
        val space = TenantApprovals(
            null to page(request("s4", 45), request("s3", 30), next = "s-next"),
            "s-next" to page(request("s2", 20), request("s1", 10)),
        )
        inSpaces["S1"] = space

        val pages = mutableListOf(content())
        while (true) pages += content(pages.last().next ?: break)

        // The space's request of 8:30 waits for the personal page that may bring a newer one.
        assertEquals(listOf("p4", "s4", "p3"), pages[0].rows.map { it.id })
        assertEquals(
            listOf("p4", "s4", "p3", "s3", "p2", "s2", "s1", "p1"),
            pages.flatMap { it.rows }.map { it.id },
        )
        assertEquals(listOf(null, "p-next"), personal.cursors)
        assertEquals(listOf(null, "s-next"), space.cursors)
    }

    @Test
    fun `a page without a request the app can show is followed by the next one`() = runTest {
        personal.pages[null] = page(next = "p-next")
        personal.pages["p-next"] = page(request("p1", 5))
        inSpaces["S1"] = TenantApprovals(null to page(request("s1", 10)))

        assertEquals(listOf("s1", "p1"), content().rows.map { it.id })
    }

    @Test
    fun `a space that cannot be read is named and leaves the personal requests`() = runTest {
        personal.pages[null] = page(request("p1", 5))
        inSpaces["S1"] = TenantApprovals(null to UNAVAILABLE)

        val shown = content()

        assertEquals(listOf("p1"), shown.rows.map { it.id })
        assertEquals(listOf(SempApprovalSpace("S1", "Family")), shown.unavailableSpaces)
        assertNull(shown.next)
    }

    @Test
    fun `a personal failure fails the list and the count whatever the spaces answer`() = runTest {
        personal.pages[null] = UNAVAILABLE
        personal.count = UNAVAILABLE
        inSpaces["S1"] = TenantApprovals(null to page(request("s1", 5)))

        assertEquals(UNAVAILABLE, list(true, null))
        assertEquals(UNAVAILABLE, CountSempApprovals(tenants)())
    }

    @Test
    fun `without the list of the spaces the first page is the personal one and a continued list fails`() = runTest {
        personal.pages[null] = page(request("p2", 50), next = "p-next")
        personal.pages["p-next"] = page(request("p1", 5))
        inSpaces["S1"] = TenantApprovals(null to page(request("s1", 10)))
        val first = content()
        spaces = UNAVAILABLE

        assertEquals(UNAVAILABLE, list(true, assertNotNull(first.next)))
        val alone = content()
        assertEquals(listOf("p2"), alone.rows.map { it.id })
        assertEquals(listOf("p1"), content(assertNotNull(alone.next)).rows.map { it.id })
    }

    @Test
    fun `a request of a space the kept list does not name yet is found after the list is read again`() = runTest {
        val space = TenantApprovals()
        inSpaces["S1"] = space
        for (kept in listOf(emptyList(), listOf(OWNED.copy(role = SpaceRole.EDITOR)))) {
            spaces = RepositoryResult.Content(kept)
            onServer = RepositoryResult.Content(listOf(OWNED))

            val found = FindSempApproval(tenants)("s1", "S1") as RepositoryResult.Content

            assertEquals("Family", found.value.space?.name)
        }
        assertEquals(listOf("S1", "S1"), refreshed)
        FindSempApproval(tenants)("s1", "S1")
        assertEquals(2, refreshed.size)
    }

    @Test
    fun `a space the person lost or no longer owns is left out of a continued list with what was held of it`() =
        runTest {
            for (left in listOf(emptyList(), listOf(OWNED.copy(role = SpaceRole.EDITOR)))) {
                spaces = RepositoryResult.Content(listOf(OWNED))
                personal.pages[null] = page(request("p2", 50), next = "p-next")
                personal.pages["p-next"] = page(request("p1", 5))
                inSpaces["S1"] = TenantApprovals(null to page(request("s1", 10), next = "s-next"))
                val first = content()
                spaces = RepositoryResult.Content(left)

                val more = content(assertNotNull(first.next))

                assertEquals(listOf("p1"), more.rows.map { it.id })
                assertNull(more.next)
            }
        }

    @Test
    fun `the count is the sum over the tenants and a space that cannot be read adds nothing`() = runTest {
        personal.count = RepositoryResult.Content(2)
        val space = TenantApprovals().apply { count = RepositoryResult.Content(3) }
        inSpaces["S1"] = space

        assertEquals(RepositoryResult.Content(5), CountSempApprovals(tenants)())
        space.count = UNAVAILABLE
        assertEquals(RepositoryResult.Content(2), CountSempApprovals(tenants)())
        spaces = UNAVAILABLE
        assertEquals(RepositoryResult.Content(2), CountSempApprovals(tenants)())
    }

    @Test
    fun `a request is found read and decided in its own tenant`() = runTest {
        val space = TenantApprovals()
        inSpaces["S1"] = space

        val found = FindSempApproval(tenants)("s1", "S1") as RepositoryResult.Content
        GetSempApproval(tenants)("s1", "S1")
        GetSempApproval(tenants).current("s1", "S1")
        DecideSempApproval(tenants)("s1", true, "S1")

        assertEquals("Family", found.value.space?.name)
        assertEquals(listOf("get s1", "get s1", "current s1", "decide s1 true"), space.calls)
        assertEquals(emptyList(), personal.calls)

        FindSempApproval(tenants)("p1", null)
        GetSempApproval(tenants)("p1", null)
        GetSempApproval(tenants).current("p1", null)
        DecideSempApproval(tenants)("p1", false, null)

        assertEquals(listOf("get p1", "get p1", "current p1", "decide p1 false"), personal.calls)
        assertEquals(4, space.calls.size)
    }
}
