package cz.alldots.app.presentation

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.time.Duration.Companion.minutes

/**
 * A person typing in the editor of one device, which holds typed text back for [pause] ms before it sends it, as the
 * editor of the iPhone does, and drops what it holds when its block is gone.
 */
private class TypingPerson(
    private val vm: NoteEditorViewModel,
    private val scope: CoroutineScope,
    private val random: Random,
    private val pause: Long,
) {
    private var blockId = ""
    private var text = ""
    private var from = ""
    private var caret = 0
    private var timer: Job? = null

    /** The lines whose block was gone from the screen while they were typed in. */
    val lost = mutableListOf<String>()
    private var request = vm.state.value.caretRequest

    init {
        moveSomewhere()
    }

    fun shown() = vm.state.value.blocks.map { it.text() }

    fun follow(state: NoteEditorState) {
        if (state.caretRequest != request) {
            request = state.caretRequest
            state.caret?.let { edit(it.blockId) }
        }
        if (state.blocks.none { it.id == blockId }) lost += text
        if (timer == null) state.blocks.firstOrNull { it.id == blockId }?.let { show(it.text()) }
    }

    fun moveSomewhere() {
        flush()
        edit(vm.state.value.blocks.random(random).id)
    }

    fun enter() {
        flush()
        vm.onAction(NoteEditorAction.Enter(blockId, caret))
        follow(vm.state.value)
    }

    suspend fun type(word: String) = word.forEach { character ->
        text = text.take(caret) + character + text.drop(caret)
        caret += 1
        timer?.cancel()
        timer = scope.launch {
            delay(pause)
            flush()
        }
        delay(random.nextLong(5, 160))
    }

    private fun flush() {
        if (timer == null) return
        timer?.cancel()
        timer = null
        val before = runs(from)
        from = text
        vm.onAction(NoteEditorAction.SetRuns(blockId, runs(text), from = before))
        follow(vm.state.value)
    }

    private fun edit(id: String) {
        blockId = id
        text = vm.state.value.blocks.first { it.id == id }.text()
        from = text
        caret = text.length
    }

    /** Shows [now], with the caret behind the text it stood behind. */
    private fun show(now: String) {
        val behind = text.drop(caret)
        val stands = caret <= text.commonPrefixWith(now).length
        if (!stands) caret = if (now.endsWith(behind)) now.length - behind.length else minOf(caret, now.length)
        text = now
        from = now
    }

    private fun runs(text: String) = listOf(NoteEditorRun(text)).filter { text.isNotEmpty() }

    private fun NoteEditorBlock.text() = runs.joinToString("") { it.text }
}

/** Two editors with one page open, each typed in while the changes of the other reach it at any moment. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteTwoDevicesTest : MainDispatcherTest() {

    /** What went wrong with the words typed in the interleaving [seed] makes, or `null`. */
    private suspend fun TestScope.wrongIn(seed: Int): String? {
        val random = Random(seed)
        val pause = listOf(300L, 1_000L, 3_000L).random(random)
        val server = SharedNoteServer("- [ ] one\n- [ ] two\n- [ ] three\n- [ ] four", this, random)
        val editors = List(2) {
            val pages = DeviceNotePages(server, maxRounds = random.nextInt(1, 4))
            NoteEditorViewModel(
                NoteEditorSource.Page("p1", titleEditable = false),
                pages,
                FakeJournalRepository(),
                NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }),
                pages.changes,
            )
        }
        advanceUntilIdle()
        val people = editors.map { TypingPerson(it, this, random, if (random.nextBoolean()) 100 else 0) }
        val following = editors.zip(people) { vm, person -> launch { vm.state.collect(person::follow) } }
        val words = listOf("KRTL", "BD").map { word -> List(WORDS) { "$word$it" } }
        people.zip(words) { person, own ->
            launch {
                own.forEach { word ->
                    if (random.nextInt(3) == 0) person.moveSomewhere()
                    if (random.nextBoolean()) person.enter()
                    person.type(if (random.nextBoolean()) " $word" else word)
                    delay(random.nextLong(pause))
                }
            }
        }.forEach { it.join() }
        delay(1.minutes)
        val gone = people.flatMap { it.lost }
        val shown = people.map { it.shown() }
        following.forEach { it.cancel() }
        editors.forEach { it.close() }
        val wrong = words.flatten().filter { server.page.split(it).size != 2 }
        return "seed $seed: $wrong in\n${server.page}\nshown as $shown, gone $gone"
            .takeIf { wrong.isNotEmpty() || gone.isNotEmpty() || shown[0] != shown[1] }
    }

    @Test fun `every word typed on two devices at once is on both of them once`() =
        runTest(dispatcher, timeout = 10.minutes) {
            assertEquals(emptyList(), (1..ROUNDS).mapNotNull { wrongIn(it) })
        }

    private companion object {
        const val WORDS = 4
        const val ROUNDS = 1_000
    }
}
