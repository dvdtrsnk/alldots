package cz.alldots.app.sdk

import cz.alldots.app.presentation.HomeViewModelFactory
import cz.alldots.app.presentation.ServerEnvironmentViewModel

/**
 * The debug menu's choice of the deployment the app signs in to, of [HomeSDK]. Every call creates a new ViewModel its
 * caller owns.
 */
class ServerEnvironmentSDK internal constructor(private val viewModels: HomeViewModelFactory) {
    fun viewModel(): ServerEnvironmentViewModel = viewModels.serverEnvironmentViewModel()
}
