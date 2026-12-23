package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals

/** Random edits two devices made of one note, merged. */
class NoteMergeTypedTest {
    private var lastId = 0

    private fun id() = "b${++lastId}"

    private fun List<NoteBlock>.written(blockId: String?, text: String) =
        map { if (it.id == blockId) it.copy(runs = listOf(InlineRun(text))) else it }

    /** [blocks] after a few edits by [side], with the words it typed that are still there. */
    private fun edited(blocks: List<NoteBlock>, side: String, random: Random): Pair<List<NoteBlock>, List<String>> {
        var now = blocks
        val words = mutableListOf<String>()
        repeat(random.nextInt(1, 5)) { turn ->
            val block = now.random(random)
            val word = "$side$turn${side}x"
            when (random.nextInt(7)) {
                0, 1 -> {
                    words += word
                    now = now.written(block.id, "${block.plainText} $word".trim())
                }
                2, 3 -> {
                    val change = NoteTyping.enter(now, NoteCaret(block.id, block.plainText.length), ::id)
                    now = change.blocks
                    val into = now.first { it.id == change.caret?.blockId }
                    if (into.plainText.isEmpty() && random.nextInt(4) > 0) {
                        words += word
                        now = now.written(into.id, word)
                    }
                }
                4 -> now = NoteTyping.enter(now, NoteCaret(block.id, 0), ::id).blocks
                5 -> {
                    now = NoteStructure.delete(now, setOf(block.id), ::id)
                    words.removeAll { it in block.plainText }
                }
                else -> now = NoteStructure.toggleDone(now, block.id)
            }
        }
        return now to words
    }

    private fun wrongIn(seed: Int): String? {
        val random = Random(seed)
        lastId = 0
        val types = listOf(PageBlockType.TODO, PageBlockType.TEXT, PageBlockType.BULLET)
        val base = List(random.nextInt(1, 6)) {
            NoteBlock(id(), types.random(random), runs = listOf(InlineRun("row$it")).filter { random.nextInt(5) > 0 })
        }
        val (local, mine) = edited(base, "a", random)
        val (remote, theirs) = edited(base, "b", random)
        val (before, ours, others) = listOf(base, local, remote).map { NoteDocument.markdown(it) }
        val merged = NoteMerge.merge(before, ours, others)
        val wrong = (mine + theirs).filter { merged.split(it).size != 2 }
        return "seed $seed: $wrong\n--base\n$before\n--local\n$ours\n--remote\n$others\n--merged\n$merged"
            .takeIf { wrong.isNotEmpty() }
    }

    @Test fun `every word either side typed is in the merge once`() =
        assertEquals(emptyList(), (1..ROUNDS).mapNotNull { wrongIn(it) })

    private companion object {
        const val ROUNDS = 10_000
    }
}
