package cz.alldots.app.data

import cz.alldots.app.domain.SessionUser
import kotlinx.serialization.Serializable

@Serializable
internal data class LoginRequest(
    val email: String,
    val password: String,
    val platform: String,
    val deviceId: String,
    val deviceName: String,
    val deviceKind: String,
    val osVersion: String,
    val appVersion: String,
)

@Serializable
internal data class UserDto(
    val id: String,
    val email: String,
    val locale: String,
    val role: String,
    val displayName: String? = null,
) {
    fun toDomain(): SessionUser = SessionUser(id, email, locale, role, displayName?.takeIf { it.isNotBlank() })
}

@Serializable
internal data class LoginResponse(val token: String, val user: UserDto)

@Serializable
internal data class SessionResponse(val user: UserDto)

@Serializable
internal data class PasswordResetRequest(val email: String)

@Serializable
internal data class PasswordResetConsumeRequest(val token: String, val newPassword: String)

/**
 * The error answer of `password-reset/consume`: `{ "error": message, "code", "details": { "field" } }`. Only the code
 * and the refused field are read.
 */
@Serializable
internal data class PasswordResetErrorDto(val code: String? = null, val details: PasswordResetErrorDetailsDto? = null)

@Serializable
internal data class PasswordResetErrorDetailsDto(val field: String? = null)

/** `POST /api/auth/external/start` of a sign-in: a browser one, or Apple's own sheet with [flow] `native`. */
@Serializable
internal data class ExternalSignInStartRequest(
    val purpose: String,
    val platform: String,
    val provider: String,
    val handoffChallenge: String,
    val flow: String? = null,
)

@Serializable
internal data class ExternalSignInStartResponse(val authorizeUrl: String)

@Serializable
internal data class AppleSignInStartResponse(val state: String, val nonce: String)

/** `POST /api/auth/external/handoff`: the one-time code, the verifier, and the device fields of a native login. */
@Serializable
internal data class ExternalSignInHandoffRequest(
    val handoff: String,
    val handoffVerifier: String,
    val platform: String,
    val deviceId: String,
    val deviceName: String,
    val deviceKind: String,
    val osVersion: String,
    val appVersion: String,
)

@Serializable
internal data class AppleFullNameDto(val givenName: String? = null, val familyName: String? = null)

/** `POST /api/auth/external/apple/native`: what Apple's sheet answered, the state's verifier and the device fields. */
@Serializable
internal data class AppleNativeSignInRequest(
    val state: String,
    val identityToken: String,
    val authorizationCode: String,
    val handoffVerifier: String,
    val platform: String,
    val deviceId: String,
    val deviceName: String,
    val deviceKind: String,
    val osVersion: String,
    val appVersion: String,
    val fullName: AppleFullNameDto? = null,
)

/** A refusal of the shared error handler, `{ "error": message, "code" }`; only the code is read. */
@Serializable
internal data class RefusalCodeDto(val code: String? = null)
