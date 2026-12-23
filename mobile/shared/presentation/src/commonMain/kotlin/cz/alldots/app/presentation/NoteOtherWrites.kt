package cz.alldots.app.presentation

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Writes of a note that change no block, one after another, in the scope of the page's writes, which closing the
 * ViewModel does not cancel.
 */
internal class NoteOtherWrites(private val scope: CoroutineScope) {
    private val turns = Mutex()

    fun launch(write: suspend () -> Unit) {
        scope.launch { turns.withLock { write() } }
    }
}
