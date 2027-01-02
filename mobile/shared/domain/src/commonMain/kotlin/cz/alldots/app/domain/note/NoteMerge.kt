package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun

/** Past this many cells of a comparison table, the local side is taken for what that table compares. */
const val NOTE_MERGE_MAX_CELLS = 4_000_000

/**
 * Merges what a device wrote in a note with what the server holds now, three ways against the version the device
 * last read (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md), so nothing either side
 * wrote is lost:
 * - Blocks are compared by their canonical Markdown alone. Blocks both sides kept unchanged are fixed points.
 * - Between fixed points, a stretch only one side changed takes that side's blocks; one both changed the same way is
 *   taken once; one they changed differently is paired block by block, a block one side left as it was with itself
 *   and the others with the most alike one: a block changed on both sides is merged (its type, indent, done, toggle
 *   and page id from the side that changed each, the local side when both did; its text by character), a block
 *   deleted on one side and changed on the other keeps the change, and the blocks one side added are kept, the local
 *   ones first. Each of those takes the place of at most one alike block the other side added there, the first one,
 *   so a line is there as often as on the side that added it more often. A block both sides wrote an unlike text in
 *   place of becomes two, the local one first.
 * - Text is merged by character, each with its inline style: a stretch only one side changed takes that side's
 *   characters; in one both changed stay those neither took away, with what each wrote where it wrote it.
 * - Past [NOTE_MERGE_MAX_CELLS] cells of a comparison table, the local side is taken for that part.
 * The result is canonical Markdown, and a block taken unchanged from one side keeps the lines that side had,
 * as [NoteDocument.markdown] writes them at their place.
 */
@Suppress("TooManyFunctions") // The merge and the base it starts from compare the same way.
object NoteMerge {
    /** One Markdown with the changes of [local] and of [remote] since [base]; a blank note holds no block. */
    fun merge(base: String, local: String, remote: String): String {
        val read = listOf(base, local, remote).mapIndexed { side, markdown ->
            var next = 0
            NoteDocument.parse(markdown) { "merge-$side-${++next}" }
        }
        val (baseRead, localRead, remoteRead) = read
        fun blocksOf(markdown: String, note: NoteRead) = if (markdown.isBlank()) emptyList() else note.blocks
        val blocks = threeWay(
            blocksOf(base, baseRead),
            blocksOf(local, localRead),
            blocksOf(remote, remoteRead),
            ::blockKey,
            ::conflictingBlocks,
        ) ?: localRead.blocks
        return NoteDocument.markdown(blocks, localRead.source + remoteRead.source)
    }

    /**
     * The base to [merge] with [remote] over when the device sent the text [sent], written over [base], and does not
     * know whether the server took it: [base] with every change that [sent] and [remote] made alike, so that the
     * device's own text does not come back as somebody else's. Both are compared with [sent], by the pairs [merge]
     * makes:
     * - A block of [sent] that [remote] holds unchanged stands in place of the one of [base] it was made of, or is
     *   added; an added one that it does not hold so is left out.
     * - A block of [base] that [sent] took away is left out when [remote] holds neither it nor one written on from it.
     * - In a block all three hold, each stretch of the text between two characters all three hold, and each of the
     *   type, indent, done, toggle and page id, is the one of [sent] where that of [remote] is the same as a whole.
     * - Where alike blocks or characters let the comparisons contradict each other and [remote] is as near to [base] as
     *   to [sent], [sent] was not taken, and [base] stays.
     * - Everything else stays as in [base], also past [NOTE_MERGE_MAX_CELLS] cells of a comparison table.
     */
    fun mergeBase(base: String, sent: String, remote: String): String {
        if (sent == remote) return sent
        val (baseRead, sentRead, remoteRead) = listOf(base, sent, remote).mapIndexed { side, markdown ->
            var next = 0
            val read = NoteDocument.parse(markdown) { "base-$side-${++next}" }
            if (markdown.isBlank()) NoteRead(emptyList(), read.source) else read
        }
        val blocks = Agreement(baseRead.blocks, sentRead.blocks, remoteRead.blocks).blocks()
        return if (blocks == null) base else NoteDocument.markdown(blocks, baseRead.source + sentRead.source)
    }

