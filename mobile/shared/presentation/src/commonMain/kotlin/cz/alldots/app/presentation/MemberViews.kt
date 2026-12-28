package cz.alldots.app.presentation

import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceMemberState
import cz.alldots.app.domain.WorkItem

/**
 * A member of a space as a screen names them: [name] is the display name, else the e-mail address. A [former] member
 * left the space or was removed from it.
 */
data class MemberView(val userId: String, val name: String, val former: Boolean)

/**
 * Who created an item of a space and who last changed it; `null` is an attribution nobody holds any more (a write with
 * no acting member, or the account of the member was purged).
 */
data class Attribution(val createdBy: MemberView?, val lastChangedBy: MemberView?)

internal fun SpaceMember.toView() = MemberView(userId, displayName.ifBlank { email }, state != SpaceMemberState.ACTIVE)

/** The members of a space as the members list names them, to put a name to a user id. */
internal class MemberNames(members: List<SpaceMember>) {
    private val byId = members.associate { it.userId to it.toView() }

    /** Whether every one of [userIds] is named. */
    fun names(userIds: Collection<String>): Boolean = userIds.all { it in byId }

    /** The members [userIds] name, in their order; an id the list does not name is left out. */
    fun views(userIds: List<String>): List<MemberView> = userIds.mapNotNull { byId[it] }

    /** The attribution of an item, `null` when neither of its two members is named. */
    fun attribution(createdBy: String?, lastEditedBy: String?): Attribution? {
        val created = createdBy?.let { byId[it] }
        val changed = lastEditedBy?.let { byId[it] }
        return if (created == null && changed == null) null else Attribution(created, changed)
    }
}

/**
 * The names of the members [mentioned] names: [known] when it names them all, else the members list read again, and
 * [known] when that cannot be read.
 */
internal suspend fun SpaceDirectory.namesFor(mentioned: Collection<String>, known: MemberNames?): MemberNames? =
    if (known != null && known.names(mentioned)) known else members()?.let(::MemberNames) ?: known

/** The users a task or event names: who it is assigned to, who created it and who last changed it. */
internal fun WorkItem.mentionedUsers(): List<String> = assignees + listOfNotNull(createdBy, lastEditedBy)
