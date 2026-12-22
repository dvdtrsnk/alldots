package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NOTE_MERGE_MAX_CELLS
import cz.alldots.app.domain.note.NoteBlock
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NotePageRepository
import cz.alldots.app.domain.note.NoteRuns

/**
 * Stores what the note editor wrote to a page in the undo center: the Markdown before and after each write. Undo and
 * redo make the change between the two in the page as it is then ([NoteStep]), so what anyone wrote since stays.
 */
internal class NoteUndo(private val pages: NotePageRepository, private val center: UndoCenter) {

    /** Stores the write that turned [before], the Markdown it was edited from, into [after], the Markdown sent. */
    fun written(itemId: String, before: String, after: String) {
        if (before == after) return
        val step = Step(itemId, before, after)
        center.record(UndoKind.EDIT_NOTE, undo = step::undo, redo = step::redo)
    }

    fun renamed(itemId: String, before: String, after: String) {
        center.record(
            UndoKind.EDIT_NOTE,
            undo = { pages.rename(itemId, before) },
            redo = { pages.rename(itemId, after) },
        )
    }

    /**
     * One write and its two sides. Each undo and redo leaves the page it found and the page it made as the sides, so
     * the next one takes back exactly what this one did, which is nothing when the page no longer held the change.
     */
    private inner class Step(private val itemId: String, private var before: String, private var after: String) {

        suspend fun undo(): RepositoryResult<Unit> = make(from = after, to = before) { found, made ->
            after = found
            before = made
        }

        suspend fun redo(): RepositoryResult<Unit> = make(from = before, to = after) { found, made ->
            before = found
            after = made
        }

        private suspend fun make(
            from: String,
            to: String,
            done: (found: String, made: String) -> Unit,
        ): RepositoryResult<Unit> = when (val read = pages.read(itemId)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> {
                val current = read.value.markdown
                val next = if (current == from) to else NoteStep.made(from, to, current)
                val answer = if (next == current) {
                    RepositoryResult.Content(Unit)
                } else {
                    pages.replace(itemId, next, read.value.etag, current).answered()
                }
                answer.also { if (it is RepositoryResult.Content) done(current, next) }
            }
        }
    }

    private fun RepositoryResult<PageWrite>.answered(): RepositoryResult<Unit> = when (this) {
        is RepositoryResult.Failure -> this
        is RepositoryResult.Content -> when (value) {
            PageWrite.Conflict -> RepositoryResult.Failure(FailureKind.REJECTED)
            is PageWrite.Saved, is PageWrite.Merged, PageWrite.Kept -> RepositoryResult.Content(Unit)
        }
    }
}

/**
 * Makes the change between two versions of a note in a third one, which others may have written in since. Unlike a
 * merge, which keeps what both sides wrote, it takes away what the change takes away, and it touches nothing else:
 * - A block is found by its content, wherever it stands; one that others changed is found among the new blocks at its
 *   place by most of its words. In a found block the change is made word by word, and what others changed of it stays.
 * - Where the note no longer holds what the change replaces, a block or a word, nothing is done there.
 * - A subpage's block that others changed is never taken away.
 */
private object NoteStep {

    /** A block with the Markdown it is written as: the [lines] it was read from while nothing changed it. */
    private class Written(val block: NoteBlock, lines: String? = null) {
        /** The canonical Markdown of the block, by which blocks are compared. */
        val content: String = NoteDocument.markdown(listOf(block))
        val markdown: String = lines ?: content
        val words: List<String> = wordRanges(block.plainText).map(block.plainText::substring).filter { it.isNotBlank() }
    }

    /** [current] with the change from [from] to [to] made in it; [current] itself when that changes nothing. */
    fun made(from: String, to: String, current: String): String {
        val old = blocksOf(from)
        val new = blocksOf(to)
        val now = blocksOf(current)
        val kept = Pairing.of(old.map { it.content }, new.map { it.content })
        val unchanged = Pairing.of(old.map { it.content }, now.map { it.content })
        if (kept == null || unchanged == null) return current
        val found = unchanged.with(changedByOthers(old, now, unchanged))
        val edit = Edit(now)
        kept.stretches(old.size, new.size).forEach { (olds, news) ->
            olds.forEachIndexed { offset, index ->
                val place = found.pairs[index]
                val after = if (offset < news.count()) new[news.first + offset] else null
                if (place != null) edit.replace(place, rewritten(old[index], after, now[place]))
            }
            // An added block needs only its neighbors; beside replaced ones it needs one of them to be there still.
            val holds = olds.isEmpty() || olds.any { it in found.pairs }
            news.forEachIndexed { offset, index ->
                val replaced = if (offset < olds.count()) olds.first + offset else null
                // An empty line that is gone, or that others wrote in, gets its text back as a line of its own.
                val adds = if (replaced == null) holds else replaced !in found.pairs && old[replaced].words.isEmpty()
                if (adds) edit.add(found.placeAfter(replaced ?: olds.last, now.size), new[index])
            }
        }
        val next = edit.result()
        return if (next.map { it.content } == now.map { it.content }) current else markdownOf(next)
    }

