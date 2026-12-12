package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AppleSignInCredential
import cz.alldots.app.domain.AppleSignInStart
import cz.alldots.app.domain.ExternalSignInOutcome
import cz.alldots.app.domain.ExternalSignInProvider
import cz.alldots.app.domain.ExternalSignInRefusal
import cz.alldots.app.domain.ExternalSignInStart
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RequestPasswordReset
import cz.alldots.app.domain.ServerEnvironments
import cz.alldots.app.domain.SignIn
import cz.alldots.app.domain.SignInWithProvider
import cz.alldots.app.domain.map
import cz.alldots.app.domain.serverUrl
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The sign-in form, with a password or with a provider. A successful sign-in changes the session status, which the
 * app root observes through [SessionViewModel]. While a request runs, further requests are ignored.
 *
 * A provider sign-in runs in two steps: the server starts it and the screen is asked to show the provider
 * ([LoginEffect]); the screen's report then finishes it. Only the report of the sign-in waiting for one counts; a late
 * or repeated report is ignored.
 *
 * Every request goes to the deployment [environments] holds at that moment. The debug menu is hidden: a sign-in with
 * the e-mail exactly [DEBUG_MENU_CODE] changes nothing the screen shows, and the [DEBUG_MENU_PRESSES]-th one in a row
 * opens the menu; a sign-in with another e-mail, or an e-mail edited to another value, starts the count over.
 */
