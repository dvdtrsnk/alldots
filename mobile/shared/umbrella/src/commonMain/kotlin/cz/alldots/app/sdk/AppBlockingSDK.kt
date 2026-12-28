package cz.alldots.app.sdk

import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpAppBlockingRepository
import cz.alldots.app.data.HttpAppModulesRepository
import cz.alldots.app.domain.EndAppBlockingPause
import cz.alldots.app.domain.LoadAppBlockingSettings
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.StartAppBlockingPause
import cz.alldots.app.domain.WasAppOpenedRecently
import cz.alldots.app.presentation.AppBlockingSettingsViewModel
import cz.alldots.app.presentation.AppBlockingViewModelFactory
import kotlinx.coroutines.CancellationException

/**
 * App blocking: its settings screen, and the calls the pause before opening another app makes without a screen (an
 * App Intent has no ViewModel). The headless calls answer a value and never throw: a call that could not be made
 * answers `false`, `null` or the default settings, and cancellation is rethrown. [HomeSDK.appBlocking] hands it out.
 */
class AppBlockingSDK internal constructor(private val api: AuthenticatedApi) {
    private val repository = HttpAppBlockingRepository(api)
    private val viewModels = AppBlockingViewModelFactory(repository, api.switchedOffAppModules)

    /** One new ViewModel per call; the caller owns it. */
    fun settingsViewModel(): AppBlockingSettingsViewModel = viewModels.settingsViewModel()

    /**
     * Whether the App blocking app module is on, as the server lists it now. When the server cannot be reached (no
     * network, a server error) the list is unknown and the module counts as on, so that a phone without internet is
     * still paused before the apps it blocks; `false` when nobody is signed in or the list is refused or unreadable.
     */
    suspend fun isEnabled(): Boolean =
        when (val modules = guarded { HttpAppModulesRepository(api).load() }) {
            is RepositoryResult.Content -> modules.value.any { it.key == AppModuleKey.APP_BLOCKING && it.enabled }
            is RepositoryResult.Failure -> modules.kind == FailureKind.UNAVAILABLE
            null -> false
        }

    /**
     * The landing page, the wait, the return window and whether the wait may be skipped;
     * [AppBlockingSettings.DEFAULT] (the wait may be skipped) when the settings cannot be read.
     */
    suspend fun pauseSettings(): AppBlockingSettings =
        when (val read = guarded { LoadAppBlockingSettings(repository)() }) {
            is RepositoryResult.Content -> read.value
            is RepositoryResult.Failure, null -> AppBlockingSettings.DEFAULT
        }

    /**
     * Records that a pause before opening [appName], whose stable key is [appKey] (a catalog app's bundle id, otherwise
     * the normalised name), began on [day] (`YYYY-MM-DD`) and answers its id, or `null` when it could not be
     * recorded: a blank name or key, a day that is no calendar day, the module switched off, or no answer from the
     * server.
     */
    suspend fun startPause(appName: String, appKey: String, day: String): String? =
        when (val started = guarded { StartAppBlockingPause(repository)(appName, appKey, day) }) {
            is RepositoryResult.Content -> started.value
            is RepositoryResult.Failure, null -> null
        }

    /**
     * Whether the person was let through to the app [appKey] within the return window the settings hold, which the
     * server answers from the pauses it has recorded. `false` when the window is off (no second request is made) and
     * on any failure, so a check that could not be made never skips a pause.
     */
    suspend fun wasOpenedRecently(appKey: String): Boolean =
        when (val recent = guarded { WasAppOpenedRecently(repository)(appKey) }) {
            is RepositoryResult.Content -> recent.value
            is RepositoryResult.Failure, null -> false
        }

    /**
     * Records that the pause [pauseId] lasted [waitedSeconds] and whether the app was opened after it ([openedTarget]);
     * `true` when the server holds it, `false` when it could not be recorded.
     */
    suspend fun endPause(pauseId: String, waitedSeconds: Int, openedTarget: Boolean): Boolean =
        guarded { EndAppBlockingPause(repository)(pauseId, waitedSeconds, openedTarget) } is RepositoryResult.Content
}

private suspend fun <T> guarded(call: suspend () -> RepositoryResult<T>): RepositoryResult<T>? = try {
    call()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}
