package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.ACCOUNT_LOCALES
import cz.alldots.app.domain.AccountRepository
import cz.alldots.app.domain.AccountSummary
import cz.alldots.app.domain.AuthRepository
import cz.alldots.app.domain.NoOfflineStatus
import cz.alldots.app.domain.OfflineStatusSource
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RequestPasswordReset
import cz.alldots.app.domain.SessionStatus
import cz.alldots.app.domain.SignOut
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch

/**
 * The profile: who is signed in, the figures of the rows below it, the language, the password-reset link and the
 * sign-out. A row raises its page as the effect. A failed summary leaves the identity and the sign-out usable.
 *
 * The figures are read again, quietly, on every event of [changes], the window's change events
 * (docs/adr/2026-11-16-open-mobile-screens-reload-after-any-write-of-their-window.md): they include the switch of an
 * app module made here and one made anywhere, which changes the trash count the server reports, as the profile stays
 * open under the page that switches it. A newer read supersedes an older one, so an answer that was read before the
 * latest event and arrives after it is dropped. A quiet read that fails keeps the figures on screen. The changes in the
 * queue and the pages with an unsent text, which a sign-out would delete, are counted from [offline] as they change, so
 * its question can say how many would be lost.
 */
class ProfileViewModel internal constructor(
    private val account: AccountRepository,
    private val auth: AuthRepository,
    private val requestReset: RequestPasswordReset,
    private val signOut: SignOut,
    changes: Flow<Unit> = emptyFlow(),
    offline: OfflineStatusSource = NoOfflineStatus,
    /** How many deleted items the shared projects hold, which the row of the trash counts in. */
    private val sharedDeleted: suspend () -> Int = { 0 },
) : ScreenViewModel<ProfileState, ProfileAction, ProfileEffect>(identity(auth)) {
    private var loadJob: Job? = null

    /** The count of the shared tenants as last read, shown until the next read of it ends. */
    private var sharedTrash = 0

    init {
        reloadOnChanges(changes, reading = { loadJob }) { load(quietly = true) }
        offline.status
            .map { it.lostOnSignOut }
            .distinctUntilChanged()
            .onEach { lost -> update { it.copy(unsentChanges = lost) } }
            .launchIn(viewModelScope)
        load(quietly = false)
    }

    override fun onAction(action: ProfileAction) {
        if (isClosed) return
        when (action) {
            ProfileAction.Retry -> load(quietly = false)
            is ProfileAction.Open -> emit(ProfileEffect.Open(action.page))
            is ProfileAction.ChangeLocale -> changeLocale(action.locale)
            ProfileAction.RequestPasswordReset -> sendReset()
            ProfileAction.SignOut -> viewModelScope.launch { signOut() }
            ProfileAction.DismissFailure -> update { it.copy(writeFailure = null) }
        }
    }

    /** A quiet read of figures on screen keeps them, whatever the answer, until an answer replaces them. */
    private fun load(quietly: Boolean) {
        loadJob?.cancel()
        val keepShown = quietly && state.value.phase == ProfilePhase.CONTENT
        if (!keepShown) update { it.copy(phase = ProfilePhase.LOADING, failure = null) }
        loadJob = viewModelScope.launch {
            val count = async { answer { RepositoryResult.Content(sharedDeleted()) } }
            val result = answer { account.summary() }
            ensureActive()
            update {
                when (result) {
                    is Answer.Done ->
                        it.copy(phase = ProfilePhase.CONTENT, figures = result.value.toFigures(sharedTrash))
                    is Answer.Rejected ->
                        if (keepShown) it else it.copy(phase = ProfilePhase.ERROR, failure = result.kind)
                }
            }
            val counted = count.await()
            ensureActive()
            if (result is Answer.Done && counted is Answer.Done) {
                sharedTrash = counted.value
                update { it.copy(figures = result.value.toFigures(sharedTrash)) }
            }
        }
    }

    private fun changeLocale(locale: String) {
        val current = state.value
        if (locale !in ACCOUNT_LOCALES || locale == current.locale || current.localeSaving) return
        update { it.copy(localeSaving = true, writeFailure = null) }
        viewModelScope.launch {
            val result = answer { account.changeLocale(locale) }
            ensureActive()
            update {
                when (result) {
                    is Answer.Done -> it.copy(localeSaving = false, locale = locale)
                    is Answer.Rejected -> it.copy(localeSaving = false, writeFailure = Failed(result.kind))
                }
            }
        }
    }

    private fun sendReset() {
        val current = state.value
        val email = current.email
        val server = current.serverUrl
        if (email == null || server == null || current.resetPhase == ProfileResetPhase.SENDING) return
        update { it.copy(resetPhase = ProfileResetPhase.SENDING) }
        viewModelScope.launch {
            val result = answer { requestReset(server, email) }
            ensureActive()
            val next = if (result is Answer.Done) ProfileResetPhase.SENT else ProfileResetPhase.FAILED
            update { it.copy(resetPhase = next) }
        }
    }
}

private fun identity(auth: AuthRepository): ProfileState {
    val session = (auth.status.value as? SessionStatus.SignedIn)?.session
    return ProfileState(
        email = session?.user?.email,
        name = session?.user?.displayName,
        serverUrl = session?.serverUrl,
        locale = session?.user?.locale,
        locales = ACCOUNT_LOCALES,
    )
}

private fun AccountSummary.toFigures(sharedTrash: Int) = ProfileFigures(
    activeSessions = activeSessions,
    mailAccountCount = mailAccountCount,
    mailAccountsNeedingReauth = mailAccountsNeedingReauth,
    trashCount = trashItems + trashDatabases + sharedTrash,
    problemCount = problemCount,
    aiCostMonthUsd = aiCostMonthUsd,
)
