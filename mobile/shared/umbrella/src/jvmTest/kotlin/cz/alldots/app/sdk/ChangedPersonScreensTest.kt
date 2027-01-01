package cz.alldots.app.sdk

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemoryPushSubscriptionStorage
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.InMemoryWakeStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ServerEnvironment
import cz.alldots.app.core.UnavailableDeviceAlarms
import cz.alldots.app.presentation.CalendarChangeScope
import cz.alldots.app.presentation.ItemAction
import cz.alldots.app.presentation.ItemDetailsAction
import cz.alldots.app.presentation.ItemDetailsPhase
import cz.alldots.app.presentation.ItemDetailsViewModel
import cz.alldots.app.presentation.ItemPhase
import cz.alldots.app.presentation.LoginAction
import cz.alldots.app.presentation.MeetingAction
import cz.alldots.app.presentation.MeetingPhase
import cz.alldots.app.presentation.NoteEditorAction
import cz.alldots.app.presentation.NoteEditorPhase
import cz.alldots.app.presentation.NoteEditorRun
import cz.alldots.app.presentation.NoteEditorSource
import cz.alldots.app.presentation.NoteEditorViewModel
import cz.alldots.app.presentation.PageStatus
import cz.alldots.app.presentation.PasswordResetAction
import cz.alldots.app.presentation.PasswordResetPhase
import cz.alldots.app.presentation.ProjectInvitationsAction
import cz.alldots.app.presentation.ScreenViewModel
import cz.alldots.app.presentation.ServerEnvironmentAction
import cz.alldots.app.presentation.ServerEnvironmentPhase
import cz.alldots.app.presentation.SessionAction
import cz.alldots.app.presentation.SessionPhase
import cz.alldots.app.presentation.SleepAction
import cz.alldots.app.presentation.SleepPhase
import cz.alldots.app.presentation.SleepSwitch
import cz.alldots.app.presentation.SleepViewModel
import cz.alldots.app.presentation.TasksAction
import cz.alldots.app.presentation.TasksPhase
import cz.alldots.app.presentation.TasksStart
import cz.alldots.app.presentation.WakeMissions
import cz.alldots.app.presentation.WakeSettingsAction
import cz.alldots.app.presentation.WakeSettingsViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val WAIT_MILLIS = 5_000L

/** What runs in a screen now. What was started in it has ended once only what ran before is left. */
private val ScreenViewModel<*, *, *>.running: Set<Job> get() = viewModelScope.coroutineContext.job.children.toSet()

