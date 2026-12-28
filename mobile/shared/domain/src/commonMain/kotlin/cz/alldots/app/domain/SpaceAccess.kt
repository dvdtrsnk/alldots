package cz.alldots.app.domain

import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

/**
 * What the member may do in one space: nothing but read, and write their own personal values, when they are a viewer,
 * or from the moment the server refused a write of theirs as read-only (the owner changed their role meanwhile).
 * [role] reads the member's role from the spaces list: the one the device keeps, or with `true` the server's.
 */
class SpaceAccess(private val role: suspend (fromServer: Boolean) -> SpaceRole?) {
    private val mutableReadOnly = MutableStateFlow(false)

    /** Whether the member can only read; a screen of the space offers no edit while it is `true`. */
    val readOnly: StateFlow<Boolean> = mutableReadOnly

    private val mutableOwner = MutableStateFlow(false)

    /**
     * Whether the member owns the space; `false` until a role is read. A screen of the space asks for nothing that is
     * the owner's while it is `false`.
     */
    val owner: StateFlow<Boolean> = mutableOwner

    private val mutableOwnerRefusals = MutableStateFlow(0)

    /** How many requests the server refused because they are the owner's; a screen then reads the role again. */
    val ownerRefusals: StateFlow<Int> = mutableOwnerRefusals

    /** Reads the role again. A list that cannot be read keeps what is known. */
    suspend fun refresh() = take(role(false))

    /** [refresh] past what the device keeps, for a role the server has just contradicted. */
    suspend fun refreshFromServer() = take(role(true))

    private fun take(known: SpaceRole?) {
        if (known == null) return
        mutableReadOnly.value = known == SpaceRole.VIEWER
        mutableOwner.value = known == SpaceRole.OWNER
    }

    /** The server refused a write of the member's as read-only. */
    fun writeRefused() {
        mutableReadOnly.value = true
        mutableOwner.value = false
    }

    /** The server refused a request of the member's because it is the owner's. */
    fun ownerRefused() {
        mutableOwner.value = false
        mutableOwnerRefusals.update { it + 1 }
    }

    private val mutableBindingRefusals = MutableStateFlow<Map<String, Int>>(emptyMap())

    /**
     * How many writes of the member's the server refused because the event they changed is synced with another
     * member's calendar, by the id of the event: for an occurrence the event of its series. The answer to a queued
     * write counts when the replay gets it. Unlike [writeRefused] it leaves the rest of the space writable.
     */
    val bindingRefusals: StateFlow<Map<String, Int>> = mutableBindingRefusals

    /** The server refused a write of the member's because [eventId] is bound to another member's calendar. */
    fun bindingRefused(eventId: String) {
        mutableBindingRefusals.update { it.counting(eventId) }
    }

    private val mutableLockRefusals = MutableStateFlow<Map<String, Int>>(emptyMap())

    /** [bindingRefusals] of the writes refused because the calendar of the event decides about it. */
    val lockRefusals: StateFlow<Map<String, Int>> = mutableLockRefusals

    /** The server refused a write of the member's because the calendar of [eventId] decides about it. */
    fun lockRefused(eventId: String) {
        mutableLockRefusals.update { it.counting(eventId) }
    }

    private val mutableRecordRefusals = MutableStateFlow(0)

    /** How many writes of the member's the server refused because what they changed is a copy of a health record. */
    val recordRefusals: StateFlow<Int> = mutableRecordRefusals

    /** The server refused a write of the member's because it changes a copy of a health record. */
    fun recordRefused() {
        mutableRecordRefusals.update { it + 1 }
    }

    private fun Map<String, Int>.counting(eventId: String) = this + (eventId to (this[eventId] ?: 0) + 1)
}
