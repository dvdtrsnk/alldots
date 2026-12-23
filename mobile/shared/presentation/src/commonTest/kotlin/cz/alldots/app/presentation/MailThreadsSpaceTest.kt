package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailThreadList
import cz.alldots.app.domain.MailThreadQuery
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val START = MailListStart(spaceProject = MailSpaceProjectRef("s1", "p1"))
private val LINKED = MailThreadQuery(spaceProject = GARDEN_LINK)

/** The list of the threads linked to one project of a space. */
@OptIn(ExperimentalCoroutinesApi::class)
class MailThreadsSpaceTest : MainDispatcherTest() {
    private val cache = MemoryMailThreadListCache()
    private val catalogs = FakeSpaceCatalogs()

    private fun viewModel(mail: ScriptedMailRepository) = MailViewModelFactory(
        mail,
        mail,
        ScriptedMailDraftRepository(),
        ScriptedMailboxRepository(),
        mail,
        mail,
        mailSpaces(catalogs = catalogs),
        threadLists = cache,
    ).threadsViewModel(START)

    @Test fun `the list asks for the linked threads and names the project from its space`() = runTest(dispatcher) {
        val mail = ScriptedMailRepository()
        val vm = viewModel(mail)
        assertEquals(MailSpaceProjectPhase.LOADING, vm.state.value.spaceProject?.phase)
        runCurrent()

        assertEquals(listOf(LINKED), mail.threads.asked)
        assertTrue(mail.projectNames.asked.isEmpty())
        assertEquals(
            MailSpaceProjectView(MailSpaceProjectRef("s1", "p1"), MailSpaceProjectPhase.READY, "Zahrada", "Rodina"),
            vm.state.value.spaceProject,
        )
        vm.close()
    }

    @Test fun `the rows of the list are kept apart from the other views and shown before the server answers`() =
        runTest(dispatcher) {
            val everything = MailThreadList(listOf(mailThread("t1")), null, "k1", null)
            cache.kept[MailThreadQuery()] = everything
            cache.kept[LINKED] = MailThreadList(listOf(mailThread("t2")), null, "k1", null)
            val mail = ScriptedMailRepository(threads = MailCall(mailFailure(FailureKind.UNAVAILABLE)))
            val offline = viewModel(mail)
            runCurrent()
            assertEquals(listOf("t2"), offline.state.value.threads.map { it.threadId })
            assertTrue(offline.state.value.fromCache)
            offline.close()

            val online = viewModel(ScriptedMailRepository(threads = MailCall(mailContent(mailPage(mailThread("t3"))))))
            runCurrent()
            assertEquals(listOf("t3"), online.state.value.threads.map { it.threadId })
            assertEquals(listOf("t3"), cache.kept[LINKED]?.threads?.map { it.threadId })
            assertEquals(everything, cache.kept[MailThreadQuery()])
            online.close()
        }

    @Test fun `choosing a personal project or clearing the context leaves the project of the space`() =
        runTest(dispatcher) {
            val cases = listOf(
                MailThreadsAction.SetProject("pr1") to MailThreadQuery(projectId = "pr1"),
                MailThreadsAction.ClearContext to MailThreadQuery(),
            )
            for ((action, query) in cases) {
                val mail = ScriptedMailRepository()
                val vm = viewModel(mail)
                runCurrent()

                vm.onAction(action)
                runCurrent()

                assertNull(vm.state.value.spaceProject)
                assertEquals(query, mail.threads.asked.last())
                vm.close()
            }
        }

    @Test fun `a refresh names the project again`() = runTest(dispatcher) {
        val names = catalogs.tree
        catalogs.tree = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = viewModel(ScriptedMailRepository())
        runCurrent()
        assertEquals(MailSpaceProjectPhase.ERROR, vm.state.value.spaceProject?.phase)

        catalogs.tree = names
        vm.onAction(MailThreadsAction.Refresh)
        runCurrent()

        assertEquals("Zahrada", vm.state.value.spaceProject?.projectName)
        vm.close()
    }
}
