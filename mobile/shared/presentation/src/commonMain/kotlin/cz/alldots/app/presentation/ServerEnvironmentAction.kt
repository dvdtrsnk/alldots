package cz.alldots.app.presentation

import cz.alldots.app.core.ServerEnvironment

sealed interface ServerEnvironmentAction {
    /** The person picked [environment]; another one than the current signs the session out first. */
    data class Select(val environment: ServerEnvironment) : ServerEnvironmentAction
}
