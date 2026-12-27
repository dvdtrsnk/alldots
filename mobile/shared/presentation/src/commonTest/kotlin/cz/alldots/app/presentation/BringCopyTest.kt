package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CopyPreview
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val spaceProject = item("p-shared", PROJECTS, "Chata")
private val eva = item("p-eva", PEOPLE_DB, "Eva")

@OptIn(ExperimentalCoroutinesApi::class)
class BringCopyTest : MainDispatcherTest() {
    private fun TestScope.screen(fixture: BringFixture, id: String, key: String, own: Tenant = S1_TENANT) =
        fixture.factory(own).itemViewModel(id, key).also { runCurrent() }

    private fun TestScope.choose(vm: ItemViewModel, key: String, id: String) {
        vm.onAction(ItemAction.Picker.Open(key))
        runCurrent()
        vm.onAction(ItemAction.Picker.Choose(id))
        runCurrent()
    }

    private fun projectPage() = BringFixture().apply {
        serve(spaceProject)
        reads.queryAnswer = { _, _ -> page(eva) }
    }

    private fun BringFixture.writes() = reads.calls.filter { it.startsWith("link:") || it.startsWith("set:") }

    @Test fun `the person's own are listed apart and only the confirmation brings one in`() = runTest(dispatcher) {
        listOf(CopyPreview(true, 2, 0), CopyPreview(false, 0, 0)).forEach { preview ->
            val fixture = projectPage()
            fixture.copies.previewAnswer = RepositoryResult.Content(preview)
            val vm = screen(fixture, "p-shared", "projects")

            vm.onAction(ItemAction.Picker.Open("people"))
            runCurrent()
            assertEquals(listOf("p-eva"), vm.state.value.picker?.candidates?.map { it.id })
            assertEquals(listOf("p-own"), vm.state.value.picker?.own?.map { it.id })
            vm.onAction(ItemAction.Picker.Choose("p-own"))
            runCurrent()

            val asked = BringQuestion(
                "Jana", BringKind.PERSON, preview.hasNotes, preview.companies, 0, BringPhase.ASKING,
            )
            assertEquals(asked, vm.state.value.bring)
            assertEquals(listOf("preview:p-shared:p-own"), fixture.copies.calls)
            assertEquals(emptyList(), fixture.writes())

            vm.onAction(ItemAction.ConfirmBring)
            runCurrent()
            assertEquals("bring:p-shared:p-own", fixture.copies.calls.last())
            assertEquals(1, fixture.writes().size)
            assertTrue(fixture.writes().single().endsWith(":people:copy"))
            assertNull(vm.state.value.bring)
            vm.close()
        }
    }

    @Test fun `only for me writes the person's own link and dismissing writes nothing`() = runTest(dispatcher) {
        listOf(
            ItemAction.LinkOnlyForMe to listOf("link:p-shared:people:p-own"),
            ItemAction.DismissBring to emptyList(),
        ).forEach { (answer, written) ->
            val fixture = projectPage()
            val vm = screen(fixture, "p-shared", "projects")
            choose(vm, "people", "p-own")

            vm.onAction(answer)
            runCurrent()

            assertEquals(written, fixture.writes(), "$answer")
            assertEquals(listOf("preview:p-shared:p-own"), fixture.copies.calls, "$answer")
            assertNull(vm.state.value.bring)
            vm.close()
        }
    }

    @Test fun `a link that failed after the copy was made is written again without a second copy`() =
        runTest(dispatcher) {
            val fixture = projectPage()
            fixture.reads.unitAnswer = { failure(FailureKind.UNAVAILABLE) }
            fixture.reads.setRelationAnswer = { failure(FailureKind.UNAVAILABLE) }
            val vm = screen(fixture, "p-shared", "projects")
            choose(vm, "people", "p-own")

            vm.onAction(ItemAction.ConfirmBring)
            runCurrent()
            assertEquals(BringPhase.FAILED, vm.state.value.bring?.phase)
            fixture.reads.unitAnswer = { RepositoryResult.Content(Unit) }
            fixture.reads.setRelationAnswer = { RepositoryResult.Content(Unit) }
            vm.onAction(ItemAction.ConfirmBring)
            runCurrent()

            assertEquals(1, fixture.copies.calls.count { it.startsWith("bring:") })
            assertEquals(2, fixture.writes().size)
            assertNull(vm.state.value.bring)
            vm.close()
        }

