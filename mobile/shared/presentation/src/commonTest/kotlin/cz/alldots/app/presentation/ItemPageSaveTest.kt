package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val DRAFT = ItemAction.Page.Save("mine", "e0", "shown")
private val SENT = listOf("p1", "mine", "e0", "shown")

private fun ready(markdown: String, version: String) = PageView(PageStatus.READY, markdown, null, version)

private fun failed(kind: FailureKind) = PageView(PageStatus.ERROR, "shown", kind, "e0")

/** A save of an item's page: what it sends, and what the page shows for each way the write can end. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemPageSaveTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    private fun TestScope.open(): ItemViewModel {
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        serves("shown", "e0")
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        runCurrent()
        return vm
    }

    private fun serves(markdown: String, version: String) {
        fake.pageAnswer = { RepositoryResult.Content(PageContent(markdown, version)) }
    }

    private fun answers(write: PageWrite) {
        fake.replacePageAnswer = { RepositoryResult.Content(write) }
    }

    private fun TestScope.send(vm: ItemViewModel, action: ItemAction) {
        vm.onAction(action)
        runCurrent()
    }

    @Test fun `an answered save shows what the page holds then`() = runTest(dispatcher) {
        listOf(
            PageWrite.Saved("e1") to ready("mine", "e1"),
            PageWrite.Kept to ready("mine", "e0"),
            PageWrite.Merged("e2", "mine and theirs") to ready("mine and theirs", "e2"),
        ).forEach { (write, shown) ->
            val vm = open()
            answers(write)
            vm.onAction(DRAFT)
            assertEquals(PageStatus.SAVING, vm.state.value.page.status)
            runCurrent()
            assertEquals(SENT, fake.pageReplacements.last(), "$write")
            assertEquals(shown, vm.state.value.page, "$write")
            vm.close()
        }
    }

    @Test fun `a kept save is replaced by a reread when the text differs at the same version`() = runTest(dispatcher) {
        val vm = open()
        answers(PageWrite.Kept)
        send(vm, DRAFT)
        serves("mine and theirs", "e0")
        send(vm, ItemAction.Refresh)
        assertEquals(ready("mine and theirs", "e0"), vm.state.value.page)
        vm.close()
    }

    @Test fun `a conflict where pages are kept reads the page again`() = runTest(dispatcher) {
        fake.keepsPages = true
        val vm = open()
        answers(PageWrite.Conflict)
        serves("merged on the device", "e3")
        send(vm, DRAFT)
        assertEquals(ready("merged on the device", "e3"), vm.state.value.page)
        assertEquals(1, fake.pageReplacements.size)
        vm.close()
    }

    @Test fun `trying again reads the page or saves the same draft by why the save failed`() = runTest(dispatcher) {
        data class Case(
            val answer: RepositoryResult<PageWrite>,
            val failure: FailureKind,
            val savesAgain: Boolean,
        )
        listOf(
            Case(RepositoryResult.Content(PageWrite.Refused(FailureKind.REJECTED)), FailureKind.REJECTED, false),
            Case(RepositoryResult.Content(PageWrite.Conflict), FailureKind.REJECTED, true),
            Case(failure(FailureKind.UNAVAILABLE), FailureKind.UNAVAILABLE, true),
            Case(failure(FailureKind.NOT_FOUND), FailureKind.NOT_FOUND, false),
        ).forEach { (answer, kind, savesAgain) ->
            fake.pageReplacements.clear()
            val vm = open()
            fake.replacePageAnswer = { answer }
            send(vm, DRAFT)
            assertEquals(failed(kind), vm.state.value.page, "$answer")
            serves("theirs", "e5")
            answers(PageWrite.Saved("e6"))
            send(vm, ItemAction.Page.Reload)
            assertEquals(if (savesAgain) listOf(SENT, SENT) else listOf(SENT), fake.pageReplacements, "$answer")
            assertEquals(if (savesAgain) ready("mine", "e6") else ready("theirs", "e5"), vm.state.value.page, "$answer")
            vm.close()
        }
    }

    // Each of these moves what the page shows while the draft is open.
    @Test fun `a draft is saved with what it was opened with whatever the page read since`() = runTest(dispatcher) {
        val moves = mapOf<String, TestScope.(ItemViewModel) -> Unit>(
            "a reread after a change" to { vm -> send(vm, ItemAction.Refresh) },
            "a load" to { vm -> send(vm, ItemAction.Page.Reload) },
            "the answer to another save" to { vm ->
                answers(PageWrite.Saved("e5"))
                send(vm, ItemAction.Page.Save("theirs", "e0", "shown"))
            },
        )
        moves.forEach { (cause, move) ->
            val vm = open()
            serves("theirs", "e5")
            move(vm)
            assertEquals("e5", vm.state.value.page.version, cause)
            send(vm, DRAFT)
            assertEquals(SENT, fake.pageReplacements.last(), cause)
            vm.close()
        }
    }

    @Test fun `without an open draft a page changed elsewhere is shown`() = runTest(dispatcher) {
        val vm = open()
        serves("theirs", "e5")
        changes.emit(Unit)
        runCurrent()
        assertEquals(ready("theirs", "e5"), vm.state.value.page)
        assertEquals(emptyList(), fake.pageReplacements)
        vm.close()
    }

    @Test fun `saves go one after another and closing the screen cancels none`() = runTest(dispatcher) {
        val vm = open()
        val first = CompletableDeferred<Unit>()
        var finished = 0
        fake.replacePageAnswer = {
            first.await()
            finished++
            RepositoryResult.Content(PageWrite.Saved("e1"))
        }
        send(vm, DRAFT)
        send(vm, ItemAction.Page.Save("more", "e1", "mine"))
        send(vm, ItemAction.Refresh)
        vm.close()
        runCurrent()
        assertEquals(listOf(SENT), fake.pageReplacements)
        first.complete(Unit)
        runCurrent()
        assertEquals(listOf(SENT, listOf("p1", "more", "e1", "mine")), fake.pageReplacements)
        assertEquals(2, finished)
    }

    @Test fun `a save that waited is made for the account that gave it`() = runTest(dispatcher) {
        val vm = open()
        val first = CompletableDeferred<Unit>()
        fake.replacePageAnswer = {
            first.await()
            RepositoryResult.Content(PageWrite.Saved("e1"))
        }
        send(vm, DRAFT)
        send(vm, ItemAction.Page.Save("more", "e1", "mine"))
        vm.close()
        fake.signedIn = "other"
        first.complete(Unit)
        runCurrent()
        assertEquals(listOf<String?>("me", "me"), fake.pageAuthors)
    }

    @Test fun `trying again saves a draft for the account that gave it`() = runTest(dispatcher) {
        val vm = open()
        fake.replacePageAnswer = { failure(FailureKind.UNAVAILABLE) }
        send(vm, DRAFT)
        fake.signedIn = "other"
        send(vm, ItemAction.Page.Reload)
        assertEquals(listOf<String?>("me", "me"), fake.pageAuthors)
        vm.close()
    }

    @Test fun `a screen still open after a new sign-in saves nothing`() = runTest(dispatcher) {
        val vm = open()
        val page = vm.state.value.page
        fake.signedIn = "me again"
        send(vm, DRAFT)
        assertEquals(listOf<String?>("me"), fake.pageAuthors)
        assertEquals(page.markdown, vm.state.value.page.markdown)
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.page.failure)
        vm.close()
    }

    @Test fun `a change that arrives while the page is saved is read after the answer`() = runTest(dispatcher) {
        val vm = open()
        val write = CompletableDeferred<Unit>()
        fake.replacePageAnswer = {
            write.await()
            RepositoryResult.Content(PageWrite.Saved("e1"))
        }
        send(vm, DRAFT)
        serves("theirs", "e2")
        send(vm, ItemAction.Refresh)
        write.complete(Unit)
        runCurrent()
        assertEquals(ready("theirs", "e2"), vm.state.value.page)
        vm.close()
    }

    @Test fun `only the last save given is shown and an earlier failed draft is not sent again`() =
        runTest(dispatcher) {
            val vm = open()
            val answers = List(2) { CompletableDeferred<RepositoryResult<PageWrite>>() }
            fake.replacePageAnswer = { answers[fake.pageReplacements.size - 1].await() }
            send(vm, DRAFT)
            send(vm, ItemAction.Page.Save("more", "e0", "shown"))
            answers[0].complete(failure(FailureKind.UNAVAILABLE))
            runCurrent()
            assertEquals(PageStatus.SAVING, vm.state.value.page.status)
            answers[1].complete(RepositoryResult.Content(PageWrite.Saved("e1")))
            runCurrent()
            assertEquals(ready("more", "e1"), vm.state.value.page)
            serves("theirs", "e2")
            send(vm, ItemAction.Page.Reload)
            assertEquals(ready("theirs", "e2"), vm.state.value.page)
            assertEquals(2, fake.pageReplacements.size)
            vm.close()
        }

    @Test fun `loading the page again waits for a running save`() = runTest(dispatcher) {
        listOf(ItemAction.Page.Reload, ItemAction.Retry).forEach { again ->
            val vm = open()
            val write = CompletableDeferred<Unit>()
            fake.replacePageAnswer = {
                write.await()
                RepositoryResult.Content(PageWrite.Saved("e1"))
            }
            send(vm, DRAFT)
            serves("older", "e0")
            send(vm, again)
            assertEquals(false, vm.state.value.page.status == PageStatus.READY, "$again")
            write.complete(Unit)
            runCurrent()
            assertEquals(ready("mine", "e1"), vm.state.value.page, "$again")
            vm.close()
        }
    }

    @Test fun `a save answered after the screen closed changes nothing`() = runTest(dispatcher) {
        val vm = open()
        val write = CompletableDeferred<Unit>()
        fake.replacePageAnswer = {
            write.await()
            RepositoryResult.Content(PageWrite.Saved("e1"))
        }
        send(vm, DRAFT)
        vm.close()
        val closed = vm.state.value
        write.complete(Unit)
        runCurrent()
        assertEquals(closed, vm.state.value)
    }
}
