package cz.alldots.app.domain

import cz.alldots.app.core.CapturedAudio
import kotlinx.coroutines.flow.Flow

/**
 * The takes of one recorder of a shared space that the device keeps until the server has them, so that a space the
 * person loses does not take their recording with it: a kept take can be made the person's own ([KeptTake.handOver]).
 */
interface SpaceTakes {
    /** Emits when the person may have stopped being a member of the space; [isLost] says whether they lost it. */
    val lost: Flow<Unit>

    /** Emits when what the device keeps may differ from the server, which includes reaching the server again. */
    val changed: Flow<Unit>

    /** Whether the space was lost since this object was made. One whose shared project came back is not lost. */
    fun isLost(): Boolean

    /** Reads what [keep] needs; a take kept before it returns is not kept. */
    suspend fun prepare()

    /**
     * Keeps a copy of the file of [audio] on the device, made at the event [eventId] of the space when one is named.
     * `null` when it cannot be kept: the disk is full or no person is known.
     */
    fun keep(audio: CapturedAudio, eventId: String?): KeptTake?
}

/**
 * Whether a take of a shared space is the person's own from now on: they [lost] the space, or can only read it
 * ([readOnly]). The one rule for a take whose screen is open and for one an earlier run left.
 */
fun takeLeavesSpace(lost: Boolean, readOnly: Boolean): Boolean = lost || readOnly

/** One take the device keeps. */
interface KeptTake {
    /** The server has it, or the person threw it away: it goes from the device. */
    fun drop()

    /** The person left the screen that had it: it goes from the device, unless they are signed out by then. */
    fun leave()

    /**
     * Makes it the person's own, sent to their own recordings from now on. `false` when the device could not write
     * that, which changes nothing: the take stays as it was kept.
     */
    fun handOver(): Boolean

    /**
     * The screen is done with a take that is to be handed over and could not be: each later round of this process tries
     * again, and none decides it by the role. An app that ends before one succeeds forgets that.
     */
    fun handOverLater()
}