    /** What [sent], written over [base], and [remote] hold alike, for [mergeBase]. */
    private class Agreement(
        private val base: List<NoteBlock>,
        private val sent: List<NoteBlock>,
        private val remote: List<NoteBlock>,
    ) {
        /** [base] with the changes both made, or `null` when there are too many blocks to compare. */
        fun blocks(): List<NoteBlock>? {
            val (baseKeys, sentKeys, remoteKeys) = listOf(base, sent, remote).map { it.map(::blockKey) }
            val compared = Compared.of(baseKeys, sentKeys, remoteKeys)
            return if (compared?.isUntaken == true) base else compared?.let(::agreedBlocks)
        }

        private fun agreedBlocks(compared: Compared): List<NoteBlock> {
            val (sentInBase, sentInRemote, baseInRemote) = compared
            val toBase = (sentInBase + changedPairs(sentInBase, sent, base)).sortedBy { it.first }
            val toRemote = (sentInRemote + changedPairs(sentInRemote, sent, remote)).toMap()
            val unchanged = sentInRemote.toMap()
            // A block of the server that is a sent one is none of the base too.
            val taken = unchanged.values.toSet()
            val writtenOn = changedPairs(baseInRemote, base, remote)
                .filter { (before, after) -> after !in taken && isWrittenOn(base[before], remote[after]) }
            val left = (baseInRemote.filter { it.second !in taken } + writtenOn).toMap()

            val agreed = mutableListOf<NoteBlock>()
            var sentFrom = 0
            var baseFrom = 0
            (toBase + (sent.size to base.size)).forEach { (sentEnd, baseEnd) ->
                // Only what the server holds is in such a stretch, so the server's order is the one of both.
                val added = (sentFrom until sentEnd).mapNotNull { index -> unchanged[index]?.to(sent[index]) }
                val kept = (baseFrom until baseEnd).mapNotNull { index -> left[index]?.to(base[index]) }
                agreed += (added + kept).sortedBy { it.first }.map { it.second }
                if (sentEnd < sent.size) {
                    val (before, mine) = base[baseEnd] to sent[sentEnd]
                    val theirs = toRemote[sentEnd]?.let(remote::get)
                    agreed += when {
                        sentEnd in unchanged -> mine
                        theirs != null -> agreedBlock(before, mine, theirs)
                        else -> before
                    }
                }
                sentFrom = sentEnd + 1
                baseFrom = baseEnd + 1
            }
            return agreed
        }

        private fun isWrittenOn(before: NoteBlock, after: NoteBlock): Boolean =
            after.plainText.isNotEmpty() && isWrittenOnFrom(before.plainText, after.plainText)

        /** [before] with what [mine], the sent block, and [theirs], the server's, made of it alike. */
        private fun agreedBlock(before: NoteBlock, mine: NoteBlock, theirs: NoteBlock): NoteBlock = before.copy(
            type = agreed(before.type, mine.type, theirs.type),
            indent = agreed(before.indent, mine.indent, theirs.indent),
            done = agreed(before.done, mine.done, theirs.done),
            toggle = agreed(before.toggle, mine.toggle, theirs.toggle),
            pageId = agreed(before.pageId, mine.pageId, theirs.pageId),
            preservedType = agreed(before.preservedType, mine.preservedType, theirs.preservedType),
            runs = runsOf(agreedGlyphs(glyphs(before.runs), glyphs(mine.runs), glyphs(theirs.runs))),
        )

        private fun <T> agreed(before: T, mine: T, theirs: T): T = if (mine == theirs) mine else before

        /**
         * [before] with the stretches that [mine] and [theirs] hold alike between two characters all three hold. A
         * stretch is taken as a whole or not at all: letters that two different texts share would make a word nobody
         * wrote.
         */
        private fun agreedGlyphs(before: List<Glyph>, mine: List<Glyph>, theirs: List<Glyph>): List<Glyph> {
            val compared = Compared.of(before, mine, theirs)
            return if (compared == null || compared.isUntaken) before else stretches(before, mine, theirs, compared)
        }

        private fun stretches(
            before: List<Glyph>,
            mine: List<Glyph>,
            theirs: List<Glyph>,
            compared: Compared,
        ): List<Glyph> {
            val toBefore = compared.sentInBase.toMap()
            val toTheirs = compared.sentInRemote.toMap()
            val agreed = mutableListOf<Glyph>()
            var from = Triple(0, 0, 0)
            fun stretch(beforeEnd: Int, mineEnd: Int, theirsEnd: Int) {
                val written = mine.subList(from.second, mineEnd)
                val isAlike = written == theirs.subList(from.third, theirsEnd)
                agreed += if (isAlike) written else before.subList(from.first, beforeEnd)
            }
            mine.indices.forEach { index ->
                val inBefore = toBefore[index]
                val inTheirs = toTheirs[index]
                if (inBefore != null && inTheirs != null) {
                    stretch(inBefore, index, inTheirs)
                    agreed += mine[index]
                    from = Triple(inBefore + 1, index + 1, inTheirs + 1)
                }
            }
            stretch(before.size, mine.size, theirs.size)
            return agreed
        }
    }

