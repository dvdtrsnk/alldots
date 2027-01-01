package cz.alldots.app.presentation

enum class SessionPhase { RESTORING, SIGNED_OUT, SIGNED_IN, UNREACHABLE }

/**
 * Whether the app shows its content, the sign-in form or a wait. [email], [role] and [signIn] are set while signed in.
 * [signIn] is the number of the sign-in: a state with a higher one belongs to a later session, also of the same person,
 * and a signed-out state between the two may never be seen.
 */
data class SessionState(
    val phase: SessionPhase = SessionPhase.RESTORING,
    val email: String? = null,
    val role: String? = null,
    val serverUrl: String? = null,
    val signIn: Int? = null,
)
