package cz.alldots.app.presentation

import cz.alldots.app.core.ServerEnvironment

enum class ServerEnvironmentPhase { READY, SWITCHING }

/** The debug menu's choice of deployment: [selected] is the one the next sign-in goes to, or the one being switched to. */
data class ServerEnvironmentState(
    val phase: ServerEnvironmentPhase = ServerEnvironmentPhase.READY,
    val selected: ServerEnvironment = ServerEnvironment.PRODUCTION,
)
