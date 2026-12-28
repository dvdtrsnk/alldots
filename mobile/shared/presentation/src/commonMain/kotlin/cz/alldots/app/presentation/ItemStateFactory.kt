package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.DeleteImpact
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemDetail
import cz.alldots.app.domain.ProjectContext
import cz.alldots.app.domain.closableSubprojects
import cz.alldots.app.domain.spaceId

/**
 * The state of a loaded item; what is open on top of it (page, preview, picker, deletion) carries over, and so do
 * [ItemState.saving] and the offer to close subprojects, as long as one of them is still active. [includeSubprojects]
 * is what the detail's related collections were read with.
 */
internal fun itemState(
    detail: ItemDetail,
    previous: ItemState,
    includeSubprojects: Boolean = true,
    readOnly: Boolean = false,
    names: MemberNames? = null,
): ItemState {
    val database = detail.database
    val title = (database.title?.let { detail.item.values[it.key] } as? FieldValue.Text)?.text.orEmpty()
    val fields = detail.item.fieldViews(database, readOnly, names)
    return previous.copy(
        phase = ItemPhase.CONTENT,
        failure = null,
        header = ItemHeader(
            itemId = detail.item.id,
            databaseId = database.id,
            databaseKey = database.key,
            databaseName = database.name,
            icon = database.icon,
            color = database.color,
            title = title,
            readOnly = detail.item.readOnly,
            isShared = detail.item.shared,
        ),
        fields = fields,
        picture = pictureAmong { key -> fields.firstOrNull { it.propertyKey == key }?.content },
        attribution = names?.attribution(detail.item.createdBy, detail.item.lastEditedBy),
        unavailableProjects = detail.unavailableProjects,
        calendarLock = detail.item.calendarLock,
        sharedRecord = detail.item.sharedRecord,
        related = detail.related.map {
            val related = it.database
            RelatedView(
                related.id,
                related.key,
                related.name,
                related.icon,
                related.color,
                it.count,
                it.projectMail?.let { mail -> ProjectMailLine(mail.spaceId, mail.projectId, mail.projectName) },
            )
        },
        project = detail.projects?.let { projectView(detail.item.id, it, previous.project, includeSubprojects) },
    )
}

private fun projectView(
    projectId: String,
    context: ProjectContext,
    previous: ProjectView?,
    includeSubprojects: Boolean,
): ProjectView {
    val tree = context.tree
    fun line(id: String) = tree.node(id)?.let {
        ProjectLine(it.id, it.title, it.color, it.closed, it.tenant.spaceId, it.shared)
    }
    val level = tree.levelOf(projectId)
    val active = context.closableSubprojects(projectId).size
    return ProjectView(
        parent = tree.parentOf(projectId)?.let(::line),
        subprojects = tree.descendantsOf(projectId).mapNotNull { id ->
            line(id)?.let { SubprojectLine(it, tree.levelOf(id) - level) }
        },
        includeSubprojects = includeSubprojects,
        closeOffer = previous?.closeOffer?.takeIf { active > 0 }?.copy(count = active),
        closing = previous?.closing ?: false,
        color = tree.node(projectId)?.color,
    )
}

internal fun itemFailure(kind: FailureKind?) = ItemState(phase = ItemPhase.ERROR, failure = kind)

internal fun DeleteImpact.toView() = ImpactView(
    related = related.map { ImpactEntry(it.databaseKey, it.count) },
    nestedItems = nestedItems,
    nestedPages = nestedPages,
    takenOverValues = takenOverValues,
    seriesInstances = seriesInstances,
    attachments = attachments,
    hostEvents = hostEvents,
    subprojects = subprojects,
)