    @Test fun `without an answer to what would be brought nothing is asked or written`() = runTest(dispatcher) {
        val fixture = projectPage()
        fixture.copies.previewAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = screen(fixture, "p-shared", "projects")

        choose(vm, "people", "p-own")

        assertNull(vm.state.value.bring)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        assertEquals(emptyList(), fixture.writes())
        vm.close()
    }

    @Test fun `a viewer is offered none of their own`() = runTest(dispatcher) {
        val fixture = BringFixture(SpaceRole.VIEWER).apply {
            serve(spaceProject)
            reads.queryAnswer = { _, _ -> page(eva) }
        }
        fixture.access.refresh()
        val vm = screen(fixture, "p-shared", "projects")

        choose(vm, "people", "p-own")

        assertNull(vm.state.value.picker)
        assertNull(vm.state.value.bring)
        assertEquals(emptyList(), fixture.copies.calls)
        vm.close()
    }

    private fun TestScope.sheet(fixture: BringFixture): ItemDetailsViewModel {
        fixture.work.peopleAnswer = RepositoryResult.Content(listOf(EntityRef("p-eva", "Eva")))
        fixture.work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1").inSpace()) }
        val vm = fixture.work.factory(fixture.access, directoryOf(), choices = fixture.choices())
            .itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        return vm
    }

    @Test fun `the sheet asks too and links the copy or the person's own`() = runTest(dispatcher) {
        listOf(ItemDetailsAction.ConfirmBring, ItemDetailsAction.LinkOnlyForMe).forEach { answer ->
            val fixture = BringFixture()
            val vm = sheet(fixture)
            assertEquals(listOf("p-own"), vm.state.value.ownPersonChoices.map { it.id })

            vm.onAction(ItemDetailsAction.TogglePerson("p-own"))
            runCurrent()
            assertEquals(BringKind.PERSON, vm.state.value.bring?.kind)
            assertTrue(fixture.work.updates.isEmpty())
            vm.onAction(answer)
            runCurrent()

            val brought = answer == ItemDetailsAction.ConfirmBring
            val expected = if (brought) "bring:p-shared:p-own" else "linkOwn:t1:people:p-own"
            assertEquals(expected, fixture.copies.calls.last())
            assertEquals(brought, fixture.work.updates.isNotEmpty())
            vm.close()
        }
    }