    /** The pairs of the base, the sent text, which has [longer] more elements, and the server's. */
    private data class Compared(
        val sentInBase: List<Pair<Int, Int>>,
        val sentInRemote: List<Pair<Int, Int>>,
        val baseInRemote: List<Pair<Int, Int>>,
        val longer: Int,
    ) {
        /**
         * Whether the server's side is as near to the base as to the sent text while the comparisons contradict each
         * other: they pair one of its elements with one of each that are no pair. Of "comming" and the "coming" sent
         * for it, the server's "Please comming" holds another "m" for each.
         */
        val isUntaken: Boolean get() {
            val toBase = sentInBase.toMap()
            val toSent = sentInRemote.associate { (mine, theirs) -> theirs to mine }
            val contradicts = baseInRemote.any { (before, theirs) ->
                theirs in toSent && toBase[toSent[theirs]] != before
            }
            return contradicts && 2 * (sentInRemote.size - baseInRemote.size) <= longer
        }

        companion object {
            /** `null` when there is too much to compare. */
            fun <K> of(base: List<K>, sent: List<K>, remote: List<K>): Compared? {
                val (sentInBase, sentInRemote, baseInRemote) = listOf(sent to base, sent to remote, base to remote)
                    .map { (first, second) -> commonPairs(first, second) ?: return null }
                return Compared(sentInBase, sentInRemote, baseInRemote, longer = sent.size - base.size)
            }
        }
    }

    /**
     * [next] with the ids of the blocks of [previous] it holds unchanged, paired by the longest common subsequence of
     * their content, so an editor showing [next] keeps its caret and its state on those blocks; the lines [next] was
     * read from follow the renamed blocks. A changed block keeps the id of the one it was made of ([changedPairs]),
     * also when lines were added or taken away beside it: typing that the editor sends under that id while the change
     * is shown still reaches the line, and would be dropped under an id that is gone.
     */
    fun adopt(previous: List<NoteBlock>, next: NoteRead): NoteRead {
        val unchanged = commonPairs(previous.map(::blockKey), next.blocks.map(::blockKey)) ?: return next
        val pairs = unchanged + changedPairs(unchanged, previous, next.blocks)
        val renames = pairs.associate { (before, after) -> next.blocks[after].id to previous[before].id }
        val blocks = next.blocks.map { block -> renames[block.id]?.let { block.copy(id = it) } ?: block }
        return NoteRead(blocks, next.source.renamed(renames))
    }

    private fun conflictingBlocks(
        base: List<NoteBlock>,
        local: List<NoteBlock>,
        remote: List<NoteBlock>,
    ): List<NoteBlock> {
        val ours = aligned(base, local)
        val others = aligned(base, remote)
        val merged = mutableListOf<NoteBlock>()
        // The blocks each side added in front of the one at [index] of the base, behind the last one at its end.
        fun add(index: Int) {
            merged += ours.added[index]
            val unmatched = ours.added[index].map(::blockKey).toMutableList()
            merged += others.added[index].filterNot { unmatched.remove(blockKey(it)) }
        }
        base.forEachIndexed { index, before ->
            add(index)
            val mine = ours.paired[index]
            val theirs = others.paired[index]
            when {
                // Two different texts written in place of one line are two lines, not one line of both texts.
                mine != null && theirs != null && writtenApart(before, mine, theirs) -> merged += listOf(mine, theirs)
                mine != null && theirs != null -> merged += mergedBlock(before, mine, theirs)
                mine != null -> if (blockKey(mine) != blockKey(before)) merged += mine
                theirs != null -> if (blockKey(theirs) != blockKey(before)) merged += theirs
            }
        }
        add(base.size)
        return merged
    }