    /** [now], the block [before] became, with the change from [before] to [after] made in it; `null` when it goes. */
    private fun rewritten(before: Written, after: Written?, now: Written): Written? = when {
        now.content == before.content -> after
        now.block.pageId != null && now.block.pageId != after?.block?.pageId -> now
        after == null -> leftOf(now.block, rewrittenRuns(before.block.runs, emptyList(), now.block.runs))
        else -> Written(rewrittenBlock(before.block, after.block, now.block))
    }

    private fun rewrittenBlock(old: NoteBlock, new: NoteBlock, now: NoteBlock): NoteBlock = now.copy(
        type = if (now.type == old.type) new.type else now.type,
        indent = if (now.indent == old.indent) new.indent else now.indent,
        done = if (now.done == old.done) new.done else now.done,
        toggle = if (now.toggle == old.toggle) new.toggle else now.toggle,
        preservedType = if (now.preservedType == old.preservedType) new.preservedType else now.preservedType,
        runs = rewrittenRuns(old.runs, new.runs, now.runs),
    )

    /** The block [now] that goes, except for what others wrote in it: [runs], without the spaces around them. */
    private fun leftOf(now: NoteBlock, runs: List<InlineRun>): Written? {
        val text = runs.joinToString("") { it.text }
        if (text.isBlank()) return null
        val start = text.length - text.trimStart().length
        return Written(now.copy(runs = NoteRuns.slice(runs, start, text.trimEnd().length)))
    }

    private fun rewrittenRuns(from: List<InlineRun>, to: List<InlineRun>, current: List<InlineRun>): List<InlineRun> {
        val (old, new, now) = listOf(from, to, current).map(::wordsOf)
        val kept = Pairing.of(old, new)
        val found = Pairing.of(old, now)
        if (kept == null || found == null) return current
        val edit = Edit(now)
        kept.stretches(old.size, new.size).forEach { (olds, news) ->
            if (olds.all { it in found.pairs }) {
                edit.add(found.placeAfter(olds.first - 1, now.size), new.slice(news).flatten())
                olds.forEach { edit.replace(found.pairs.getValue(it), null) }
            }
        }
        return edit.result().fold(emptyList(), NoteRuns::concat)
    }

    /**
     * The blocks of [old] that others changed, by [unchanged] not in [now], paired with what they became: of the new
     * blocks between the same unchanged ones, the one that shares the most words, and more than half of the shorter's.
     */
    private fun changedByOthers(old: List<Written>, now: List<Written>, unchanged: Pairing): Map<Int, Int> {
        val changed = mutableMapOf<Int, Int>()
        unchanged.stretches(old.size, now.size).forEach { (olds, news) ->
            var next = news.first
            olds.forEach { index ->
                val best = (next..news.last).maxByOrNull { shared(old[index], now[it]) }
                if (best != null && shared(old[index], now[best]) > 0) {
                    changed[index] = best
                    next = best + 1
                }
            }
        }
        return changed
    }

    /** How many words [now] has of [old], or 0 when it is not what [old] became. */
    private fun shared(old: Written, now: Written): Int {
        if (old.block.pageId != now.block.pageId) return 0
        val common = Pairing.of(old.words, now.words)?.pairs?.size ?: 0
        return if (common * 2 > minOf(old.words.size, now.words.size)) common else 0
    }

    private fun blocksOf(markdown: String): List<Written> {
        if (markdown.isBlank()) return emptyList()
        var next = 0
        val read = NoteDocument.parse(markdown) { "step-${++next}" }
        return read.blocks.map { Written(it, NoteDocument.markdown(listOf(it), read.source)) }
    }

    /** The Markdown of [blocks], with a blank line between two of them unless both are list items. */
    private fun markdownOf(blocks: List<Written>): String = buildString {
        blocks.forEachIndexed { index, written ->
            if (index > 0) append(if (written.block.isList && blocks[index - 1].block.isList) "\n" else "\n\n")
            append(written.markdown)
        }
    }

