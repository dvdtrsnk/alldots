package cz.alldots.app.presentation

import cz.alldots.app.domain.MailBox
import cz.alldots.app.domain.MailFacetOption
import cz.alldots.app.domain.MailFacets
import cz.alldots.app.domain.MailNamedRef
import cz.alldots.app.domain.MailThreadList
import cz.alldots.app.domain.MailThreadPage
import cz.alldots.app.domain.MailThreadQuery
import cz.alldots.app.domain.SyncChanges
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The mail of a project, which holds the mail of the projects below it unless the person says otherwise. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadsSubprojectsTest : MainDispatcherTest() {
    private fun viewModel(
        mail: ScriptedMailRepository,
        start: MailListStart,
        cache: MemoryMailThreadListCache = MemoryMailThreadListCache(),
    ) = MailViewModelFactory(
        mail,
        mail,
        ScriptedMailDraftRepository(),
        ScriptedMailboxRepository(),
        mail,
        mail,
        mailSpaces(),
        sync = SyncChanges(),
        threadLists = cache,
    ).threadsViewModel(start)

    private val kept =
        MailThreadList(listOf(mailThread("t1")), nextCursor = null, changesCursor = "k1", windowEnd = null)

    @Test fun `a screen starts counting the subprojects`() = runTest(dispatcher) {
        assertTrue(MailThreadsState().includeSubprojects)
        assertTrue(MailListStart().includeSubprojects)
        assertTrue(MailThreadQuery().includeSubprojects)
    }

    @Test fun `the list of a project asks with its subprojects and so do the facets`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = viewModel(mail, MailListStart(projectId = "pr1"))
        runCurrent()

        assertEquals(listOf(MailThreadQuery(projectId = "pr1", includeSubprojects = true)), mail.threads.asked)
        assertEquals(listOf(true), mail.facets.asked)
        assertTrue(vm.state.value.includeSubprojects)
        vm.close()
    }

    @Test fun `a list that starts as only this project asks without the subprojects and so do the facets`() =
        runTest(dispatcher) {
            val mail = ScriptedMailRepository()
            val vm = viewModel(mail, MailListStart(projectId = "pr1", includeSubprojects = false))
            runCurrent()

            assertEquals(listOf(MailThreadQuery(projectId = "pr1", includeSubprojects = false)), mail.threads.asked)
            assertEquals(listOf(false), mail.facets.asked)
            assertEquals(false, vm.state.value.includeSubprojects)
            vm.close()
        }

    @Test fun `leaving the subprojects out reads the list and the facets again`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = viewModel(mail, MailListStart(projectId = "pr1"))
        runCurrent()

        vm.onAction(MailThreadsAction.SetIncludeSubprojects(false))
        runCurrent()

        assertEquals(
            listOf(
                MailThreadQuery(projectId = "pr1", includeSubprojects = true),
                MailThreadQuery(projectId = "pr1", includeSubprojects = false),
            ),
            mail.threads.asked,
        )
        assertEquals(listOf(true, false), mail.facets.asked)
        assertEquals(false, vm.state.value.includeSubprojects)
        vm.close()
    }

    @Test fun `counting the subprojects again reads the list and the facets again`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = viewModel(mail, MailListStart(projectId = "pr1", includeSubprojects = false))
        runCurrent()

        vm.onAction(MailThreadsAction.SetIncludeSubprojects(true))
        runCurrent()

        assertEquals(listOf(false, true), mail.threads.asked.map { it.includeSubprojects })
        assertEquals(listOf(false, true), mail.facets.asked)
        vm.close()
    }

    @Test fun `choosing what is already chosen reads nothing again`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = viewModel(mail, MailListStart(projectId = "pr1"))
        runCurrent()

        vm.onAction(MailThreadsAction.SetIncludeSubprojects(true))
        runCurrent()

        assertEquals(1, mail.threads.count)
        assertEquals(1, mail.facets.count)
        vm.close()
    }

    @Test fun `a later filter keeps the choice of the subprojects`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = viewModel(mail, MailListStart(projectId = "pr1"))
        runCurrent()
        vm.onAction(MailThreadsAction.SetIncludeSubprojects(false))
        runCurrent()

        vm.onAction(MailThreadsAction.SelectFilter(MailListFilter.FLAGGED))
        runCurrent()

        assertEquals(
            MailThreadQuery(box = MailBox.FLAGGED, projectId = "pr1", includeSubprojects = false),
            mail.threads.asked.last(),
        )
        vm.close()
    }

    @Test fun `the list that leaves the subprojects out is kept and synced apart from the one that counts them`() =
        runTest(dispatcher) {
            val own = MailThreadQuery(projectId = "pr1", includeSubprojects = false)
            val cache = MemoryMailThreadListCache(own to kept)
            val mail = ScriptedMailRepository()
            val vm = viewModel(mail, MailListStart(projectId = "pr1", includeSubprojects = false), cache)
            runCurrent()

            assertEquals(own, cache.reads.first())
            assertEquals(listOf(own to "k1"), mail.changes.asked)
            assertEquals(0, mail.threads.count)
            vm.close()
        }

    @Test fun `a list the device kept for the subprojects is not shown for only this project`() =
        runTest(dispatcher) {
            val cache = MemoryMailThreadListCache(MailThreadQuery(projectId = "pr1") to kept)
            val mail = ScriptedMailRepository()
            val vm = viewModel(mail, MailListStart(projectId = "pr1", includeSubprojects = false), cache)
            runCurrent()

            assertEquals(0, mail.changes.count)
            assertEquals(1, mail.threads.count)
            vm.close()
        }

    // The thread of a subproject, told from the project's own.

    private fun threadOf(id: String, projectId: String?) =
        mailThread(id).copy(project = projectId?.let { MailNamedRef(it, "Project $it") })

    private fun threadsOf(vararg projectIds: String?) = MailCall<MailThreadQuery, MailThreadPage>(
        mailContent(mailPage(*projectIds.mapIndexed { index, id -> threadOf("t$index", id) }.toTypedArray())),
    )

    private fun MailThreadsViewModel.marks() = state.value.threads.map { it.fromSubproject }

    @Test fun `a thread of a project below the one the list is of carries the mark and the project's own does not`() =
        runTest(dispatcher) {
            val mail = ScriptedMailRepository(threads = threadsOf("pr0", "pr1", null))
            val vm = viewModel(mail, MailListStart(projectId = "pr0"))
            runCurrent()

            assertEquals(listOf(false, true, false), vm.marks())
            vm.close()
        }

    @Test fun `a list that leaves the subprojects out marks nothing`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(threads = threadsOf("pr0", "pr1"))
        val vm = viewModel(mail, MailListStart(projectId = "pr0", includeSubprojects = false))
        runCurrent()

        assertEquals(listOf(false, false), vm.marks())
        vm.close()
    }

    @Test fun `a list that is of no project marks nothing`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(threads = threadsOf("pr0", "pr1"))
        val vm = viewModel(mail, MailListStart())
        runCurrent()

        assertEquals(listOf(false, false), vm.marks())
        vm.close()
    }

    @Test fun `the rows of every page carry the mark once more rows are loaded`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository(
            threads = MailCall(
                mailContent(mailPage(threadOf("t0", "pr1"), threadOf("t1", "pr0"), next = "c1")),
                mailContent(mailPage(threadOf("t2", "pr2"), threadOf("t3", "pr0"))),
            ),
        )
        val vm = viewModel(mail, MailListStart(projectId = "pr0"))
        runCurrent()
        assertEquals(listOf(true, false), vm.marks())

        vm.onAction(MailThreadsAction.LoadMore)
        runCurrent()

        assertEquals(listOf("t0", "t1", "t2", "t3"), vm.state.value.threads.map { it.threadId })
        assertEquals(listOf(true, false, true, false), vm.marks())
        vm.close()
    }

    @Test fun `a search in the list of a project marks no thread because it is not scoped to the project`() =
        runTest(dispatcher) {
            val mail = ScriptedMailRepository(
                searches = MailCall(mailContent(mailSearch(threadOf("s0", "pr1"), threadOf("s1", "elsewhere")))),
            )
            val vm = viewModel(mail, MailListStart(projectId = "pr0"))
            runCurrent()

            vm.onAction(MailThreadsAction.Search("invoice"))
            runCurrent()

            assertEquals(listOf("s0", "s1"), vm.state.value.threads.map { it.threadId })
            assertEquals(listOf(false, false), vm.marks())
            vm.close()
        }

    @Test fun `the kept rows shown before the answer carry the mark too`() = runTest(dispatcher) {
        val query = MailThreadQuery(projectId = "pr0", includeSubprojects = true)
        val keptRows = MailThreadList(
            listOf(mailThread("k1").copy(project = MailNamedRef("pr1", "Project pr1"))),
            nextCursor = null,
            changesCursor = "k1",
            windowEnd = null,
        )
        val cache = MemoryMailThreadListCache(query to keptRows)
        val vm = viewModel(ScriptedMailRepository(), MailListStart(projectId = "pr0"), cache)

        runCurrent()

        assertEquals(true, vm.state.value.threads.first().fromSubproject)
        vm.close()
    }

    @Test fun `each project of the filter carries the names above it`() = runTest(dispatcher) {
        val facets = MailFacets(
            total = 4,
            projectsTotal = 2,
            projects = listOf(
                MailFacetOption("pr0", "Parent project", null, 3),
                MailFacetOption("pr1", "Child project", null, 1, ancestors = listOf("Parent project")),
            ),
        )
        val vm = viewModel(ScriptedMailRepository(facets = MailCall(mailContent(facets))), MailListStart())
        runCurrent()

        assertEquals(
            listOf("pr0" to emptyList(), "pr1" to listOf("Parent project")),
            vm.state.value.facets.projects.map { it.id to it.ancestors },
        )
        vm.close()
    }
}
