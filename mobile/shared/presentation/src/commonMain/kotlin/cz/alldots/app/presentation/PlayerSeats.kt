package cz.alldots.app.presentation

import cz.alldots.app.core.AudioPlayer
import cz.alldots.app.core.PlaybackSource
import cz.alldots.app.core.PlayerListener
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Lets several transcripts that are open at once share the one [device] player. Each gets a player of its own
 * ([seat]); the one that plays or was loaded last holds the device. Playing another one stops the holder, which is
 * told that its playback ended, and goes on from where the other one was left. The transcripts of the person and of
 * every shared space take their seats from one instance, because they play on one device.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class PlayerSeats(private val device: AudioPlayer) {
    private var holder: Seat? = null

    internal fun seat(): AudioPlayer = Seat()

    private inner class Seat : AudioPlayer, PlayerListener {
        private var source: PlaybackSource? = null
        private var listener: PlayerListener? = null
        private var position = 0.0
        private var rate = 1f
        private var playing = false

        override fun prepare(source: PlaybackSource, listener: PlayerListener) {
            this.source = source
            this.listener = listener
            position = 0.0
            // A recording opened beside one that plays must not silence it; it is loaded once it is played.
            if (holder?.playing != true || holder === this) take()
        }

        override fun play() {
            if (holder !== this) take()
            playing = true
            device.play()
        }

        override fun pause() {
            playing = false
            if (holder === this) device.pause()
        }

        override fun seekTo(seconds: Double) {
            position = seconds
            if (holder === this) device.seekTo(seconds)
        }

        override fun setRate(rate: Float) {
            this.rate = rate
            if (holder === this) device.setRate(rate)
        }

        override fun dispose() {
            listener = null
            source = null
            playing = false
            if (holder == null || holder === this) {
                holder = null
                device.dispose()
            }
        }

        override fun onPosition(seconds: Double) {
            position = seconds
            listener?.onPosition(seconds)
        }

        override fun onDuration(seconds: Double) {
            listener?.onDuration(seconds)
        }

        override fun onEnded() {
            // Played again, it starts over.
            position = 0.0
            stopped()
        }

        override fun onFailed() {
            playing = false
            listener?.onFailed()
        }

        private fun take() {
            val wanted = source ?: return
            val left = holder?.takeIf { it !== this }
            holder = this
            val start = position
            device.prepare(wanted, this)
            if (rate != 1f) device.setRate(rate)
            if (start > 0.0) device.seekTo(start)
            if (left?.playing == true) left.stopped()
        }

        private fun stopped() {
            playing = false
            listener?.onEnded()
        }
    }
}
