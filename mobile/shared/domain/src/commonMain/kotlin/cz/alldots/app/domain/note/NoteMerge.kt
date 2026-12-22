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
 *   ones first. A block both sides wrote an unlike text in place of becomes two, the local one first.
 * - Text is merged by character, each with its inline style: a stretch only one side changed takes that side's
 *   characters; in one both changed stay those neither took away, with what each wrote where it wrote it.
 * - Past [NOTE_MERGE_MAX_CELLS] cells of a comparison table, the local side is taken for that part.
 * The result is canonical Markdown, and a block taken unchanged from one side keeps the lines that side had.
 */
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
            merged += others.added[index].filter { theirs ->
                ours.added[index].none { blockKey(it) == blockKey(theirs) }
            }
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
        listOf(local, remote).all { it.plainText.isNotEmpty() && !holds(base.plainText, it.plainText) } &&
            blockKey(local) != blockKey(remote)

    /** Whether [text] was written on from [before], which is not empty, and is not another text. */
    private fun holds(before: String, text: String) = before.isNotEmpty() && likeness(before, text) > 0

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
        val merged = threeWay(glyphs(base), glyphs(local), glyphs(remote), { it }, ::conflictingGlyphs) ?: return local
        return runsOf(merged)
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

/** The pairs of [befores] and [afters], in order, that are the most alike together; the earliest of equal ones. */
private fun likestPairs(befores: List<String>, afters: List<String>): List<Pair<Int, Int>> {
    if (befores.isEmpty() || afters.isEmpty()) return emptyList()
    if (befores.size.toLong() * afters.size > NOTE_MERGE_MAX_CELLS) return befores.indices.zip(afters.indices)
    val width = afters.size + 1
    val best = IntArray((befores.size + 1) * width)
    val alike = IntArray(befores.size * afters.size)
    for (row in befores.indices.reversed()) {
        for (column in afters.indices.reversed()) {
            val likeness = splitLikeness(befores[row], afters[column], afters.getOrNull(column + 1))
                ?: likeness(befores[row], afters[column])
            alike[row * afters.size + column] = likeness
            val paired = if (likeness > 0) likeness + best[(row + 1) * width + column + 1] else 0
            best[row * width + column] =
                maxOf(paired, best[(row + 1) * width + column], best[row * width + column + 1])
        }
    }
    val pairs = mutableListOf<Pair<Int, Int>>()
    var row = 0
    var column = 0
    while (row < befores.size && column < afters.size) {
        val likeness = alike[row * afters.size + column]
        val here = best[row * width + column]
        when {
            likeness > 0 && here == likeness + best[(row + 1) * width + column + 1] -> {
                pairs += row to column
                row += 1
                column += 1
            }
            here == best[(row + 1) * width + column] -> row += 1
            else -> column += 1
        }
    }
    val rewritten = pairs.isEmpty() && befores.size == afters.size
    return if (rewritten) befores.indices.zip(afters.indices) else pairs
}

/** How alike [before] is to its first part, when its rest was moved to the [next] line and both may go on; or `null`. */
private fun splitLikeness(before: String, after: String, next: String?): Int? {
    val rest = before.removePrefix(before.commonPrefixWith(after))
    val isSplit = next != null && rest.isNotEmpty() && rest.length < before.length && next.startsWith(rest)
    return if (isSplit) 1 + before.length else null
}

/** How much of two lines is the same at their start and end, 0 for two different lines; an empty line is any line. */
private fun likeness(before: String, after: String): Int {
    val shorter = minOf(before.length, after.length)
    if (shorter == 0) return 1
    val start = before.commonPrefixWith(after).length
    val end = minOf(before.commonSuffixWith(after).length, shorter - start)
    return if ((start + end) * 2 < shorter) 0 else 1 + start + end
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
