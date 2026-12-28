package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

@OptIn(ExperimentalCoroutinesApi::class)
class OwnPeopleSearchFailureTest : MainDispatcherTest() {
    @Test fun `details search shows a thrown read and preserves the existing choices`() = runTest(dispatcher) {
        val fixture = BringFixture()
        fixture.work.peopleAnswer = RepositoryResult.Content(listOf(EntityRef("p-eva", "Eva")))
        fixture.work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1").inSpace()) }
        val vm = fixture.work.factory(fixture.access, directoryOf(), choices = fixture.choices())
            .itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        fixture.copies.beforeAnswer = { error("read failed") }
        vm.onAction(ItemDetailsAction.SearchOwnPeople("Ada"))
        runCurrent()
        assertNotNull(vm.state.value.notice)
        assertEquals(listOf("p-own"), vm.state.value.ownPersonChoices.map { it.id })
        fixture.copies.beforeAnswer = {}
        vm.onAction(ItemDetailsAction.SearchOwnPeople(""))
        runCurrent()
        assertEquals(listOf("p-own"), vm.state.value.ownPersonChoices.map { it.id })
        vm.close()
    }

    @Test fun `speaker search shows a thrown read and preserves the existing choices`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val vm = TranscriptViewModel(
            "tr-1", ScriptedTranscript(), LoggedPlayer(), access = fixture.access, choices = fixture.choices(),
        )
        runCurrent()
        vm.onAction(TranscriptAction.Speaker.OpenMenu(vm.state.value.segments.first().speaker))
        runCurrent()
        fixture.copies.beforeAnswer = { error("read failed") }
        vm.onAction(TranscriptAction.Speaker.SearchOwnPeople("Ada"))
        runCurrent()
        assertNotNull(vm.state.value.writeFailure)
        assertEquals(listOf("p-own"), vm.state.value.ownCandidates.map { it.personId })
        fixture.copies.beforeAnswer = {}
        vm.onAction(TranscriptAction.Speaker.SearchOwnPeople(""))
        runCurrent()
        assertEquals(listOf("p-own"), vm.state.value.ownCandidates.map { it.personId })
        vm.close()
    }
}
