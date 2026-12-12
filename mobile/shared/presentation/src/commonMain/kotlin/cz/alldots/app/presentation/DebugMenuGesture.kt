package cz.alldots.app.presentation

/** What a sign-in did to the hidden debug menu gesture of the sign-in form. */
internal enum class DebugMenuPress {
    /** The e-mail is not the debug code: the sign-in goes ahead, and the count starts over. */
    NOT_THE_CODE,

    /** A sign-in with the debug code that changes nothing the screen shows. */
    COUNTED,

    /** The tenth sign-in in a row with the debug code: the menu opens, and the count starts over. */
    OPEN,
}

/**
 * The hidden gesture of the sign-in form: [PRESSES] sign-ins in a row with the e-mail exactly [CODE] open the debug
 * menu. A sign-in with another e-mail, or the e-mail edited to another value, starts the count over.
 */
internal class DebugMenuGesture {
    private var presses = 0

    fun signIn(email: String): DebugMenuPress {
        presses = if (email == CODE) presses + 1 else 0
        return when {
            presses == 0 -> DebugMenuPress.NOT_THE_CODE
            presses < PRESSES -> DebugMenuPress.COUNTED
            else -> DebugMenuPress.OPEN.also { presses = 0 }
        }
    }

    fun emailEdited(email: String) {
        if (email != CODE) presses = 0
    }

    private companion object {
        const val CODE = "0000"
        const val PRESSES = 10
    }
}
