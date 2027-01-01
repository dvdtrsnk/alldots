package cz.alldots.app.domain

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class KeptForSignInTest {
    private var signedIn: String? = "ann"
    private val sessionChanges = MutableSharedFlow<Unit>()
    private val kept = KeptForSignIn(emptyList<String>(), { signedIn }, sessionChanges)

    @Test fun `what is kept is there for every screen of the sign-in and for no other sign-in`() {
        val first = kept.opened()
        assertTrue(first.change { it + "a" })
        assertEquals(listOf("a"), first.value)
        assertEquals(listOf("a"), kept.opened().value)

        for (next in listOf("ann again", "bob", null)) {
            signedIn = "ann"
            val before = kept.opened().apply { change { listOf("a") } }
            signedIn = next

            assertEquals(emptyList(), kept.opened().value, "opened by $next")
            assertEquals(emptyList(), before.value, "open since before $next")
            signedIn = "ann"
            assertEquals(emptyList(), before.value, "dropped for $next")
        }
    }

    @Test fun `a screen of an ended sign-in changes nothing of the next one`() {
        val former = kept.opened()
        signedIn = "bob"
        val own = kept.opened()
        own.change { it + "b" }

        assertFalse(former.change { it + "a" })
        assertEquals(listOf("b"), own.value)
        assertEquals(emptyList(), former.value)
    }

    @Test fun `nothing is kept while nobody is signed in`() {
        signedIn = null
        val nobody = kept.opened()

        assertFalse(nobody.change { it + "a" })
        assertEquals(emptyList(), nobody.value)
        signedIn = "ann"
        assertFalse(nobody.change { it + "a" })
        assertEquals(emptyList(), kept.opened().value)
    }

    @Test fun `an open screen is told of the end once the window learned of it and never of what follows`() =
        runTest(UnconfinedTestDispatcher()) {
            val told = mutableListOf<List<String>>()
            val former = kept.opened()
            backgroundScope.launch { former.values.toList(told) }
            former.change { it + "a" }
            sessionChanges.emit(Unit)
            assertEquals(listOf(emptyList(), listOf("a")), told)

            signedIn = "bob"
            sessionChanges.emit(Unit)
            kept.opened().change { it + "b" }

            assertEquals(listOf(emptyList(), listOf("a"), emptyList()), told)
        }
}
