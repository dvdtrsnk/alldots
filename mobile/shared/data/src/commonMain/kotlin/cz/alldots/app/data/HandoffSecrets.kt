package cz.alldots.app.data

import kotlin.io.encoding.Base64

/** [count] bytes from the platform's cryptographically secure random generator. */
internal expect fun secureRandomBytes(count: Int): ByteArray

/** The SHA-256 digest of [bytes]. */
internal expect fun sha256(bytes: ByteArray): ByteArray

private const val VERIFIER_BYTES = 32
private val base64Url = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT)

/**
 * A new handoff verifier: 32 random bytes as unpadded base64url, 43 characters. Only the app that starts a provider
 * sign-in holds it; the server gets its [handoffChallenge] first and the verifier itself only with the one-time code.
 */
internal fun newHandoffVerifier(): String = base64Url.encode(secureRandomBytes(VERIFIER_BYTES))

/** The S256 challenge of [verifier]: the unpadded base64url of the SHA-256 of its ASCII bytes, 43 characters. */
internal fun handoffChallenge(verifier: String): String = base64Url.encode(sha256(verifier.encodeToByteArray()))