    /**
     * What one side made of a stretch of the base: the block it has for each one there ([paired], `null` for one it
     * deleted), and what it added in front of each and, last, at the end ([added]).
     */
    private class Aligned(val paired: List<NoteBlock?>, val added: List<List<NoteBlock>>)

    /** Pairs the blocks [side] left as they were, and the ones between two such pairs as [changedPairs] does. */
    private fun aligned(base: List<NoteBlock>, side: List<NoteBlock>): Aligned {
        val paired = MutableList<NoteBlock?>(base.size) { null }
        val added = MutableList(base.size + 1) { emptyList<NoteBlock>() }
        var sideFrom = 0
        val unchanged = commonPairs(base.map(::blockKey), side.map(::blockKey)).orEmpty()
        val pairs = unchanged + changedPairs(unchanged, base, side)
        (pairs.sortedBy { it.first } + (base.size to side.size)).forEach { (index, sideIndex) ->
            added[index] = side.subList(sideFrom, sideIndex)
            if (index < base.size) paired[index] = side[sideIndex]
            sideFrom = sideIndex + 1
        }
        return Aligned(paired, added)
    }

    /** Whether both sides wrote a text of their own in place of the one of [base], which may be empty. */
    private fun writtenApart(base: NoteBlock, local: NoteBlock, remote: NoteBlock): Boolean =
        listOf(local, remote).all { it.plainText.isNotEmpty() && !isWrittenOnFrom(base.plainText, it.plainText) } &&
            blockKey(local) != blockKey(remote)

    /**
     * The text of one line with what [local] and what [remote] made of [base], by character: for typing that an
     * editor held back while a change from elsewhere reached the line.
     */
    fun runs(base: List<InlineRun>, local: List<InlineRun>, remote: List<InlineRun>): List<InlineRun> =
        if (remote == base) local else mergedRuns(base, local, remote)

    private fun mergedBlock(base: NoteBlock, local: NoteBlock, remote: NoteBlock): NoteBlock = when {
        blockKey(local) == blockKey(base) -> remote
        blockKey(remote) == blockKey(base) -> local
        blockKey(local) == blockKey(remote) -> local
        else -> local.copy(
            type = changed(base.type, local.type, remote.type),
            indent = changed(base.indent, local.indent, remote.indent),
            done = changed(base.done, local.done, remote.done),
            toggle = changed(base.toggle, local.toggle, remote.toggle),
            pageId = changed(base.pageId, local.pageId, remote.pageId),
            preservedType = changed(base.preservedType, local.preservedType, remote.preservedType),
            runs = mergedRuns(base.runs, local.runs, remote.runs),
        )
    }

    /** The value a side changed, the local one when both did. */
    private fun <T> changed(base: T, local: T, remote: T): T = if (local != base) local else remote

    private fun mergedRuns(base: List<InlineRun>, local: List<InlineRun>, remote: List<InlineRun>): List<InlineRun> {
        val (before, mine, theirs) = listOf(base, local, remote).map(::glyphs)
        // A letter that a text written anew happens to share with the base is no place to put the other's text in at.
        val isAnew = listOf(mine, theirs).any { likeness(before.text(), it.text()) == 0 }
        val merged = when {
            mine == before -> theirs
            theirs == before || mine == theirs -> mine
            isAnew -> conflictingGlyphs(before, mine, theirs)
            else -> threeWay(before, mine, theirs, { it }, ::conflictingGlyphs)
        }
        return merged?.let(::runsOf) ?: local
    }

    /** A block as its own canonical Markdown, which compares everything the Markdown keeps of it. */
    private fun blockKey(block: NoteBlock): String = NoteDocument.markdown(listOf(block.copy(id = BLOCK_KEY_ID)))

