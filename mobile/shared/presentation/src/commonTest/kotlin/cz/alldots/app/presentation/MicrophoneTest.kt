package cz.alldots.app.presentation

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Who may act on the one microphone of the process. */
class MicrophoneTest {
    private val device = LoggedRecorder().apply { seconds = 7.0 }
    private val microphone = Microphone(device)

    private fun opened(): Microphone.Recording = assertNotNull(microphone.open())

    /** Every call on a recording, with what it answers once the recording ended. */
    private val calls: Map<String, Pair<(Microphone.Recording) -> Any?, Any?>> = mapOf(
        "pause" to ({ it: Microphone.Recording -> it.pause() } to Unit),
        "resume" to ({ it: Microphone.Recording -> it.resume() } to Unit),
        "stop" to ({ it: Microphone.Recording -> it.stop() } to null),
        "cancel" to ({ it: Microphone.Recording -> it.cancel() } to Unit),
        "elapsedSeconds" to ({ it: Microphone.Recording -> it.elapsedSeconds() } to 0.0),
        "level" to ({ it: Microphone.Recording -> it.level() } to 0f),
    )

    @Test fun `nothing done with a recording that ended reaches the one that runs`() {
        for (end in listOf<(Microphone.Recording) -> Unit>({ it.stop() }, { it.cancel() })) {
            for ((name, call) in calls) {
                val ended = opened().also(end)
                val running = opened()
                device.log.clear()
                assertEquals(call.second, call.first(ended), name)
                assertEquals(emptyList<String>(), device.log, name)
                assertTrue(microphone.isTaken, name)
                assertEquals(7.0, running.elapsedSeconds(), name)
                assertEquals(0.5f, running.level(), name)
                assertEquals("take.m4a", running.stop()?.fileName, name)
                assertEquals(listOf("stop"), device.log, name)
            }
        }
    }

    @Test fun `an open microphone is not opened again and a start that failed leaves it free`() {
        val first = opened()
        assertNull(microphone.open())
        first.pause()
        assertNull(microphone.open())
        assertEquals(listOf("start", "pause"), device.log)
        first.cancel()
        device.starts = false
        assertNull(microphone.open())
        assertFalse(microphone.isTaken)
        device.starts = true
        opened()
    }
}
