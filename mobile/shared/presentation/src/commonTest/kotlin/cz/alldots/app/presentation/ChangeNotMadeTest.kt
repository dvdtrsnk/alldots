package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.note.NotePathStep
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val PLAN = ItemChange.Title("Plan")

/** What a change says its person saw behind one that was not made, and where the item written to does not tell it. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChangeNotMadeTest : MainDispatcherTest() {
    private val work = FakeWork()
    private var stored = aTask("t1").copy(title = "Plan")

    /** The changes that are not written. */
    private val failing = mutableSetOf<ItemChange>()

    /** The answers to the changes wait for it. */
    private var gate = CompletableDeferred(Unit)

    private fun TestScope.sheet(item: WorkItem = stored): ItemDetailsViewModel {
        stored = item
        work.onLoad = { _, _ -> RepositoryResult.Content(stored) }
        work.onUpdate = { written, change ->
            gate.await()
            when {
                change in failing -> RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                // The server answers with what it holds, so the title of another member comes with any change.
                change is ItemChange.Title -> RepositoryResult.Content(written)
                else -> RepositoryResult.Content(written.copy(title = stored.title, version = stored.version))
            }
        }
        return work.factory(accessAs(SpaceRole.EDITOR), directoryOf()).itemDetailsViewModel(item.kind, item.id)
            .also { runCurrent() }
    }

    @Test fun `a text typed over ones that were not written names what the sheet held before them`() =
        runTest(dispatcher) {
            failing += listOf(ItemChange.Title("Mine"), ItemChange.Title("Mine too"))
            for (now in listOf("Plan", "Eva's")) {
                work.updatedOver.clear()
                val vm = sheet(aTask("t1").copy(title = "Plan"))
                vm.onAction(ItemDetailsAction.SetTitle("Mine"))
                stored = stored.copy(title = now, version = "v2")
                runCurrent()
                assertEquals(now, vm.state.value.title)
                // The field still showed the title that was not written, both times.
                vm.onAction(ItemDetailsAction.SetTitle("Mine too", "Mine"))
                runCurrent()
                vm.onAction(ItemDetailsAction.SetTitle("Mine at last", "Mine too"))
                runCurrent()

                assertEquals<List<ItemChange?>>(listOf(null, PLAN, PLAN), work.updatedOver, now)
                vm.close()
            }
        }

    @Test fun `a text typed behind one that is then not written names what the sheet held before that one`() =
        runTest(dispatcher) {
            failing += ItemChange.Title("Mine")
            gate = CompletableDeferred()
            val vm = sheet()
            vm.onAction(ItemDetailsAction.SetFlagged(true))
            vm.onAction(ItemDetailsAction.SetTitle("Mine"))
            vm.onAction(ItemDetailsAction.SetTitle("Mine too"))
            gate.complete(Unit)
            runCurrent()

            assertEquals<List<ItemChange?>>(listOf(null, null, PLAN), work.updatedOver)
            vm.close()
        }

    @Test fun `a text that turned out to be written is typed over as any other`() = runTest(dispatcher) {
        failing += ItemChange.Title("Mine")
        val vm = sheet()
        vm.onAction(ItemDetailsAction.SetTitle("Mine"))
        stored = stored.copy(title = "Mine", version = "v2")
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTitle("Mine too", "Mine"))
        runCurrent()

        assertEquals<List<ItemChange?>>(listOf(null, null), work.updatedOver)
        vm.close()
    }

    @Test fun `a text typed before the sheet is read again after a failure names what the sheet showed`() =
        runTest(dispatcher) {
            failing += ItemChange.Place("Hall")
            gate = CompletableDeferred()
            val vm = sheet()
            vm.onAction(ItemDetailsAction.SetFlagged(true))
            vm.onAction(ItemDetailsAction.SetPlace("Hall"))
            stored = stored.copy(title = "Eva's", version = "v2")
            work.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            gate.complete(Unit)
            runCurrent()
            vm.onAction(ItemDetailsAction.SetTitle("Mine"))
            runCurrent()

            assertEquals<ItemChange?>(PLAN, work.updatedOver[2])
            assertEquals("v2", work.updates[2].first.version)
            vm.close()
        }

    @Test fun `the end of a series names the one before it, which the event written to holds no more`() =
        runTest(dispatcher) {
            val event = aTask("e1").copy(
                kind = ItemKind.EVENT,
                series = SeriesPlace("s1", WORK_TODAY),
                repeatRule = RepeatRule(RepeatFrequency.DAILY),
            )
            val vm = sheet(event)
            for (end in listOf("2026-12-01", "2026-12-31", null)) {
                vm.onAction(ItemDetailsAction.SetSeriesEnd(end))
                runCurrent()
            }

            assertEquals<List<ItemChange?>>(
                listOf(null, "2026-12-01", "2026-12-31").map(ItemChange::SeriesEnd),
                work.updatedOver,
            )
            vm.close()
        }

    @Test fun `a title of a note typed over ones that were not written names the one they were to replace`() =
        runTest(dispatcher) {
            val pages = FakeNotePages()
            pages.paths["p1"] = listOf(NotePathStep("p1", "Eva's", "pages"))
            val vm = NoteEditorViewModelFactory(pages, FakeJournalRepository())
                .noteEditorViewModel(NoteEditorSource.Page("p1", titleEditable = true))
            runCurrent()
            pages.failing = "rename"
            // The typing began over "Trip", and Eva's title came while it went on.
            vm.onAction(NoteEditorAction.SetTitle("Mine", "Trip"))
            runCurrent()
            assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem)
            vm.onAction(NoteEditorAction.SetTitle("Mine too", "Mine"))
            runCurrent()
            pages.failing = null
            vm.onAction(NoteEditorAction.SetTitle("Mine at last", "Mine too"))
            runCurrent()

            assertEquals<List<String?>>(listOf("Trip", "Trip", "Trip"), pages.renamedOver)
            assertEquals("Mine at last", vm.state.value.path.last().title)
            vm.close()
        }
}