class LoginViewModel internal constructor(
    private val signIn: SignIn,
    private val requestPasswordReset: RequestPasswordReset,
    private val signInWithProvider: SignInWithProvider,
    private val environments: ServerEnvironments,
) : ScreenViewModel<LoginState, LoginAction, LoginEffect>(LoginState()) {
    private var job: Job? = null
    private var waiting: Waiting? = null
    private var debugPresses = 0

    /** A provider sign-in the server started, waiting for the screen's report. */
    private sealed interface Waiting {
        data class Browser(val provider: LoginProvider, val start: ExternalSignInStart) : Waiting
        data class Apple(val start: AppleSignInStart) : Waiting
    }

    override fun onAction(action: LoginAction) {
        if (isClosed) return
        when (action) {
            LoginAction.Edited -> edited()
            is LoginAction.EmailEdited -> {
                if (action.email != DEBUG_MENU_CODE) debugPresses = 0
                edited()
            }
            is LoginAction.SignIn -> if (action.email == DEBUG_MENU_CODE) {
                pressedDebugCode()
            } else {
                debugPresses = 0
                run(keepReset = false) {
                    (signIn(server(), action.email, action.password) as? RepositoryResult.Failure)?.kind
                }
            }
            is LoginAction.ForgotPassword -> run(keepReset = true) {
                val outcome = requestPasswordReset(server(), action.email)
                (outcome as? RepositoryResult.Failure)?.kind
            }
            is LoginAction.SignInWith -> start(action.provider)
            is LoginAction.BrowserReturned -> returned(action)
            is LoginAction.AppleAuthorized -> authorized(action)
            LoginAction.ProviderCancelled -> stopped(failure = null)
            LoginAction.ProviderFailed -> stopped(ProviderSignInFailure.FAILED)
        }
    }

    private fun edited() {
        if (state.value.phase != LoginPhase.SIGNING_IN) update { LoginState() }
    }

    private fun pressedDebugCode() {
        debugPresses += 1
        if (debugPresses < DEBUG_MENU_PRESSES) return
        debugPresses = 0
        emit(LoginEffect.OpenDebugMenu)
    }

    private fun server(): String = environments.current().serverUrl

    private fun returned(action: LoginAction.BrowserReturned) {
        val browser = waiting as? Waiting.Browser ?: return
        waiting = null
        finish(browser.provider) { signInWithProvider.finishInBrowser(browser.start, action.callbackUrl) }
    }

    private fun authorized(action: LoginAction.AppleAuthorized) {
        val apple = waiting as? Waiting.Apple ?: return
        waiting = null
        val credential = AppleSignInCredential(
            action.identityToken,
            action.authorizationCode,
            action.givenName,
            action.familyName,
        )
        finish(LoginProvider.APPLE) { signInWithProvider.finishWithApple(apple.start, credential) }
    }

    /** The provider's sheet ended without an answer: closed by the person ([failure] `null`) or failed on its own. */
    private fun stopped(failure: ProviderSignInFailure?) {
        val stopped = waiting ?: return
        waiting = null
        update { if (failure == null) LoginState() else providerFailed(stopped.provider, failure) }
    }

    private fun run(keepReset: Boolean, request: suspend () -> FailureKind?) {
        if (state.value.phase == LoginPhase.SIGNING_IN) return
        job?.cancel()
        update { LoginState(LoginPhase.SIGNING_IN) }
        job = viewModelScope.launch {
            val failure = try {
                request()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                FailureKind.UNAVAILABLE
            }
            ensureActive()
            update {
                when {
                    failure != null -> LoginState(LoginPhase.FAILED, failure)
                    else -> LoginState(LoginPhase.EDITING, resetRequested = keepReset)
                }
            }
        }
    }

    /** Asks the server to start a sign-in with [provider], then the screen to show it. */
    private fun start(provider: LoginProvider) {
        if (state.value.phase == LoginPhase.SIGNING_IN) return
        job?.cancel()
        update { LoginState(LoginPhase.SIGNING_IN, provider = provider) }
        val server = server()
        job = viewModelScope.launch {
            val started = try {
                when (provider) {
                    LoginProvider.APPLE -> signInWithProvider.startWithApple(server).map { Waiting.Apple(it) }
                    LoginProvider.GOOGLE, LoginProvider.MICROSOFT ->
                        signInWithProvider.startInBrowser(server, provider.toDomain())
                            .map { Waiting.Browser(provider, it) }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            when (started) {
                is RepositoryResult.Content -> {
                    waiting = started.value
                    emit(started.value.effect())
                }
                is RepositoryResult.Failure -> update { providerFailed(provider, ProviderSignInFailure.UNAVAILABLE) }
                null -> update { providerFailed(provider, ProviderSignInFailure.FAILED) }
            }
        }
    }

    /** Sends the screen's report of a sign-in with [provider] to the server and shows how it ended. */
    private fun finish(provider: LoginProvider, request: suspend () -> RepositoryResult<ExternalSignInOutcome>) {
        job?.cancel()
        job = viewModelScope.launch {
            val result = try {
                request()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            ensureActive()
            update {
                when (val outcome = (result as? RepositoryResult.Content)?.value) {
                    is ExternalSignInOutcome.SignedIn -> LoginState()
                    is ExternalSignInOutcome.Refused -> when (outcome.refusal) {
                        ExternalSignInRefusal.CANCELLED -> LoginState()
                        ExternalSignInRefusal.NOT_LINKED ->
                            providerFailed(provider, ProviderSignInFailure.NOT_LINKED)
                        ExternalSignInRefusal.FAILED -> providerFailed(provider, ProviderSignInFailure.FAILED)
                    }
                    null -> {
                        val unavailable = (result as? RepositoryResult.Failure)?.kind == FailureKind.UNAVAILABLE
                        providerFailed(
                            provider,
                            if (unavailable) ProviderSignInFailure.UNAVAILABLE else ProviderSignInFailure.FAILED,
                        )
                    }
                }
            }
        }
    }

    private val Waiting.provider: LoginProvider
        get() = when (this) {
            is Waiting.Browser -> provider
            is Waiting.Apple -> LoginProvider.APPLE
        }

    private fun Waiting.effect(): LoginEffect = when (this) {
        is Waiting.Browser -> LoginEffect.OpenBrowser(start.authorizeUrl)
        is Waiting.Apple -> LoginEffect.AskApple(start.nonce)
    }
}

private const val DEBUG_MENU_CODE = "0000"
private const val DEBUG_MENU_PRESSES = 10

private fun providerFailed(provider: LoginProvider, failure: ProviderSignInFailure) =
    LoginState(LoginPhase.FAILED, provider = provider, providerFailure = failure)

private fun LoginProvider.toDomain(): ExternalSignInProvider = when (this) {
    LoginProvider.GOOGLE -> ExternalSignInProvider.GOOGLE
    LoginProvider.MICROSOFT -> ExternalSignInProvider.MICROSOFT
    LoginProvider.APPLE -> ExternalSignInProvider.APPLE
}
