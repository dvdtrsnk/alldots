package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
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
 * - A block is found by its content, a subpage by its page, wherever it stands; one that others changed is found among
 *   the new blocks at its place by most of its words. In a found block the change is made word by word, and what others
 *   changed of it stays.
 * - A block the change moved is moved as it is now.
 * - Where the note no longer holds what the change replaces, a block or a word, nothing is done there. Several blocks
 *   replaced together, as when a line is split or joined, are changed all together or not at all.
 * - A block that others put back already is not added once more, and neither is a subpage the note links elsewhere.
 * - A subpage's block that others changed is never taken away.
 */
private object NoteStep {

    /** A block with the Markdown it is written as: the [lines] it was read from while nothing changed it. */
    private class Written(val block: NoteBlock, lines: String? = null) {
        /** The canonical Markdown of the block, by which blocks are compared. */
        val content: String = NoteDocument.markdown(listOf(block))
        val markdown: String = lines ?: content

        /** What finds the block in a note others wrote in: the page of a subpage, which they may rename. */
        val identity: String = block.pageId ?: content
        val words: List<String> = wordRanges(block.plainText).map(block.plainText::substring).filter { it.isNotBlank() }
    }

    /** [current] with the change from [from] to [to] made in it; [current] itself when that changes nothing. */
    fun made(from: String, to: String, current: String): String {
        val old = blocksOf(from)
        val new = blocksOf(to)
        val now = blocksOf(current)
        val kept = Pairing.of(old.map { it.content }, new.map { it.content })
        val found = found(old, now)
        if (kept == null || found == null) return current
        val next = Change(old, new, now, kept, found).made()
        return if (next.map { it.content } == now.map { it.content }) current else markdownOf(next)
    }

    /** The change from [old] to [new], which share [kept], made in [now], where the blocks of [old] are [found]. */
    private class Change(
        private val old: List<Written>,
        private val new: List<Written>,
        private val now: List<Written>,
        private val kept: Pairing,
        private val found: Pairing,
    ) {
        private val edit = Edit(now)

        /** The blocks of [new] the change moved, each with its place in [old]. */
        private val moved: Map<Int, Int> =
            same(new, new.indices - kept.pairs.values.toSet(), old, old.indices - kept.pairs.keys) { it.identity }

        /** The blocks others wrote in the note, less each one that stood in for a block the change adds. */
        private val others = (now.indices - found.pairs.values.toSet()).map { now[it] }.toMutableList()

        fun made(): List<Written> {
            kept.stretches(old.size, new.size).forEach { (olds, news) ->
                val rows = rows(olds - moved.values.toSet(), news - moved.keys)
                val single = rows.size == 1 || rows.all { it.second == null } || rows.all { it.first == null }
                val makes = single || rows.mapNotNull { it.first }.all(::holds)
                val added = if (makes) rows.filterNot(::replace) else emptyList()
                val place = found.placeAfter(olds.last, now.size)
                (added.mapNotNull { it.second } + news.filter { it in moved }).sorted().forEach { add(it, place) }
            }
            moved.values.forEach { index -> found.pairs[index]?.let { edit.replace(it, null) } }
            return edit.result()
        }

        /**
         * Which of [olds] became which of [news], in order: the ones that share most of their words, and between two
         * such pairs the others at the same position. A block without a counterpart was taken away, or added.
         */
        private fun rows(olds: List<Int>, news: List<Int>): List<Pair<Int?, Int?>> {
            val rows = mutableListOf<Pair<Int?, Int?>>()
            var (oldRest, newRest) = olds to news
            (alike(old, olds, new, news).toList() + (null to null)).forEach { (one, other) ->
                val oldPart = oldRest.takeWhile { it != one }
                val newPart = newRest.takeWhile { it != other }
                for (position in 0 until maxOf(oldPart.size, newPart.size)) {
                    rows += oldPart.getOrNull(position) to newPart.getOrNull(position)
                }
                if (one != null) rows += one to other
                oldRest = oldRest.drop(oldPart.size + 1)
                newRest = newRest.drop(newPart.size + 1)
            }
            return rows
        }

        /**
         * Whether the note still holds every word of the block [index] of [old], or it is a subpage, whose caption
         * says nothing about the lines around it.
         */
        private fun holds(index: Int): Boolean {
            val before = old[index].block
            val place = found.pairs[index]
            return before.pageId != null ||
                place != null && Rewording(before.runs, emptyList(), now[place].block.runs).whole
        }

        /**
         * Changes the first block of [row] into the second where it stands, or takes it away without one. Answers
         * whether that was all; if not, the second block is still to be added: the change adds it, the first is an
         * empty line that is gone or that others wrote in, or it is a subpage others renamed, which stays.
         */
        private fun replace(row: Pair<Int?, Int?>): Boolean {
            val before = row.first?.let(old::get)
            val after = row.second?.let(new::get)
            val place = found.pairs[row.first]
            return when {
                before == null -> false
                place == null -> before.words.isNotEmpty()
                staysFor(before, after, now[place]) -> false
                else -> {
                    edit.replace(place, rewritten(before, after.takeUnless(::isLinked), now[place]))
                    true
                }
            }
        }

        /** Whether [now] is the subpage [before] that others renamed and [after] is not it. */
        private fun staysFor(before: Written, after: Written?, now: Written): Boolean =
            now.block.pageId != null && now.content != before.content && now.block.pageId != after?.block?.pageId

        /** Whether [block] is a subpage that others linked in the note already. */
        private fun isLinked(block: Written?): Boolean =
            others.any { it.block.pageId != null && it.block.pageId == block?.block?.pageId }

        private fun add(index: Int, place: Int) {
            val from = moved[index]
            val same = others.indexOfFirst { it.content == new[index].content }
            when {
                from != null -> found.pairs[from]?.let { at ->
                    rewritten(old[from], new[index], now[at])?.let { edit.add(place, it) }
                }
                isLinked(new[index]) -> Unit
                same >= 0 -> others.removeAt(same)
                else -> edit.add(place, new[index])
            }
        }
    }

