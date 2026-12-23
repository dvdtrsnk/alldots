package cz.alldots.app.presentation

import cz.alldots.app.core.PlaybackSource
import cz.alldots.app.core.PlayerListener
import kotlin.test.Test
import kotlin.test.assertEquals

private class LoggedListener : PlayerListener {
    val log = mutableListOf<String>()

    override fun onPosition(seconds: Double) {
        log += "position:$seconds"
    }

    override fun onDuration(seconds: Double) {
        log += "duration:$seconds"
    }

    override fun onEnded() {
        log += "ended"
    }

    override fun onFailed() {
        log += "failed"
    }
}

class PlayerSeatsTest {
    private val device = LoggedPlayer()
    private val seats = PlayerSeats(device)
    private val first = LoggedListener()
    private val second = LoggedListener()

    private fun source(name: String) = PlaybackSource(name, "Bearer t")

    @Test fun `one transcript alone drives the device directly`() {
        val seat = seats.seat()
        seat.prepare(source("a"), first)
        device.listener?.onDuration(60.0)
        seat.play()
        seat.setRate(2f)
        seat.seekTo(5.0)
        seat.pause()
        seat.dispose()
        assertEquals(listOf("prepare:a:Bearer t", "play", "rate:2.0", "seek:5.0", "pause", "release"), device.log)
        assertEquals(listOf("duration:60.0"), first.log)
    }

    @Test fun `playing another transcript stops the one that plays and each goes on from its own place`() {
        val a = seats.seat()
        val b = seats.seat()
        a.prepare(source("a"), first)
        a.setRate(1.5f)
        a.play()
        device.listener?.onPosition(12.0)
        b.prepare(source("b"), second)
        assertEquals(listOf("prepare:a:Bearer t", "rate:1.5", "play"), device.log)

        device.log.clear()
        b.seekTo(3.0)
        b.play()
        assertEquals(listOf("prepare:b:Bearer t", "seek:3.0", "play"), device.log)
        assertEquals(listOf("position:12.0", "ended"), first.log)

        device.log.clear()
        a.play()
        assertEquals(listOf("prepare:a:Bearer t", "rate:1.5", "seek:12.0", "play"), device.log)
        assertEquals(listOf("ended"), second.log)
    }

    @Test fun `a transcript that does not hold the device neither pauses nor releases it`() {
        val a = seats.seat()
        val b = seats.seat()
        a.prepare(source("a"), first)
        b.prepare(source("b"), second)
        device.log.clear()
        a.pause()
        a.setRate(2f)
        a.dispose()
        assertEquals(emptyList(), device.log)
        assertEquals(emptyList(), first.log)
        b.play()
        assertEquals(listOf("play"), device.log)
    }

    @Test fun `a transcript that ended starts over when it takes the device back`() {
        val a = seats.seat()
        val b = seats.seat()
        a.prepare(source("a"), first)
        a.play()
        device.listener?.onPosition(60.0)
        device.listener?.onEnded()
        b.prepare(source("b"), second)
        device.log.clear()
        a.play()
        assertEquals(listOf("prepare:a:Bearer t", "play"), device.log)
    }
}