    private const val BLOCK_KEY_ID = "key"
}

/** One character of a block's text (a surrogate pair stays one) with the inline style of its run. */
private data class Glyph(val text: String, val style: InlineRun)

/**
 * What two sides made of the characters [base] between two they both kept: those of the base neither took away, and
 * what each wrote where it wrote it. In one place the local text goes first, or the one that goes on with the word
 * before it.
 */
private fun conflictingGlyphs(base: List<Glyph>, local: List<Glyph>, remote: List<Glyph>): List<Glyph> {
    val mine = splice(base, local)
    val theirs = splice(base, remote)
    val remoteFirst = theirs.from < mine.from ||
        theirs.from == mine.from && theirs.written.goesOnWithWord() && !mine.written.goesOnWithWord()
    val (first, second) = if (remoteFirst) theirs to mine else mine to theirs
    fun kept(from: Int, until: Int) = (from until until)
        .filter { it !in first.from until first.until && it !in second.from until second.until }
        .map { base[it] }
    return kept(0, first.from) + first.written + kept(first.from, second.from) + second.written +
        kept(second.from, base.size)
}

/** One change of a text: [written] in place of its characters from [from] until [until]. */
private class Splice(val from: Int, val until: Int, val written: List<Glyph>)

/** How [side] came from [base]; a text unlike it was written anew, even where a character is the same. */
private fun splice(base: List<Glyph>, side: List<Glyph>): Splice {
    val shorter = minOf(base.size, side.size)
    var start = 0
    while (start < shorter && side[start] == base[start]) start += 1
    var end = 0
    while (end < shorter - start && side[side.lastIndex - end] == base[base.lastIndex - end]) end += 1
    if ((start + end) * 2 < shorter) return Splice(0, base.size, side)
    return Splice(start, base.size - end, side.subList(start, side.size - end))
}

private fun List<Glyph>.text() = joinToString("") { it.text }

/** Whether text put in here is written on to the word before it, not behind it. */
private fun List<Glyph>.goesOnWithWord() = firstOrNull()?.text?.first()?.isLetterOrDigit() == true

private fun glyphs(runs: List<InlineRun>): List<Glyph> = runs.flatMap { run ->
    val style = run.copy(text = "")
    val glyphs = mutableListOf<Glyph>()
    var index = 0
    while (index < run.text.length) {
        val pair = run.text[index].isHighSurrogate() && index + 1 < run.text.length &&
            run.text[index + 1].isLowSurrogate()
        val length = if (pair) 2 else 1
        glyphs += Glyph(run.text.substring(index, index + length), style)
        index += length
    }
    glyphs
}

private fun runsOf(glyphs: List<Glyph>): List<InlineRun> {
    val runs = mutableListOf<InlineRun>()
    glyphs.forEach { glyph ->
        val last = runs.lastOrNull()
        if (last != null && last.copy(text = "") == glyph.style) {
            runs[runs.lastIndex] = last.copy(text = last.text + glyph.text)
        } else {
            runs += glyph.style.copy(text = glyph.text)
        }
    }
    return runs
}

/**
 * A three-way merge of sequences: the elements both sides kept (by [key], the longest common subsequence against
 * [base]) are fixed points; between them a stretch only one side changed takes that side, one both changed alike is
 * taken once, and [conflict] decides the rest. `null` when a comparison would exceed [NOTE_MERGE_MAX_CELLS].
 */
