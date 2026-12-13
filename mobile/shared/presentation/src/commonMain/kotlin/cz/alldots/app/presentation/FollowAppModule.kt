package cz.alldots.app.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Follows whether the app module [module] is switched on for as long as the screen lives, from the app modules the
 * window reports as on ([enabled]): [reported] runs with the first answer and then each time it changes. The window
 * reports none until it has learned the list, so the app module counts as off until then; a screen that offers an
 * entry point of the app module hides it for as long as [reported] says `false`.
 */
internal fun ViewModel.followAppModule(
    enabled: Flow<Set<AppModuleKey>>,
    module: AppModuleKey,
    reported: (Boolean) -> Unit,
) {
    viewModelScope.launch { enabled.map { module in it }.distinctUntilChanged().collect(reported) }
}
