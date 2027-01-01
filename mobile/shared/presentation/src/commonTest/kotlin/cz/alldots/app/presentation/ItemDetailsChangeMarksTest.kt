package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.SempChangeMarks
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class ItemDetailsChangeMarksTest : MainDispatcherTest() {
    private val fake = FakeWork()

    @Test fun `closing the sheet ends the marks of its item only`() = runTest(dispatcher) {
        for ((marked, stays) in listOf("t1" to false, "other" to true)) {
            val marks = SempChangeMarks()
            val vm = fake.factory(changeMarks = marks).itemDetailsViewModel(ItemKind.TASK, "t1")
            runCurrent()
            marks.show("m1", marked)
            vm.close()
            runCurrent()
            assertEquals(stays, marks.current.value != null, marked)
        }
    }
}