private fun <T, K> threeWay(
    base: List<T>,
    local: List<T>,
    remote: List<T>,
    key: (T) -> K,
    conflict: (base: List<T>, local: List<T>, remote: List<T>) -> List<T>,
): List<T>? {
    val baseKeys = base.map(key)
    val toLocal = commonPairs(baseKeys, local.map(key))?.toMap()
    val toRemote = commonPairs(baseKeys, remote.map(key))?.toMap()
    if (toLocal == null || toRemote == null) return null
    val merged = mutableListOf<T>()
    var from = Triple(0, 0, 0)
    fun stretch(baseEnd: Int, localEnd: Int, remoteEnd: Int) {
        val before = base.subList(from.first, baseEnd)
        val mine = local.subList(from.second, localEnd)
        val theirs = remote.subList(from.third, remoteEnd)
        val (beforeKeys, mineKeys, theirsKeys) = Triple(before.map(key), mine.map(key), theirs.map(key))
        merged += when {
            mineKeys == beforeKeys -> theirs
            theirsKeys == beforeKeys || mineKeys == theirsKeys -> mine
            else -> conflict(before, mine, theirs)
        }
    }
    base.indices.forEach { index ->
        val inLocal = toLocal[index]
        val inRemote = toRemote[index]
        if (inLocal != null && inRemote != null) {
            stretch(index, inLocal, inRemote)
            merged += remote[inRemote]
            from = Triple(index + 1, inLocal + 1, inRemote + 1)
        }
    }
    stretch(base.size, local.size, remote.size)
    return merged
}

/**
 * The blocks of [base] that [side] changed, paired with what it made of them, around the [unchanged] pairs: in order,
 * and each with the block whose text starts and ends most alike, so a line added above a changed one is not taken for
 * it, and a line split in two with its first part. Two texts with less than half of the shorter one alike are two different lines, one taken away and the other
 * added, unless every line between two pairs was written anew: as many before as after are then paired in order.
 */
private fun changedPairs(
    unchanged: List<Pair<Int, Int>>,
    base: List<NoteBlock>,
    side: List<NoteBlock>,
): List<Pair<Int, Int>> {
    val pairs = mutableListOf<Pair<Int, Int>>()
    var first = 0
    var second = 0
    (unchanged + (base.size to side.size)).forEach { (firstEnd, secondEnd) ->
        val befores = base.subList(first, firstEnd).map { it.plainText }
        val afters = side.subList(second, secondEnd).map { it.plainText }
        pairs += likestPairs(befores, afters).map { (before, after) -> first + before to second + after }
        first = firstEnd + 1
        second = secondEnd + 1
    }
    return pairs
}

/**
 * The index pairs of a longest common subsequence of [first] and [second], in order; the shared start and end are
 * paired first and only the middle is compared in a table. `null` when that table would exceed
 * [NOTE_MERGE_MAX_CELLS].
 */
private fun <K> commonPairs(first: List<K>, second: List<K>): List<Pair<Int, Int>>? {
    var start = 0
    while (start < first.size && start < second.size && first[start] == second[start]) start += 1
    var firstEnd = first.size
    var secondEnd = second.size
    while (firstEnd > start && secondEnd > start && first[firstEnd - 1] == second[secondEnd - 1]) {
        firstEnd -= 1
        secondEnd -= 1
    }
    val rows = firstEnd - start
    val columns = secondEnd - start
    if (rows.toLong() * columns > NOTE_MERGE_MAX_CELLS) return null
    val middle = middlePairs(first.subList(start, firstEnd), second.subList(start, secondEnd))
        .map { (row, column) -> row + start to column + start }
    val head = (0 until start).map { it to it }
    val tail = (0 until first.size - firstEnd).map { firstEnd + it to secondEnd + it }
    return head + middle + tail
}

/** A longest common subsequence of [first] and [second] by a table of their suffixes. */
private fun <K> middlePairs(first: List<K>, second: List<K>): List<Pair<Int, Int>> {
    if (first.isEmpty() || second.isEmpty()) return emptyList()
    val width = second.size + 1
    val lengths = IntArray((first.size + 1) * width)
    for (row in first.indices.reversed()) {
        for (column in second.indices.reversed()) {
            lengths[row * width + column] = if (first[row] == second[column]) {
                lengths[(row + 1) * width + column + 1] + 1
            } else {
                maxOf(lengths[(row + 1) * width + column], lengths[row * width + column + 1])
            }
        }
    }
    val pairs = mutableListOf<Pair<Int, Int>>()
    var row = 0
    var column = 0
    while (row < first.size && column < second.size) {
        when {
            first[row] == second[column] -> {
                pairs += row to column
                row += 1
                column += 1
            }
            lengths[(row + 1) * width + column] >= lengths[row * width + column + 1] -> row += 1
            else -> column += 1
        }
    }
    return pairs
}
