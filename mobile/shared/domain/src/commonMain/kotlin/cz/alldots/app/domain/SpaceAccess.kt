package cz.alldots.app.domain

import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * What the member may do in one space: nothing but read, and write their own personal values, when they are a viewer,
 * or from the moment the server refused a write of theirs as read-only (the owner changed their role meanwhile).
 * [role] reads the member's role from the spaces list, which the device keeps offline.
 */
class SpaceAccess(private val role: suspend () -> SpaceRole?) {
    private val mutableReadOnly = MutableStateFlow(false)

    /** Whether the member can only read; a screen of the space offers no edit while it is `true`. */
    val readOnly: StateFlow<Boolean> = mutableReadOnly

    /** Reads the role again. A list that cannot be read keeps what is known. */
    suspend fun refresh() {
        role()?.let { mutableReadOnly.value = it == SpaceRole.VIEWER }
    }

    /** The server refused a write of the member's as read-only. */
    fun writeRefused() {
        mutableReadOnly.value = true
    }

    private val mutableBindingRefusals = MutableStateFlow(0)

    /**
     * How many writes of the member's the server refused because the event they changed is synced with another
     * member's calendar. Unlike [writeRefused] it leaves the rest of the space writable.
     */
    val bindingRefusals: StateFlow<Int> = mutableBindingRefusals

    /** The server refused a write of the member's because the event is bound to another member's calendar. */
    fun bindingRefused() {
        mutableBindingRefusals.value += 1
    }
}
