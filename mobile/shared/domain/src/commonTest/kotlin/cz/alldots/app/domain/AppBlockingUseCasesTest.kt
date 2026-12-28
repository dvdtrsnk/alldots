package cz.alldots.app.domain

import cz.alldots.app.core.AppBlockingLandingPage
import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppBlockingStats
import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

private class RecordingAppBlocking(
    private val stored: AppBlockingSettings = AppBlockingSettings.DEFAULT,
    private val openings: RepositoryResult<List<String>> = RepositoryResult.Content(emptyList()),
) : AppBlockingRepository {
    val calls = mutableListOf<String>()

    override suspend fun settings(): RepositoryResult<AppBlockingSettings> {
        calls += "settings"
        return RepositoryResult.Content(stored)
    }

    override suspend fun saveSettings(settings: AppBlockingSettings): RepositoryResult<Unit> {
        calls += "save ${settings.landingPage} ${settings.waitSeconds} ${settings.returnMinutes}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun startPause(appName: String, appKey: String, day: CalendarDay): RepositoryResult<String> {
        calls += "start $appName $appKey $day"
        return RepositoryResult.Content("p1")
    }

    override suspend fun recentOpenings(appKey: String): RepositoryResult<List<String>> {
        calls += "openings $appKey"
        return openings
    }

    override suspend fun endPause(pauseId: String, waitedSeconds: Int, openedTarget: Boolean): RepositoryResult<Unit> {
        calls += "end $pauseId $waitedSeconds $openedTarget"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun stats(): RepositoryResult<AppBlockingStats> {
        calls += "stats"
        return RepositoryResult.Content(AppBlockingStats(0, 0, 0))
    }
}

private val INVALID = RepositoryResult.Failure(FailureKind.INVALID_DATA)

@OptIn(ExperimentalTime::class)
class AppBlockingUseCasesTest {
    private val repository = RecordingAppBlocking()

    @Test fun `settings are written only when the wait is inside the bounds`() = runTest {
        val save = SaveAppBlockingSettings(repository)
        listOf(5, 300).forEach {
            val settings = AppBlockingSettings(AppBlockingLandingPage.JOURNAL, it, 0, true)
            assertEquals(RepositoryResult.Content(Unit), save(settings))
        }
        listOf(4, 301, 0, -10).forEach {
            assertEquals(INVALID, save(AppBlockingSettings(AppBlockingLandingPage.JOURNAL, it, 0, true)), "$it")
        }
        assertEquals(listOf("save JOURNAL 5 0", "save JOURNAL 300 0"), repository.calls)
    }

    @Test fun `settings are written only when the return window is inside the bounds`() = runTest {
        val save = SaveAppBlockingSettings(repository)
        listOf(0, 1, 720).forEach {
            val settings = AppBlockingSettings(AppBlockingLandingPage.JOURNAL, 15, it, true)
            assertEquals(RepositoryResult.Content(Unit), save(settings))
        }
        listOf(-1, 721).forEach {
            assertEquals(INVALID, save(AppBlockingSettings(AppBlockingLandingPage.JOURNAL, 15, it, true)), "$it")
        }
        assertEquals(listOf("save JOURNAL 15 0", "save JOURNAL 15 1", "save JOURNAL 15 720"), repository.calls)
    }

    @Test fun `a pause starts with a trimmed name and key and a real calendar day`() = runTest {
        val start = StartAppBlockingPause(repository)
        assertEquals(RepositoryResult.Content("p1"), start("  Instagram ", " com.burbn.instagram ", "2026-12-18"))
        listOf("", "  ").forEach { assertEquals(INVALID, start(it, "k", "2026-12-18"), "name '$it'") }
        listOf("", "  ", "k".repeat(201)).forEach {
            assertEquals(INVALID, start("Instagram", it, "2026-12-18"), "key '$it'")
        }
        listOf("2026-02-30", "18.12.2026", "").forEach {
            assertEquals(INVALID, start("Instagram", "k", it), "day $it")
        }
        assertEquals(RepositoryResult.Content("p1"), start("Instagram", "k".repeat(200), "2026-12-18"))
        assertEquals(
            listOf("start Instagram com.burbn.instagram 2026-12-18", "start Instagram ${"k".repeat(200)} 2026-12-18"),
            repository.calls,
        )
    }

    @Test fun `an app is opened recently only when a stamp is inside the window on the device clock`() = runTest {
        val now = Instant.parse("2026-12-18T12:00:00Z")
        fun recently(minutes: Int, vararg stamps: String): RecordingAppBlocking = RecordingAppBlocking(
            stored = AppBlockingSettings(AppBlockingLandingPage.OVERVIEW, 15, minutes, true),
            openings = RepositoryResult.Content(stamps.toList()),
        )
        val cases = listOf(
            Triple("a stamp inside the window", recently(5, "2026-12-18T11:56:00Z"), true),
            Triple("a stamp exactly at the window", recently(5, "2026-12-18T11:55:00Z"), true),
            Triple("a stamp past the window", recently(5, "2026-12-18T11:54:59Z"), false),
            Triple("only the second stamp inside", recently(5, "2026-12-18T11:00:00Z", "2026-12-18T11:59:00Z"), true),
            Triple("a stamp a little ahead of the device", recently(5, "2026-12-18T12:01:00Z"), true),
            Triple("a stamp far ahead of the device", recently(5, "2026-12-18T12:03:00Z"), false),
            Triple("a stamp that is no instant", recently(5, "yesterday"), false),
            Triple("no stamp", recently(5), false),
        )
        for ((name, fake, expected) in cases) {
            val result = WasAppOpenedRecently(fake) { now.toEpochMilliseconds() }(" com.burbn.instagram ")
            assertEquals(RepositoryResult.Content(expected), result, name)
            assertEquals(listOf("settings", "openings com.burbn.instagram"), fake.calls, name)
        }
    }

    @Test fun `a window that is off asks for no pauses and a failure is never an answer of true`() = runTest {
        val off = RecordingAppBlocking()
        assertEquals(RepositoryResult.Content(false), WasAppOpenedRecently(off)("k"))
        assertEquals(listOf("settings"), off.calls)

        val failing = RecordingAppBlocking(
            stored = AppBlockingSettings(AppBlockingLandingPage.OVERVIEW, 15, 5, true),
            openings = RepositoryResult.Failure(FailureKind.UNAVAILABLE),
        )
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), WasAppOpenedRecently(failing)("k"))
        assertEquals(INVALID, WasAppOpenedRecently(failing)("  "))
    }

    @Test fun `a pause ends with an id and a wait from zero to a day`() = runTest {
        val end = EndAppBlockingPause(repository)
        assertEquals(RepositoryResult.Content(Unit), end("p1", 0, false))
        assertEquals(RepositoryResult.Content(Unit), end("p1", 86_400, true))
        assertEquals(INVALID, end("p1", -1, false))
        assertEquals(INVALID, end("p1", 86_401, false))
        assertEquals(INVALID, end(" ", 10, false))
        assertEquals(listOf("end p1 0 false", "end p1 86400 true"), repository.calls)
    }

    @Test fun `loading settings and statistics asks the repository`() = runTest {
        LoadAppBlockingSettings(repository)()
        LoadAppBlockingStats(repository)()
        assertEquals(listOf("settings", "stats"), repository.calls)
    }
}
