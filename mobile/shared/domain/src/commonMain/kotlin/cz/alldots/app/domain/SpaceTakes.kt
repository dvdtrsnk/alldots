package cz.alldots.app.domain

import cz.alldots.app.core.CapturedAudio
import kotlinx.coroutines.flow.Flow

/**
 * One sign-in of a person on this device. [account] names it as [WrittenFor] does, so it is another one each time the
 * person signs in; [name] is the same each time.
 */
class SignedInPerson(val account: String, private val readName: suspend () -> String?) {
    /** The name under which the device keeps the person's recordings, `null` when it knows none. */
    suspend fun name(): String? = readName()
}

/** The device as the place of recordings that are not on the server. */
fun interface TakeKeeper {
    /**
     * Keeps a copy of the file of [audio] on the device for the person named [person] ([SignedInPerson.name]), whoever is
     * signed in. [eventId] is the event of a shared space it was made at; the person's own things keep none. `null`
     * when it cannot be kept, as the disk is full.
     */
    fun keep(audio: CapturedAudio, eventId: String?, person: String): KeptTake?
}

/**
 * The takes of one recorder of a shared space that the device keeps until the server has them, so that a space the
 * person loses does not take their recording with it: a kept take can be made the person's own ([KeptTake.handOver]).
 */
interface SpaceTakes : TakeKeeper {
    /** Emits when the person may have stopped being a member of the space; [isLost] says whether they lost it. */
    val lost: Flow<Unit>

    /** Emits when what the device keeps may differ from the server, which includes reaching the server again. */
    val changed: Flow<Unit>

    /** Whether the space was lost since this object was made. One whose shared project came back is not lost. */
    fun isLost(): Boolean

    /** Reads the project of the space, which is noted with every take kept from then on. */
    suspend fun prepare()
}

/**
 * Whether a take of a shared space is the person's own from now on: they [lost] the space, or can only read it
 * ([readOnly]). The one rule for a take whose screen is open and for one an earlier run left.
 */
fun takeLeavesSpace(lost: Boolean, readOnly: Boolean): Boolean = lost || readOnly

/**
 * Where a take in hand of an open screen is: the microphone is open, its file is on its way, or its file is here, about
 * to be sent or after an upload that did not succeed.
 */
enum class TakeMoment { RUNNING, UPLOADING, WAITING }

/** What becomes of a take in hand. */
enum class TakeStep {
    /** It goes on as it is: it runs, is sent, is waited for, or waits for a retry. */
    GO_ON,

    /** The microphone is closed, and the file is then one to send. */
    STOP,

    /** The space takes it no more, so it becomes the person's own. */
    HAND_OVER,

    /** Its event is gone, so it becomes the person's own although they may still write in the space. */
    HAND_OVER_EVENT_GONE,

    /** Its person is not the one signed in, so it is kept for them and sent nowhere. */
    KEEP_FOR_ITS_PERSON,
}

/**
 * The one rule for a take of an open screen. [personIsHere] says whether the person who started it is signed in, and is
 * asked before the rules of the space, which are about them. A take that runs is asked about only once it is stopped,
 * and an upload under way once it ended, as it may still succeed. The person's own things are never [lost] or
 * [readOnly], and their uploads deal with a gone event themselves.
 */
fun nextTakeStep(
    moment: TakeMoment,
    personIsHere: Boolean,
    lost: Boolean,
    readOnly: Boolean,
    eventGone: Boolean = false,
): TakeStep {
    return when {
        !personIsHere -> if (moment == TakeMoment.WAITING) TakeStep.KEEP_FOR_ITS_PERSON else TakeStep.GO_ON
        moment == TakeMoment.RUNNING -> if (lost) TakeStep.STOP else TakeStep.GO_ON
        moment == TakeMoment.UPLOADING -> if (lost) TakeStep.HAND_OVER else TakeStep.GO_ON
        takeLeavesSpace(lost, readOnly) -> TakeStep.HAND_OVER
        eventGone -> TakeStep.HAND_OVER_EVENT_GONE
        else -> TakeStep.GO_ON
    }
}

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