/** The work of the screens of one person on a device that the next one signs in on while they are still there. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChangedPersonScreensTest {
    private val closers = CopyOnWriteArrayList<suspend () -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        runBlocking { withContext(Dispatchers.IO) { closers.forEach { it() } } }
        Dispatchers.resetMain()
    }

    private suspend fun until(what: () -> String, condition: () -> Boolean) {
        val met = withTimeoutOrNull(WAIT_MILLIS) {
            while (!condition()) delay(5)
            true
        }
        check(met == true) { "never: ${what()}" }
    }

    /** One device and its server; it keeps nothing, so each request of a screen is one the server sees. */
    private inner class Device {
        val server = TwoPeopleServer().also { server -> closers += { server.stop() } }
        val storage = InMemorySessionStorage()
        val pushes = InMemoryPushSubscriptionStorage()
        val wake = WakeMissions(InMemoryWakeStorage(), UnavailableDeviceAlarms())
        val sdk = HomeSDK(
            sessionStorage = storage,
            pushSubscriptions = pushes,
            wake = wake,
            previewServerUrl = { server.url },
        )
        val session = sdk.sessionViewModel().closedLater()

        fun <S : Any, VM : ScreenViewModel<S, *, *>> VM.closedLater(): VM = also { screen ->
            closers += { screen.closeAndJoin() }
        }

        suspend fun signIn(person: String) {
            val login = sdk.loginViewModel().closedLater()
            login.onAction(LoginAction.SignIn("$person@example.com", "secret"))
            until({ "$person signed in: ${login.state.value}, ${session.state.value}" }) {
                session.state.value.phase == SessionPhase.SIGNED_IN
            }
        }

        suspend fun signOut() {
            session.onAction(SessionAction.SignOut)
            until({ "signed out" }) { session.state.value.phase == SessionPhase.SIGNED_OUT }
        }

        /** What went out with the session of [person], in order, but for the sign-in and the sign-out. */
        fun sentBy(person: String): List<String> =
            server.went.filter { it.token == person && !it.call.startsWith("POST /api/auth/") }.map { it.call }
    }

    /**
     * One piece of work of a screen: [open] answers what starts it. The account changes while the server holds the
     * answer of the first request named [first]; [later] is one that follows it while the same person stays signed in.
     */
    private class Work(
        val name: String,
        val first: String,
        val later: String,
        val closes: Boolean = false,
        val open: suspend Device.() -> Started,
    )

    private class Started(val screen: ScreenViewModel<*, *, *>, val act: suspend () -> Unit)

    private suspend fun Device.sleep(): SleepViewModel {
        val sleep = sdk.sleep.sleepViewModel(SLEEP_NIGHT, startOnNight = true).closedLater()
        until({ "sleep ${sleep.state.value}" }) { sleep.state.value.phase == SleepPhase.READY }
        return sleep
    }

    private suspend fun Device.editor(space: Boolean = true): NoteEditorViewModel {
        val editors = if (space) sdk.space(BOTH_SPACE).noteEditor else sdk.noteEditor
        val editor = editors.noteEditorViewModel(NoteEditorSource.Page(NOTE, titleEditable = true)).closedLater()
        until({ "editor ${editor.state.value}" }) {
            editor.state.value.phase == NoteEditorPhase.CONTENT && !editor.state.value.readOnly
        }
        return editor
    }

    private fun NoteEditorViewModel.type(text: String) =
        onAction(NoteEditorAction.SetRuns(state.value.blocks.first().id, listOf(NoteEditorRun(text))))

    private suspend fun Device.event(): ItemDetailsViewModel {
        val event = sdk.space(BOTH_SPACE).itemDetailsViewModel(ItemKind.EVENT, EVENT).closedLater()
        until({ "event ${event.state.value}" }) {
            event.state.value.phase == ItemDetailsPhase.CONTENT && !event.state.value.bindingReadOnly
        }
        return event
    }

    private val works = listOf(
        Work("sleep settings", "GET /api/items/settings", "PATCH /api/items/settings") {
            val sleep = sleep()
            Started(sleep) {
                sleep.onAction(SleepAction.SetSwitch(SleepSwitch.MUTE_SEMP, true))
                sleep.onAction(SleepAction.CommitSettings)
                sleep.onAction(SleepAction.SetSwitch(SleepSwitch.ALARM_SNOOZE, false))
                sleep.onAction(SleepAction.CommitSettings)
            }
        },
        Work("a night", "PUT /api/sleep/nights/$SLEEP_NIGHT", "PUT /api/sleep/nights/$SLEEP_NIGHT") {
            val sleep = sleep()
            Started(sleep) {
                sleep.onAction(SleepAction.Draft.SetDraftAlarm(false))
                sleep.onAction(SleepAction.Draft.CommitNight)
                sleep.onAction(SleepAction.Triggers.SetSkipped("trigger", true))
            }
        },
        Work("wake settings", "GET /api/items/settings", "PATCH /api/items/settings") {
            val settings = wakeSettings()
            Started(settings) { settings.onAction(WakeSettingsAction.SetRequiresCode(true)) }
        },
        Work("a change of the task list", "PATCH /api/items/$FIRST_TASK", "PATCH /api/items/$SECOND_TASK") {
            val tasks = sdk.tasksViewModel({ "2026-11-23" }, TasksStart()).closedLater()
            until({ "tasks ${tasks.state.value}" }) { tasks.state.value.phase == TasksPhase.CONTENT }
            Started(tasks) {
                tasks.onAction(TasksAction.Rename(FIRST_TASK, "First"))
                tasks.onAction(TasksAction.Rename(SECOND_TASK, "Second"))
            }
        },
        Work("this and following", "POST /api/events/series/$SERIES/split", "PATCH /api/items/$SERIES") {
            val event = event()
            Started(event) {
                event.onAction(ItemDetailsAction.SetTitle("Review B"))
                until({ "asks ${event.state.value}" }) { event.state.value.askingScope }
                event.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
            }
        },
        Work("making a subpage", "PUT /api/items/$NOTE/page.md", "POST /api/items/$NOTE/page/subpages") {
            val editor = editor()
            Started(editor) {
                editor.type("Garden B")
                editor.onAction(NoteEditorAction.MakeSubpage(editor.state.value.blocks.first().id))
            }
        },
        Work("copying a subpage", "PUT /api/items/$NOTE/page.md", "POST /api/items/$SUBPAGE/page/duplicate") {
            server.page = "Garden\n\n$SUBPAGE_BLOCK\n"
            val editor = editor()
            Started(editor) {
                editor.type("Garden B")
                editor.onAction(NoteEditorAction.Duplicate(listOf(editor.state.value.blocks.last().id)))
            }
        },
        Work("restoring a subpage", "GET /api/items/$NOTE/page.md", "POST /api/trash/restore") {
            server.page = "Garden\n\n$SUBPAGE_BLOCK\n"
            val editor = editor()
            editor.onAction(NoteEditorAction.Delete(listOf(editor.state.value.blocks.last().id)))
            editor.onAction(NoteEditorAction.Flush)
            until({ "deleted ${editor.state.value}" }) { !editor.state.value.saving && SUBPAGE !in server.page }
            Started(editor) { editor.onAction(NoteEditorAction.Undo) }
        },
    ) + listOf(false, true).flatMap { closes ->
        listOf(
            Work(
                "the link of a brought copy, closed: $closes",
                "POST /api/shared-projects/$BOTH_PROJECT/copies",
                "PUT /api/items/$EVENT/relations/people/$PERSON_COPY",
                closes,
            ) {
                val event = event()
                event.onAction(ItemDetailsAction.LoadChoices)
                event.onAction(ItemDetailsAction.SearchOwnPeople("Eva"))
                until({ "people ${event.state.value}" }) { event.state.value.ownPersonChoices.isNotEmpty() }
                event.onAction(ItemDetailsAction.TogglePerson(OWN_PERSON))
                until({ "asks ${event.state.value.bring}" }) { event.state.value.bring != null }
                Started(event) { event.onAction(ItemDetailsAction.ConfirmBring) }
            },
        )
    } + listOf(
        Work(
            "the event of a new task",
            "POST /api/databases/db-tasks/items",
            "PUT /api/tasks/$SECOND_TASK/host-events/$EVENT",
        ) { newTask() },
        // A screen that closes while the task is made ends the work there. Once it is made, the event is asked for it.
        Work(
            "the event of a new task, closed: true",
            "PUT /api/tasks/$SECOND_TASK/host-events/$EVENT",
            "DELETE /api/items/$SECOND_TASK",
            closes = true,
        ) {
            server.failing = Regex("PUT .*/host-events/.*")
            newTask()
        },
    )

    private suspend fun Device.newTask(): Started {
        val meeting = sdk.recordings.meetingViewModel(EVENT).closedLater()
        until({ "meeting ${meeting.state.value}" }) { meeting.state.value.phase == MeetingPhase.CONTENT }
        return Started(meeting) { meeting.onAction(MeetingAction.AddTask("Buy paint")) }
    }

    /** Runs [work] of `ann` to its end, and answers the device; [meanwhile] happens before its first answer. */
    private suspend fun run(work: Work, meanwhile: suspend Device.() -> Unit): Device {
        val device = Device()
        device.signIn("ann")
        val started = with(work) { device.open() }
        device.server.went.clear()
        device.server.hold(Regex(Regex.escape(work.first)))
        val before = started.screen.running
        withContext(Dispatchers.Main) { started.act() }
        check(withTimeoutOrNull(WAIT_MILLIS) { device.server.isHeld() } != null) {
            "${work.name} never sent ${work.first}: ${device.server.went.takeLast(8)}"
        }
        if (work.closes) started.screen.close()
        device.meanwhile()
        device.server.release()
        started.screen.ends(before)
        return device
    }

    private suspend fun ScreenViewModel<*, *, *>.ends(before: Set<Job>) =
        until({ "ended, but ${running - before} in $state" }) { before.containsAll(running) }

    @Test fun `no work of a screen goes on with the session of the next person`() = runBlocking {
        val wrong = coroutineScope {
            works.map { work ->
                async(Dispatchers.Default) {
                    val failure = runCatching { goesOn(work) }
                        .onFailure { ensureActive() }
                        .fold({ it }, { "$it" })
                    failure?.let { "${work.name}: $it" }
                }
            }.awaitAll().filterNotNull()
        }
        assertTrue(wrong.isEmpty(), wrong.joinToString("\n"))
    }

    /** What [work] sent with the session of the next person, or `null` for nothing. */
    private suspend fun goesOn(work: Work): String? {
        val stays = run(work) {}
        // It has gone out by the time the work ends, so the end of the work is late enough to look for a wrong one.
        check(work.later in stays.sentBy("ann").dropWhile { it != work.first }.drop(1)) {
            "never: ${work.later}, but ${stays.server.went.takeLast(8)}"
        }
        val leaves = run(work) {
            signOut()
            signIn("bob")
        }
        return leaves.sentBy("bob").takeIf { it.isNotEmpty() }?.toString()
    }

    private suspend fun Device.changePerson() {
        signOut()
        signIn("bob")
    }

    @Test fun `what is done in a screen the former person opened is not written for the next`() = runBlocking {
        val device = Device()
        device.signIn("ann")
        val space = device.sdk.space(BOTH_SPACE)
        val typed = device.editor()
        val renamed = device.editor()
        val item = with(device) { space.collections.itemViewModel(FIRST_TASK, "tasks").closedLater() }
        until({ "item ${item.state.value}" }) {
            item.state.value.phase == ItemPhase.CONTENT && item.state.value.page.status == PageStatus.READY
        }
        device.changePerson()
        val page = device.server.page

        withContext(Dispatchers.Main) {
            typed.type("Typed by ann")
            typed.onAction(NoteEditorAction.Flush)
            renamed.onAction(NoteEditorAction.SetTitle("Named by ann"))
            val opened = item.state.value.page
            item.onAction(ItemAction.Page.Save("Saved by ann", opened.version, opened.markdown))
        }
        until({ "typed ${typed.state.value}" }) { typed.state.value.problemFailure == FailureKind.UNAUTHORIZED }
        until({ "renamed ${renamed.state.value}" }) { renamed.state.value.problemFailure == FailureKind.UNAUTHORIZED }
        until({ "saved ${item.state.value.page}" }) { item.state.value.page.failure == FailureKind.UNAUTHORIZED }

        assertEquals(emptyList(), device.sentBy("bob"))
        assertEquals(page, device.server.page)
        // The next person's own screen writes as ever.
        val own = device.editor()
        withContext(Dispatchers.Main) {
            own.type("Typed by bob")
            own.onAction(NoteEditorAction.Flush)
        }
        until({ "bob's ${device.server.went}" }) { device.server.page.trim() == "Typed by bob" }
        assertTrue("PUT /api/items/$NOTE/page.md" in device.sentBy("bob"))
    }

    @Test fun `the wake settings of the next person stay as their session left them`() = runBlocking {
        // The iPhone shows the copy of the device and reads nothing, so there the screen sent nothing before.
        for ((underWay, reads) in listOf(false, true).flatMap { listOf(it to false, it to true) }) {
            val device = Device()
            device.signIn("ann")
            val former = if (reads) {
                device.wakeSettings()
            } else {
                with(device) { sdk.sleep.wakeSettingsViewModel().closedLater() }
            }
            val before = former.running
            suspend fun change() = withContext(Dispatchers.Main) {
                former.onAction(WakeSettingsAction.SetRequiresCode(true))
                former.onAction(WakeSettingsAction.AddCode("4006381333931"))
            }
            if (underWay) {
                device.server.hold(Regex("GET /api/items/settings"))
                change()
                device.server.isHeld()
            }
            device.changePerson()
            val own = device.wakeSettings()
            withContext(Dispatchers.Main) { own.onAction(WakeSettingsAction.AddCode("5901234123457")) }
            until({ "saved ${own.state.value}" }) { !own.state.value.saving }
            val theirs = device.wake.settings.value
            device.server.went.clear()
            if (underWay) device.server.release() else change()
            until({ "refused ${former.state.value}" }) { former.state.value.failure != null }
            former.ends(before)

            assertEquals(theirs, device.wake.settings.value, "under way: $underWay, read before: $reads")
            // Their own screen may read again meanwhile.
            val written = device.sentBy("bob").filter { it.startsWith("PATCH") }
            assertEquals(emptyList(), written, "under way: $underWay, read before: $reads")
        }
    }

    private suspend fun Device.wakeSettings(): WakeSettingsViewModel {
        val settings = sdk.sleep.wakeSettingsViewModel().closedLater()
        settings.onAction(WakeSettingsAction.Load)
        until({ "wake ${settings.state.value}" }) { settings.state.value.loaded }
        return settings
    }

    @Test fun `one session screen signs out each person with the session of their own`() = runBlocking {
        val device = Device()
        for (person in listOf("ann", "bob")) {
            device.signIn(person)
            device.pushes.save("push-$person")
            device.signOut()
            until({ "revoked ${device.server.went}" }) { device.sentBy(person).isNotEmpty() }
            assertEquals(listOf("POST /api/push-subscriptions/push-$person/revoke"), device.sentBy(person))
        }
    }

    @Test fun `a step of undo is made only for the person who made the change`() = runBlocking {
        val device = Device()
        device.signIn("ann")
        device.renamed("Ann 1")
        device.renamed("Ann 2")
        device.undo()
        until({ "undone ${device.server.name(FIRST_TASK)}" }) { device.server.name(FIRST_TASK) == "Ann 1" }

        // The account changes while the next step reads its item.
        device.server.hold(Regex("GET /api/items/$FIRST_TASK"))
        device.undo()
        device.server.isHeld()
        device.changePerson()
        device.server.release()
        // Undo runs one step after the other, so what it does for the next person comes after the end of the step.
        // The second round finds no step of theirs left but the one they make.
        repeat(2) { round ->
            device.server.went.clear()
            if (round > 0) device.undo()
            device.renamed("Bob")
            device.undo()
            until({ "undone ${device.server.name(FIRST_TASK)}" }) { device.server.name(FIRST_TASK) == "Ann 1" }
            val written = device.sentBy("bob").filter { it.startsWith("PATCH") }
            assertEquals(List(2) { "PATCH /api/items/$FIRST_TASK" }, written, "round $round")
        }
    }

    /** Renames a task in a list of its own, a change that undo takes back. */
    private suspend fun Device.renamed(name: String) {
        val tasks = sdk.tasksViewModel({ "2026-11-23" }, TasksStart()).closedLater()
        until({ "tasks ${tasks.state.value}" }) { tasks.state.value.phase == TasksPhase.CONTENT }
        withContext(Dispatchers.Main) { tasks.onAction(TasksAction.Rename(FIRST_TASK, name)) }
        withTimeout(WAIT_MILLIS) { sdk.undo.recorded.first() }
    }

    private suspend fun Device.undo() = withContext(Dispatchers.Main) { sdk.undo.undo() }

    @Test fun `an undo of a page that restores a subpage ends with the person who wrote it`() = runBlocking {
        for (changes in listOf(false, true)) {
            val device = Device()
            device.signIn("ann")
            device.server.page = "Garden\n\n$SUBPAGE_BLOCK\n"
            val told = CopyOnWriteArrayList<FailureKind>()
            val telling = launch { device.sdk.undo.failed.collect { told += it } }
            val editor = device.editor()
            withContext(Dispatchers.Main) {
                editor.onAction(NoteEditorAction.Delete(listOf(editor.state.value.blocks.last().id)))
                editor.onAction(NoteEditorAction.Flush)
            }
            withTimeout(WAIT_MILLIS) { device.sdk.undo.recorded.first() }
            editor.closeAndJoin()
            device.server.went.clear()
            device.server.hold(Regex("GET /api/items/$NOTE/page.md"))
            device.undo()
            device.server.isHeld()
            if (changes) device.changePerson()
            device.server.release()
            if (changes) {
                // The undo of their own comes after the end of the step of the other one.
                val name = device.server.name(FIRST_TASK)
                device.renamed("Bob")
                device.undo()
                until({ "undone ${device.server.name(FIRST_TASK)}" }) { device.server.name(FIRST_TASK) == name }
                val reads = Regex("GET .*|POST .*/(query|batch-read)")
                val written = device.sentBy("bob").filterNot { it.matches(reads) }
                assertEquals(List(2) { "PATCH /api/items/$FIRST_TASK" }, written)
                assertEquals("Garden", device.server.page.trim())
            } else {
                until({ "restored ${device.server.went}" }) { SUBPAGE in device.server.page }
                assertTrue("POST /api/trash/restore" in device.sentBy("ann"))
            }
            assertEquals(emptyList(), told)
            telling.cancel()
        }
    }

    @Test fun `a person who stays signed in goes on writing in an open screen`() = runBlocking {
        val device = Device()
        device.signIn("ann")
        val editor = device.editor()
        suspend fun goesOn(after: String) {
            withContext(Dispatchers.Main) {
                editor.type(after)
                editor.onAction(NoteEditorAction.Flush)
            }
            until({ "$after: ${device.server.page}, ${editor.state.value}" }) { device.server.page.trim() == after }
        }
        goesOn("Signed in")

        val reset = with(device) { sdk.passwordReset.viewModel(server.url, "link").closedLater() }
        withContext(Dispatchers.Main) { reset.onAction(PasswordResetAction.Submit("new secret 1", "new secret 1")) }
        until({ "reset ${reset.state.value}" }) { reset.state.value.phase == PasswordResetPhase.DONE }
        goesOn("A password was set with a link")

        val offers = with(device) { sdk.sharing.invitationsViewModel().closedLater() }
        until({ "offers ${offers.state.value}" }) { offers.state.value.invitations.isNotEmpty() }
        withContext(Dispatchers.Main) { offers.onAction(ProjectInvitationsAction.Accept("invitation")) }
        until({ "accepted ${device.server.went}" }) {
            "POST /api/space-invitations/invitation/accept" in device.sentBy("ann") &&
                offers.state.value.answeringId == null
        }
        goesOn("An invitation was accepted")

        val servers = with(device) { sdk.serverEnvironment.viewModel().closedLater() }
        withContext(Dispatchers.Main) { servers.onAction(ServerEnvironmentAction.Select(ServerEnvironment.PREVIEW)) }
        goesOn("The same server was picked")
        assertTrue(device.server.went.all { it.token == null || it.token == "ann" })

        // Another server ends the session, so nobody goes on there.
        val another = ServerEnvironmentAction.Select(ServerEnvironment.DEVELOPMENT)
        withContext(Dispatchers.Main) { servers.onAction(another) }
        until({ "left ${device.session.state.value}" }) {
            device.session.state.value.phase == SessionPhase.SIGNED_OUT &&
                servers.state.value.phase != ServerEnvironmentPhase.SWITCHING
        }
    }
}
