package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.ServerEnvironments
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The debug menu's choice of the deployment the app signs in to. A pick of another deployment signs the session out
 * and keeps the choice for the next launches; picks while a switch runs are ignored.
 */
class ServerEnvironmentViewModel internal constructor(
    private val environments: ServerEnvironments,
) : ScreenViewModel<ServerEnvironmentState, ServerEnvironmentAction, Nothing>(
    ServerEnvironmentState(selected = environments.current()),
) {
    override fun onAction(action: ServerEnvironmentAction) {
        if (isClosed) return
        when (action) {
            is ServerEnvironmentAction.Select -> {
                val current = state.value
                if (current.phase == ServerEnvironmentPhase.SWITCHING || action.environment == current.selected) return
                update { ServerEnvironmentState(ServerEnvironmentPhase.SWITCHING, action.environment) }
                viewModelScope.launch {
                    environments.switchTo(action.environment)
                    ensureActive()
                    update { ServerEnvironmentState(selected = environments.current()) }
                }
            }
        }
    }
}
