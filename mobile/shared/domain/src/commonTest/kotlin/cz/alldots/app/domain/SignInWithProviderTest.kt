package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

class SignInWithProviderTest {
    private val start = AppleSignInStart("https://alldots.example", "state", "nonce", "v")

    @Test fun `a browser sign-in starts at the normalized server`() = runTest {
        val auth = RecordingAuth()
        SignInWithProvider(auth).startInBrowser(" alldots.example/ ", ExternalSignInProvider.GOOGLE)
        assertEquals(listOf("https://alldots.example" to ExternalSignInProvider.GOOGLE), auth.externalStarts)
    }

    @Test fun `an Apple sign-in starts at the normalized server`() = runTest {
        val auth = RecordingAuth()
        SignInWithProvider(auth).startWithApple("alldots.example")
        assertEquals(listOf("https://alldots.example"), auth.appleStarts)
    }

    @Test fun `an unreadable server is rejected before either start`() = runTest {
        val auth = RecordingAuth()
        val browser = SignInWithProvider(auth).startInBrowser(" ", ExternalSignInProvider.MICROSOFT)
        val apple = SignInWithProvider(auth).startWithApple("")
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(browser).kind)
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(apple).kind)
        assertTrue(auth.externalStarts.isEmpty())
        assertTrue(auth.appleStarts.isEmpty())
    }

    @Test fun `an Apple answer without a token or a code is invalid and sends nothing`() = runTest {
        val auth = RecordingAuth()
        for (credential in listOf(
            AppleSignInCredential(" ", "code", null, null),
            AppleSignInCredential("token", "", null, null),
        )) {
            val result = SignInWithProvider(auth).finishWithApple(start, credential)
            assertEquals(FailureKind.INVALID_DATA, assertIs<RepositoryResult.Failure>(result).kind)
        }
        assertTrue(auth.appleFinishes.isEmpty())
    }

    @Test fun `an Apple answer sends a trimmed name and drops a blank one`() = runTest {
        val auth = RecordingAuth()
        SignInWithProvider(auth).finishWithApple(start, AppleSignInCredential("token", "code", " Jan ", " "))
        assertEquals(listOf(AppleSignInCredential("token", "code", "Jan", null)), auth.appleFinishes)
    }
}