    /** [now], the block [before] became, with the change from [before] to [after] made in it; `null` when it goes. */
    private fun rewritten(before: Written, after: Written?, now: Written): Written? = when {
        now.content == before.content -> after
        after?.content == before.content -> now
        after == null -> leftOf(now.block, Rewording(before.block.runs, emptyList(), now.block.runs).made())
        else -> Written(rewrittenBlock(before.block, after.block, now.block))
    }

    private fun rewrittenBlock(old: NoteBlock, new: NoteBlock, now: NoteBlock): NoteBlock {
        val type = if (now.type == old.type) new.type else now.type
        return now.copy(
            type = type,
            indent = if (now.indent == old.indent) new.indent else now.indent,
            done = if (now.done == old.done) new.done else now.done,
            toggle = if (now.toggle == old.toggle) new.toggle else now.toggle,
            pageId = new.pageId.takeIf { type == PageBlockType.PAGE },
            preservedType = if (now.preservedType == old.preservedType) new.preservedType else now.preservedType,
            runs = Rewording(old.runs, new.runs, now.runs).made(),
        )
    }

    /** The block [now] that goes, except for what others wrote in it: [runs], without the spaces around them. */
    private fun leftOf(now: NoteBlock, runs: List<InlineRun>): Written? {
        val text = runs.joinToString("") { it.text }
        if (text.isBlank()) return null
        val start = text.length - text.trimStart().length
        return Written(now.copy(runs = NoteRuns.slice(runs, start, text.trimEnd().length)))
    }

    /** Where the blocks of [old] are in [now], or `null` when the two are too long to compare. */
    private fun found(old: List<Written>, now: List<Written>): Pairing? {
        val unchanged = Pairing.of(old.map { it.identity }, now.map { it.identity }) ?: return null
        val moved = same(
            old,
            old.indices - unchanged.pairs.keys,
            now,
            now.indices - unchanged.pairs.values.toSet(),
        ) { it.identity }
        val changed = unchanged.stretches(old.size, now.size).map { (olds, news) ->
            alike(old, olds - moved.keys, now, news - moved.values.toSet())
        }
        return unchanged.with(changed.fold(moved) { pairs, more -> pairs + more })
    }

    /** The places [firsts] of [first] paired with the ones of [seconds] whose block of [second] has the same [key]. */
    private fun same(
        first: List<Written>,
        firsts: List<Int>,
        second: List<Written>,
        seconds: List<Int>,
        key: (Written) -> String,
    ): Map<Int, Int> {
        val left = seconds.toMutableList()
        return firsts.filter { first[it].words.isNotEmpty() }.mapNotNull { index ->
            val same = left.firstOrNull { key(second[it]) == key(first[index]) }
            same?.let {
                left -= it
                index to it
            }
        }.toMap()
    }

    /**
     * The places [olds] of [old] paired with the ones of [news] whose block of [new] it became, in the same order in
     * both: the one that shares the most words, and more than half of the shorter's.
     */
    private fun alike(old: List<Written>, olds: List<Int>, new: List<Written>, news: List<Int>): Map<Int, Int> {
        var free = news
        val pairs = mutableMapOf<Int, Int>()
        olds.forEach { index ->
            val best = free.maxByOrNull { shared(old[index], new[it]) }
            if (best != null && shared(old[index], new[best]) > 0) {
                pairs[index] = best
                free = free.filter { it > best }
            }
        }
        return pairs
    }

    /** How many words [new] has of [old], or 0 when it is not what [old] became; a subpage stays one by its page. */
    private fun shared(old: Written, new: Written): Int {
        val common = Pairing.of(old.words, new.words)?.pairs?.size ?: 0
        return when {
            old.block.pageId != new.block.pageId -> 0
            old.block.pageId != null -> common + 1
            common * 2 > minOf(old.words.size, new.words.size) -> common
            else -> 0
        }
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
}

/** The change of a text from [from] to [to], made word by word in [current], which others may have written in since. */
private class Rewording(from: List<InlineRun>, to: List<InlineRun>, private val current: List<InlineRun>) {
    private val old = wordsOf(from)
    private val new = wordsOf(to)
    private val now = wordsOf(current)
    private val kept = Pairing.of(old, new)
    private val found = Pairing.of(old, now)
    private val stretches = kept?.stretches(old.size, new.size).orEmpty()

    /** Whether [current] still holds every word the change replaces. */
    val whole: Boolean = kept != null && found != null && stretches.all { (olds, _) -> olds.all { it in found.pairs } }

    fun made(): List<InlineRun> {
        if (kept == null || found == null) return current
        val edit = Edit(now)
        stretches.forEach { (olds, news) ->
            val places = olds.mapNotNull { found.pairs[it] }
            if (places.size < olds.count()) return@forEach
            edit.add(places.firstOrNull() ?: found.placeAfter(olds.last, now.size), new.slice(news).flatten())
            // Around what others wrote between the words that go, the spaces stay.
            val together = places.isEmpty() || places.last() - places.first() == places.size - 1
            places.filter { together || !isBlank(now[it]) }.forEach { edit.replace(it, null) }
        }
        val made = edit.result().fold(emptyList(), NoteRuns::concat)
        val text = made.joinToString("") { it.text }
        return if (now.lastOrNull()?.let(::isBlank) == false) NoteRuns.slice(made, 0, text.trimEnd().length) else made
    }

    private fun isBlank(word: List<InlineRun>): Boolean = word.all { it.text.isBlank() }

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
