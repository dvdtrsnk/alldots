package cz.alldots.app.presentation

import cz.alldots.app.core.EventResponse
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The member's own alert, travel time, answer and private note on the sheet of an event of a space. */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceEventValuesTest : MainDispatcherTest() {
    private val work = FakeWork()

    private fun anEvent() = aTask("e1").copy(
        kind = ItemKind.EVENT,
        alertMinutes = 15,
        travelMinutes = 30,
        response = EventResponse.TENTATIVE,
        privateNote = "Bring the model",
    )

    private fun TestScope.sheet(event: WorkItem, access: SpaceAccess?): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(event) }
        work.onUpdate = { item, change ->
            RepositoryResult.Content(
                when (change) {
                    is ItemChange.Alert -> item.copy(alertMinutes = change.minutes)
                    is ItemChange.Travel -> item.copy(travelMinutes = change.minutes)
                    is ItemChange.Response -> item.copy(response = change.response)
                    is ItemChange.PrivateNote -> item.copy(privateNote = change.text)
                    else -> item
                },
            )
        }
        val vm = work.factory(access, directoryOf()).itemDetailsViewModel(event.kind, event.id)
        runCurrent()
        return vm
    }

    private val ownActions = listOf(
        ItemDetailsAction.SetAlert(5),
        ItemDetailsAction.SetTravel(60),
        ItemDetailsAction.SetResponse(EventResponse.ACCEPTED),
        ItemDetailsAction.SetPrivateNote("Mine"),
    )

    @Test fun `an event of a space shows the member's own values and reads no meeting`() = runTest(dispatcher) {
        val vm = sheet(anEvent(), accessAs(SpaceRole.EDITOR))

        val shown = vm.state.value
        assertEquals(15, shown.alertMinutes)
        assertEquals(30, shown.travelMinutes)
        assertEquals(EventResponse.TENTATIVE, shown.response)
        assertEquals("Bring the model", shown.privateNote)
        assertNull(shown.attendance)
        assertTrue(work.attendanceReads.isEmpty(), "${work.attendanceReads}")
        vm.close()
    }

    @Test fun `each own value is written once and shown and a take-back writes none`() = runTest(dispatcher) {
        val vm = sheet(anEvent(), accessAs(SpaceRole.EDITOR))

        ownActions.forEach { vm.onAction(it) }
        vm.onAction(ItemDetailsAction.SetAlert(null))
        vm.onAction(ItemDetailsAction.SetResponse(null))
        runCurrent()

        assertEquals(
            listOf(
                ItemChange.Alert(5),
                ItemChange.Travel(60),
                ItemChange.Response(EventResponse.ACCEPTED),
                ItemChange.PrivateNote("Mine"),
                ItemChange.Alert(null),
                ItemChange.Response(null),
            ),
            work.updates.map { it.second },
        )
        val shown = vm.state.value
        assertNull(shown.alertMinutes)
        assertEquals(60, shown.travelMinutes)
        assertNull(shown.response)
        assertEquals("Mine", shown.privateNote)
        vm.close()
    }

    @Test fun `a value that is already the member's and one out of range write nothing`() = runTest(dispatcher) {
        val vm = sheet(anEvent(), accessAs(SpaceRole.EDITOR))

        vm.onAction(ItemDetailsAction.SetAlert(15))
        vm.onAction(ItemDetailsAction.SetTravel(30))
        vm.onAction(ItemDetailsAction.SetResponse(EventResponse.TENTATIVE))
        vm.onAction(ItemDetailsAction.SetPrivateNote("Bring the model"))
        vm.onAction(ItemDetailsAction.SetAlert(-1))
        vm.onAction(ItemDetailsAction.SetAlert(40_321))
        vm.onAction(ItemDetailsAction.SetTravel(0))
        vm.onAction(ItemDetailsAction.SetTravel(1_441))
        runCurrent()

        assertTrue(work.updates.isEmpty(), "${work.updates}")
        vm.close()
    }

    @Test fun `a viewer writes their own values and nothing else of the event`() = runTest(dispatcher) {
        val vm = sheet(anEvent(), accessAs(SpaceRole.VIEWER))

        ownActions.forEach { vm.onAction(it) }
        vm.onAction(ItemDetailsAction.SetPlace("Berlin"))
        vm.onAction(ItemDetailsAction.SetTitle("Renamed"))
        runCurrent()

        assertEquals(
            listOf(
                ItemChange.Alert(5),
                ItemChange.Travel(60),
                ItemChange.Response(EventResponse.ACCEPTED),
                ItemChange.PrivateNote("Mine"),
            ),
            work.updates.map { it.second },
        )
        vm.close()
    }

    @Test fun `an event of the person alone has an alert and a travel time but no answer and no own note`() =
        runTest(dispatcher) {
            val vm = sheet(anEvent(), access = null)

            ownActions.forEach { vm.onAction(it) }
            runCurrent()

            assertEquals(listOf(ItemChange.Alert(5), ItemChange.Travel(60)), work.updates.map { it.second })
            vm.close()
        }

    @Test fun `on a task of a space the own values are not offered`() = runTest(dispatcher) {
        val task = sheet(aTask("t1"), accessAs(SpaceRole.EDITOR))
        ownActions.forEach { task.onAction(it) }
        runCurrent()
        task.close()

        assertTrue(work.updates.isEmpty(), "${work.updates}")
    }

    @Test fun `an event of the personal tenant still reads its meeting`() = runTest(dispatcher) {
        val vm = sheet(anEvent(), access = null)

        assertEquals(listOf("e1"), work.attendanceReads)
        vm.close()
    }
}
