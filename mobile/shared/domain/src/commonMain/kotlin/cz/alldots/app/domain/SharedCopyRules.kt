package cz.alldots.app.domain

import cz.alldots.app.core.LockRefusal

/** The database of the health records, by its key. */
const val HEALTH_RECORDS_KEY = "healthRecords"

/** The relation of a health record to the projects it belongs to. */
const val RECORD_PROJECTS_KEY = "projects"

private const val PEOPLE_KEY = "people"
private const val COMPANIES_KEY = "companies"

/** What of the person's own is brought into a shared project as a copy, where every member sees it. */
enum class BroughtKind { PERSON, COMPANY, HEALTH_RECORD }

/** What an item of the database [databaseKey] is brought as; `null` for one that is never copied. */
fun broughtKindOf(databaseKey: String?): BroughtKind? = when (databaseKey) {
    PEOPLE_KEY -> BroughtKind.PERSON
    COMPANIES_KEY -> BroughtKind.COMPANY
    HEALTH_RECORDS_KEY -> BroughtKind.HEALTH_RECORD
    else -> null
}

/**
 * What is brought when the person's own item of the database [databaseKey] is chosen on an item of the database [fromKey]
 * in a space. A health record is brought only into a project; linked to anything else it stays the person's own link.
 */
fun broughtKindLinked(databaseKey: String?, fromKey: String?): BroughtKind? =
    broughtKindOf(databaseKey)?.takeIf { it != BroughtKind.HEALTH_RECORD || fromKey == PROJECTS_DATABASE_KEY }

/**
 * Whether only the person's own link is written and nothing is asked: a person who only reads the project brings
 * nothing into it.
 */
fun linksOwnOnly(projectReadOnly: Boolean, hasOwnLink: Boolean): Boolean = projectReadOnly && hasOwnLink

/** How "new" on a list of items makes one. */
enum class NewItemRule {
    /** In the tenant of the list. */
    USUAL,

    /** Nothing is made. */
    NONE,

    /** As the person's own, which is then brought into the project the list is of. */
    OWN_THEN_BROUGHT,
}

/**
 * How "new" on a list of the database [databaseKey] of [tenant] makes an item, on the page of the project [projectId] or
 * on none. Nothing is created among the health records of a space.
 */
fun newItemRule(databaseKey: String?, tenant: Tenant, projectId: String?): NewItemRule = when {
    databaseKey != HEALTH_RECORDS_KEY || tenant == Tenant.Personal -> NewItemRule.USUAL
    projectId == null -> NewItemRule.NONE
    else -> NewItemRule.OWN_THEN_BROUGHT
}

/** Whether a target may be added to the relation [key]; a copy of a health record takes a task only. */
fun CollectionItem.canAddTarget(key: String, readOnly: Boolean): Boolean =
    sharedRecord == null || (key == RECORD_TASKS_KEY && !readOnly)

/** Whether a target may be removed from the relation [key]; a copy also leaves a project for those who may. */
fun CollectionItem.canRemoveTarget(key: String, readOnly: Boolean): Boolean =
    canAddTarget(key, readOnly) || (key == RECORD_PROJECTS_KEY && sharedRecord?.canRemove == true)

/** Why the item cannot be deleted, `null` when nothing keeps it. */
val CollectionItem.deleteRefusal: LockRefusal?
    get() = when {
        calendarLock != null -> LockRefusal.EVENT_LOCKED
        sharedRecord != null -> LockRefusal.RECORD_LOCKED
        else -> null
    }

/** What removing a target from a relation takes. */
sealed interface RecordRemoval {
    /** An ordinary removal. */
    data object Plain : RecordRemoval

    /** A shown record leaves its project for everybody, so it is confirmed and never queued. */
    data class TakeOut(val spaceId: String, val others: Boolean) : RecordRemoval

    /** The target may be a shown record of the space, so it is read before anything is removed. */
    data class ReadTarget(val spaceId: String) : RecordRemoval

    /** The person's own record leaves a project of the space: a take-out when the space shows the record. */
    data class IfShown(val spaceId: String) : RecordRemoval
}

/**
 * What removing a target of the tenant [target] from the relation [key] of this item of the database [databaseKey]
 * takes.
 */
fun CollectionItem.removalOf(databaseKey: String?, key: String, target: Tenant?): RecordRemoval {
    val record = sharedRecord
    val spaceId = tenant.spaceId
    val targetSpace = target?.spaceId
    return when {
        record != null && key == RECORD_PROJECTS_KEY && spaceId != null -> RecordRemoval.TakeOut(spaceId, !record.mine)
        spaceId != null && key == HEALTH_RECORDS_KEY -> RecordRemoval.ReadTarget(spaceId)
        spaceId == null && databaseKey == HEALTH_RECORDS_KEY && key == RECORD_PROJECTS_KEY && targetSpace != null ->
            RecordRemoval.IfShown(targetSpace)
        else -> RecordRemoval.Plain
    }
}