    /** The words of [runs] and the single characters between them, each with its format. */
    private fun wordsOf(runs: List<InlineRun>): List<List<InlineRun>> =
        wordRanges(runs.joinToString("") { it.text }).map { NoteRuns.slice(runs, it.first, it.last + 1) }
}

/** Where the words of [text] and the single characters between them are; a surrogate pair is one character. */
private fun wordRanges(text: String): List<IntRange> {
    val starts = text.indices.filter { index ->
        val before = text.getOrNull(index - 1)
        val inWord = before?.isLetterOrDigit() == true && text[index].isLetterOrDigit()
        val inPair = before?.isHighSurrogate() == true && text[index].isLowSurrogate()
        !inWord && !inPair
    }
    return starts.zip(starts.drop(1) + text.length) { start, end -> start until end }
}

/** Changes to the list [now], each named by a place in it as it was; [result] is the list with all of them made. */
private class Edit<T : Any>(private val now: List<T>) {
    private val replaced = mutableMapOf<Int, T?>()
    private val added = mutableMapOf<Int, List<T>>()

    /** Puts [value] at [place], or nothing when it is `null`. */
    fun replace(place: Int, value: T?) {
        replaced[place] = value
    }

    /** Adds [value] before [place], after what was added there earlier. */
    fun add(place: Int, value: T) {
        added[place] = added[place].orEmpty() + value
    }

    fun result(): List<T> = (0..now.size).flatMap { place ->
        added[place].orEmpty() + listOfNotNull(if (place in replaced) replaced[place] else now.getOrNull(place))
    }
}

/** Which elements of one list are which of another: [pairs] of their places, in the same order in both. */
private class Pairing(val pairs: Map<Int, Int>) {

    fun with(more: Map<Int, Int>) = Pairing((pairs + more).entries.sortedBy { it.key }.associate { it.toPair() })

    /** The stretches of both lists between two pairs where at least one of them holds something. */
    fun stretches(firstSize: Int, secondSize: Int): List<Pair<IntRange, IntRange>> {
        var first = 0
        var second = 0
        return (pairs.toList() + (firstSize to secondSize)).mapNotNull { (firstEnd, secondEnd) ->
            val stretch = (first until firstEnd) to (second until secondEnd)
            first = firstEnd + 1
            second = secondEnd + 1
            stretch.takeUnless { it.first.isEmpty() && it.second.isEmpty() }
        }
    }

    /**
     * The place in the second list right after the element [index] of the first, or after the nearest one before it
     * that the second list has; without one, right before the first element it has, and at the end when it has none.
     */
    fun placeAfter(index: Int, secondSize: Int): Int =
        pairs.entries.lastOrNull { it.key <= index }?.let { it.value + 1 } ?: pairs.values.firstOrNull() ?: secondSize

    companion object {
        /** The longest common subsequence of both lists, or `null` past [NOTE_MERGE_MAX_CELLS] cells of its table. */
        fun <T> of(first: List<T>, second: List<T>): Pairing? {
            val start = first.zip(second).takeWhile { (one, other) -> one == other }.size
            val firstRest = first.drop(start)
            val secondRest = second.drop(start)
            val fromEnd = firstRest.asReversed().zip(secondRest.asReversed())
            val end = fromEnd.takeWhile { (one, other) -> one == other }.size
            val firstMiddle = firstRest.dropLast(end)
            val secondMiddle = secondRest.dropLast(end)
            if (firstMiddle.size.toLong() * secondMiddle.size > NOTE_MERGE_MAX_CELLS) return null
            val head = (0 until start).map { it to it }
            val middle = common(firstMiddle, secondMiddle).map { (one, other) -> one + start to other + start }
            val tail = (0 until end).map { first.size - end + it to second.size - end + it }
            return Pairing((head + middle + tail).toMap())
        }

        private fun <T> common(first: List<T>, second: List<T>): List<Pair<Int, Int>> {
            val lengths = Array(first.size + 1) { IntArray(second.size + 1) }
            for (row in first.indices.reversed()) {
                for (column in second.indices.reversed()) {
                    lengths[row][column] = if (first[row] == second[column]) {
                        lengths[row + 1][column + 1] + 1
                    } else {
                        maxOf(lengths[row + 1][column], lengths[row][column + 1])
                    }
                }
            }
            val pairs = mutableListOf<Pair<Int, Int>>()
            var row = 0
            var column = 0
            while (row < first.size && column < second.size) {
                when {
                    first[row] == second[column] -> pairs += row++ to column++
                    lengths[row + 1][column] >= lengths[row][column + 1] -> row += 1
                    else -> column += 1
                }
            }
            return pairs
        }
    }
}