    @Test fun `the sheet searches the person's own people at the repository`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val vm = sheet(fixture)
        vm.onAction(ItemDetailsAction.SearchOwnPeople("Jana"))
        runCurrent()
        assertEquals("Jana", fixture.copies.searches.last())
        assertEquals(listOf("p-own"), vm.state.value.ownPersonChoices.map { it.id })
        vm.onAction(ItemDetailsAction.SearchOwnPeople("missing"))
        runCurrent()
        assertTrue(vm.state.value.ownPersonChoices.isEmpty())
        vm.close()
    }

    @Test fun `the speaker menu searches the person's own people at the repository`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val vm = TranscriptViewModel(
            "tr-1", ScriptedTranscript(), LoggedPlayer(), access = fixture.access, choices = fixture.choices(),
        )
        runCurrent()
        vm.onAction(TranscriptAction.Speaker.OpenMenu(vm.state.value.segments.first().speaker))
        runCurrent()
        vm.onAction(TranscriptAction.Speaker.SearchOwnPeople("missing"))
        runCurrent()
        assertEquals("missing", fixture.copies.searches.last())
        assertTrue(vm.state.value.ownCandidates.isEmpty())
        vm.close()
    }

    @Test fun `sheet closure during bring or link still finishes the link`() = runTest(dispatcher) {
        for (holdBring in listOf(true, false)) {
            val gate = CompletableDeferred<Unit>()
            val fixture = BringFixture()
            if (holdBring) fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
            fixture.work.onUpdate = { item, _ ->
                if (!holdBring) gate.await()
                RepositoryResult.Content(item)
            }
            val vm = sheet(fixture)
            vm.onAction(ItemDetailsAction.TogglePerson("p-own"))
            runCurrent()
            vm.onAction(ItemDetailsAction.ConfirmBring)
            runCurrent()
            vm.close()
            gate.complete(Unit)
            runCurrent()
            assertEquals(1, fixture.work.updates.size)
            assertEquals(1, fixture.copies.calls.count { it.startsWith("bring:") })
        }
    }

    @Test fun `a failed sheet link reports failure and a retry reuses the copy`() = runTest(dispatcher) {
        val fixture = BringFixture()
        fixture.work.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = sheet(fixture)
        vm.onAction(ItemDetailsAction.TogglePerson("p-own"))
        runCurrent()
        vm.onAction(ItemDetailsAction.ConfirmBring)
        runCurrent()
        assertEquals(BringPhase.FAILED, vm.state.value.bring?.phase)
        fixture.work.onUpdate = { item, _ -> RepositoryResult.Content(item) }
        vm.onAction(ItemDetailsAction.ConfirmBring)
        runCurrent()
        assertNull(vm.state.value.bring)
        assertEquals(1, fixture.copies.calls.count { it.startsWith("bring:") })
        assertEquals(2, fixture.work.updates.size)
        vm.close()
    }

    @Test fun `a second sheet question waits until the first link is written`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val fixture = BringFixture()
        fixture.copies.ownAnswer = mapOf(
            "people" to listOf(
                target("p-own", "people", "Jana", Tenant.Personal),
                target("p-two", "people", "Eva", Tenant.Personal),
            ),
        )
        fixture.work.onUpdate = { item, _ ->
            gate.await()
            RepositoryResult.Content(item)
        }
        val vm = sheet(fixture)
        vm.onAction(ItemDetailsAction.TogglePerson("p-own"))
        runCurrent()
        vm.onAction(ItemDetailsAction.ConfirmBring)
        runCurrent()
        vm.onAction(ItemDetailsAction.TogglePerson("p-two"))
        runCurrent()
        assertEquals("Jana", vm.state.value.bring?.name)
        gate.complete(Unit)
        runCurrent()
        assertEquals("Eva", vm.state.value.bring?.name)
        assertEquals(1, fixture.work.updates.size)
        vm.close()
    }

    @Test fun `item picker reports own read failure and retries`() = runTest(dispatcher) {
        val fixture = projectPage()
        fixture.copies.ownFailure = FailureKind.UNAVAILABLE
        val vm = screen(fixture, "p-shared", "projects")
        vm.onAction(ItemAction.Picker.Open("people"))
        runCurrent()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.picker?.failure?.kind)
        fixture.copies.ownFailure = null
        vm.onAction(ItemAction.Picker.Search(""))
        runCurrent()
        assertEquals(listOf("p-own"), vm.state.value.picker?.own?.map { it.id })
        vm.close()
    }

    @Test fun `details picker reports own read failure and retries`() = runTest(dispatcher) {
        val fixture = BringFixture()
        fixture.copies.ownFailure = FailureKind.UNAVAILABLE
        val vm = sheet(fixture)
        assertEquals(ChoicesPhase.ERROR, vm.state.value.choices)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice?.kind)
        fixture.copies.ownFailure = null
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        assertEquals(listOf("p-own"), vm.state.value.ownPersonChoices.map { it.id })
        vm.close()
    }

    @Test fun `speaker picker reports own read failure and retries`() = runTest(dispatcher) {
        val fixture = BringFixture()
        fixture.copies.ownFailure = FailureKind.UNAVAILABLE
        val vm = TranscriptViewModel(
            "tr-1", ScriptedTranscript(), LoggedPlayer(), access = fixture.access, choices = fixture.choices(),
        )
        runCurrent()
        val speaker = vm.state.value.segments.first().speaker
        vm.onAction(TranscriptAction.Speaker.OpenMenu(speaker))
        runCurrent()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        fixture.copies.ownFailure = null
        vm.onAction(TranscriptAction.Speaker.OpenMenu(speaker))
        runCurrent()
        assertEquals(listOf("p-own"), vm.state.value.ownCandidates.map { it.personId })
        vm.close()
    }

    @Test fun `naming who speaks asks to bring the person in, with no link only for me`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val transcript = ScriptedTranscript()
        val vm = TranscriptViewModel(
            "tr-1",
            transcript,
            LoggedPlayer(),
            access = fixture.access,
            choices = fixture.choices(),
        )
        runCurrent()
        val speaker = vm.state.value.segments.first().speaker
        vm.onAction(TranscriptAction.Speaker.OpenMenu(speaker))
        runCurrent()
        assertEquals(listOf("p-own"), vm.state.value.ownCandidates.map { it.personId })

        vm.onAction(TranscriptAction.Speaker.Assign("p-own"))
        runCurrent()
        assertEquals(BringKind.PERSON, vm.state.value.bring?.kind)
        assertTrue(transcript.writes.isEmpty())
        vm.onAction(TranscriptAction.ConfirmBring)
        runCurrent()

        assertEquals(listOf("assign:$speaker:copy"), transcript.writes)
        vm.close()
    }

    @Test fun `closing a transcript during bring finishes the assignment without refreshing state`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
        val transcript = ScriptedTranscript()
        val vm = TranscriptViewModel(
            "tr-1", transcript, LoggedPlayer(), access = fixture.access, choices = fixture.choices(),
        )
        runCurrent()
        val speaker = vm.state.value.segments.first().speaker
        vm.onAction(TranscriptAction.Speaker.OpenMenu(speaker))
        runCurrent()
        vm.onAction(TranscriptAction.Speaker.Assign("p-own"))
        runCurrent()
        vm.onAction(TranscriptAction.ConfirmBring)
        runCurrent()
        vm.close()
        val closed = vm.state.value
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("assign:$speaker:copy"), transcript.writes)
        assertEquals(closed, vm.state.value)
    }

    @Test fun `a record added on the page of a shared project is asked about and brought without another link`() =
        runTest(dispatcher) {
            val fixture = BringFixture().apply { serve(spaceProject) }
            fixture.copies.previewAnswer = RepositoryResult.Content(CopyPreview(false, 0, 3))
            val vm = screen(fixture, "p-shared", "projects")

            choose(vm, "healthRecords", "h-own")
            val asked = BringQuestion("Allergy", BringKind.HEALTH_RECORD, false, 0, 3, BringPhase.ASKING)
            assertEquals(asked, vm.state.value.bring)
            vm.onAction(ItemAction.ConfirmBring)
            runCurrent()

            assertEquals("bring:p-shared:h-own", fixture.copies.calls.last())
            assertEquals(emptyList(), fixture.writes())
            vm.close()
        }

    private fun recordPage() = BringFixture().apply {
        serve(item("h-own", HEALTH_DB, "Allergy", Tenant.Personal))
        reads.queryAnswer = { database, _ ->
            if (database.key == "projects") {
                page(spaceProject)
            } else {
                page(item("t1", TASKS_DB, "Call"))
            }
        }
    }

    @Test fun `a shared project chosen for a record is asked about, a task of one is not`() = runTest(dispatcher) {
        listOf(
            ItemAction.ConfirmBring to "bring:p-shared:h-own",
            ItemAction.LinkOnlyForMe to "preview:p-shared:h-own",
        ).forEach { (answer, last) ->
            val fixture = recordPage()
            val vm = screen(fixture, "h-own", "healthRecords", Tenant.Personal)
            choose(vm, "projects", "p-shared")
            assertEquals(BringKind.HEALTH_RECORD, vm.state.value.bring?.kind)
            assertEquals(emptyList(), fixture.writes())

            vm.onAction(answer)
            runCurrent()

            assertEquals(last, fixture.copies.calls.last(), "$answer")
            assertEquals(answer == ItemAction.LinkOnlyForMe, fixture.writes().isNotEmpty(), "$answer")
            vm.close()
        }
        val fixture = recordPage()
        val vm = screen(fixture, "h-own", "healthRecords", Tenant.Personal)
        choose(vm, "tasks", "t1")
        assertNull(vm.state.value.bring)
        assertEquals(emptyList(), fixture.copies.calls)
        assertEquals(1, fixture.writes().size)
        vm.close()
    }

    @Test fun `without a connection a record is neither asked about nor linked`() = runTest(dispatcher) {
        val fixture = recordPage()
        fixture.copies.previewAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = screen(fixture, "h-own", "healthRecords", Tenant.Personal)

        choose(vm, "projects", "p-shared")

        assertNull(vm.state.value.bring)
        assertEquals(emptyList(), fixture.writes())
        vm.close()
    }

    @Test fun `a new record on the page of a shared project is the person's own and then asked about`() =
        runTest(dispatcher) {
            listOf(
                CollectionAction.ConfirmBring to "bring:p-shared:h-new",
                CollectionAction.LinkOnlyForMe to "linkOwn:p-shared:healthRecords:h-new",
                CollectionAction.DismissBring to "preview:p-shared:h-new",
            ).forEach { (answer, last) ->
                val fixture = BringFixture()
                val vm = fixture.factory()
                    .collectionViewModel(CollectionTarget.OfItem("healthRecords", "projects", "p-shared"))
                val effects = mutableListOf<CollectionEffect>()
                backgroundScope.launch { vm.effects.collect { effects += it } }
                runCurrent()

                vm.onAction(CollectionAction.Write.Create("Fever"))
                runCurrent()
                assertEquals(BringKind.HEALTH_RECORD, vm.state.value.bring?.kind)
                assertTrue(fixture.reads.creates.isEmpty())
                assertEquals("createRecord:Fever", fixture.copies.calls.first())
                vm.onAction(answer)
                runCurrent()

                assertEquals(last, fixture.copies.calls.last(), "$answer")
                assertEquals(listOf<CollectionEffect>(CollectionEffect.OpenItem("h-new", "healthRecords")), effects)
                vm.close()
            }
        }

    @Test fun `a shared project that cannot be read is not told to be missing`() = runTest(dispatcher) {
        val fixture = projectPage()
        fixture.work.projectTreeAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = screen(fixture, "p-shared", "projects")

        choose(vm, "people", "p-own")

        assertNull(vm.state.value.bring)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        assertEquals(emptyList(), fixture.copies.calls)
        vm.close()
    }

    @Test fun `an own link that fails unexpectedly is told`() = runTest(dispatcher) {
        val fixture = projectPage()
        fixture.reads.unitAnswer = { error("boom") }
        fixture.reads.setRelationAnswer = { error("boom") }
        val vm = screen(fixture, "p-shared", "projects")
        choose(vm, "people", "p-own")

        vm.onAction(ItemAction.LinkOnlyForMe)
        runCurrent()

        assertNotNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a copy that was refused links nothing and the next confirmation asks for it again`() =
        runTest(dispatcher) {
            val fixture = projectPage()
            fixture.copies.bringAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            val vm = screen(fixture, "p-shared", "projects")
            choose(vm, "people", "p-own")

            vm.onAction(ItemAction.ConfirmBring)
            runCurrent()
            assertEquals(BringPhase.FAILED, vm.state.value.bring?.phase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
            assertEquals(emptyList(), fixture.writes())
            fixture.copies.bringAnswer = RepositoryResult.Content(ItemAddress("copy", S1_TENANT))
            vm.onAction(ItemAction.ConfirmBring)
            runCurrent()

            assertEquals(2, fixture.copies.calls.count { it.startsWith("bring:") })
            assertEquals(1, fixture.writes().size)
            assertNull(vm.state.value.bring)
            vm.close()
        }

    private fun TestScope.records(fixture: BringFixture, effects: MutableList<CollectionEffect>): CollectionViewModel {
        val vm = fixture.factory()
            .collectionViewModel(CollectionTarget.OfItem("healthRecords", "projects", "p-shared"))
        backgroundScope.launch { vm.effects.collect { effects += it } }
        runCurrent()
        return vm
    }

    private fun TestScope.create(vm: CollectionViewModel, title: String) {
        vm.onAction(CollectionAction.Write.Create(title))
        runCurrent()
    }

    private fun opened(id: String): CollectionEffect = CollectionEffect.OpenItem(id, "healthRecords")

    @Test fun `an own link on its way is not cancelled by the next question`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("linkOwn:")) gate.await() }
        val effects = mutableListOf<CollectionEffect>()
        val vm = records(fixture, effects)
        create(vm, "Fever")
        vm.onAction(CollectionAction.LinkOnlyForMe)
        runCurrent()

        create(vm, "Cold")
        vm.onAction(CollectionAction.DismissBring)
        gate.complete(Unit)
        runCurrent()

        assertTrue("linkOwn:p-shared:healthRecords:h-new" in fixture.copies.answered)
        assertEquals(setOf(opened("h-new"), opened("h-new2")), effects.toSet())
        vm.close()
    }

    @Test fun `a question replaced by a newer one still ends`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val effects = mutableListOf<CollectionEffect>()
        val vm = records(fixture, effects)
        create(vm, "Fever")

        create(vm, "Cold")

        assertEquals("Cold", vm.state.value.bring?.name)
        assertEquals(listOf(opened("h-new")), effects)
        vm.close()
    }

    @Test fun `a question asked while a copy is brought follows it`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
        val effects = mutableListOf<CollectionEffect>()
        val vm = records(fixture, effects)
        create(vm, "Fever")
        vm.onAction(CollectionAction.ConfirmBring)
        runCurrent()

        create(vm, "Cold")
        assertEquals("Fever", vm.state.value.bring?.name)
        gate.complete(Unit)
        runCurrent()

        assertEquals("Cold", vm.state.value.bring?.name)
        assertEquals(listOf(opened("h-new")), effects)
        vm.close()
    }

    private fun TestScope.transcriptScreen(fixture: BringFixture, transcript: ScriptedTranscript) =
        TranscriptViewModel("tr-1", transcript, LoggedPlayer(), access = fixture.access, choices = fixture.choices())
            .also { runCurrent() }

    private fun TestScope.name(vm: TranscriptViewModel, speaker: String) {
        vm.onAction(TranscriptAction.Speaker.OpenMenu(speaker))
        runCurrent()
        vm.onAction(TranscriptAction.Speaker.Assign("p-own"))
        runCurrent()
    }

    @Test fun `the voice is named also while another change of the transcript runs`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var held = true
        val transcript = ScriptedTranscript(
            write = {
                if (held) {
                    held = false
                    gate.await()
                }
                RepositoryResult.Content(Unit)
            },
        )
        val vm = transcriptScreen(BringFixture(), transcript)
        val speaker = vm.state.value.segments.first().speaker
        name(vm, speaker)
        vm.onAction(TranscriptAction.AddTask(vm.state.value.actionItems.first().id))
        runCurrent()

        vm.onAction(TranscriptAction.ConfirmBring)
        gate.complete(Unit)
        runCurrent()

        assertTrue("assign:$speaker:copy" in transcript.writes, transcript.writes.toString())
        assertNull(vm.state.value.bring)
        vm.close()
    }

    @Test fun `a second voice chosen meanwhile does not take the first one's person`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
        val transcript = ScriptedTranscript()
        val vm = transcriptScreen(fixture, transcript)
        val (first, second) = vm.state.value.segments.map { it.speaker }.distinct()
        name(vm, first)
        vm.onAction(TranscriptAction.ConfirmBring)
        runCurrent()

        name(vm, second)
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("assign:$first:copy"), transcript.writes)
        vm.close()
    }

    @Test fun `own targets that fail unexpectedly fail the picker`() = runTest(dispatcher) {
        val fixture = projectPage()
        fixture.copies.beforeAnswer = { if (it.startsWith("own:")) error("boom") }
        val vm = screen(fixture, "p-shared", "projects")

        vm.onAction(ItemAction.Picker.Open("people"))
        runCurrent()

        assertNotNull(vm.state.value.picker?.failure)
        vm.close()

        val transcript = transcriptScreen(fixture, ScriptedTranscript())
        transcript.onAction(TranscriptAction.Speaker.OpenMenu(transcript.state.value.segments.first().speaker))
        runCurrent()
        assertNotNull(transcript.state.value.writeFailure)
        transcript.close()
    }

    private fun TestScope.flow(
        fixture: BringFixture,
        scope: CoroutineScope = backgroundScope,
        shown: (BringQuestion?) -> Unit,
    ) = BringCopyFlow(scope, fixture.choices(), fixture.copies, shown) {}

    private fun request(id: String, linked: MutableList<String>, finished: MutableList<String>) = BringRequest(
        itemId = id,
        name = id,
        kind = BringKind.PERSON,
        spaceId = "s1",
        projectId = "p-shared",
        link = {
            linked += id
            RepositoryResult.Content(Unit)
        },
        onlyForMe = { RepositoryResult.Content(Unit) },
        finished = { finished += id },
    )

    @Test fun `a question that waited behind a failed one is asked also after only for me`() = runTest(dispatcher) {
        val fixture = projectPage()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
        fixture.copies.bringAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        var shown: BringQuestion? = null
        val finished = mutableListOf<String>()
        val flow = flow(fixture) { shown = it }
        flow.ask(request("a", mutableListOf(), finished))
        runCurrent()
        flow.confirm()
        flow.ask(request("b", mutableListOf(), finished))
        gate.complete(Unit)
        runCurrent()
        assertEquals("a" to BringPhase.FAILED, shown?.name to shown?.phase)

        flow.onlyForMe()
        runCurrent()

        assertEquals("b" to BringPhase.ASKING, shown?.name to shown?.phase)
        assertEquals(listOf("a"), finished)
    }

    @Test fun `a newer question ends the one that waited behind a failed one`() = runTest(dispatcher) {
        val fixture = projectPage()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
        fixture.copies.bringAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val finished = mutableListOf<String>()
        val flow = flow(fixture) {}
        flow.ask(request("a", mutableListOf(), finished))
        runCurrent()
        flow.confirm()
        flow.ask(request("b", mutableListOf(), finished))
        gate.complete(Unit)
        runCurrent()

        flow.ask(request("c", mutableListOf(), finished))
        runCurrent()

        assertEquals(setOf("a", "b"), finished.toSet())
    }

    @Test fun `a confirmed copy is brought and linked also when the screen closes meanwhile`() = runTest(dispatcher) {
        val fixture = projectPage()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
        val linked = mutableListOf<String>()
        val screen = CoroutineScope(Job() + dispatcher)
        val flow = flow(fixture, screen) {}
        flow.ask(request("a", linked, mutableListOf()))
        runCurrent()
        flow.confirm()
        runCurrent()

        screen.cancel()
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("a"), linked)
    }
}
