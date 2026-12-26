package cz.alldots.app.domain

/** The databases whose items go with their project into its tenant. */
private val MOVING_DATABASES = setOf("events", "files")

private val PROJECT_RELATIONS = setOf("project", "projects")

/** Whether giving the relation [propertyKey] a target of [targetDatabaseKey] gives the item a project. */
fun choosesProject(propertyKey: String, targetDatabaseKey: String?): Boolean =
    targetDatabaseKey == PROJECTS_DATABASE_KEY || propertyKey in PROJECT_RELATIONS

/**
 * Whether an item of [databaseKey] in [from], given a project of [to] by [propertyKey], moves into that tenant instead
 * of being linked to the project.
 */
fun movesItemTo(
    databaseKey: String?,
    propertyKey: String,
    targetDatabaseKey: String?,
    from: Tenant,
    to: Tenant,
): Boolean = databaseKey in MOVING_DATABASES && choosesProject(propertyKey, targetDatabaseKey) && from != to

/**
 * Puts a project under another, or at the top level for a `null` parent, as one write of the project's `parent`
 * relation. What the tree already shows to be invalid (the project under itself or below its own subproject, a system
 * project, a tree too deep) is refused without a request; any other refusal is the server's guard answering the same
 * reasons, and is a [ProjectMoveOutcome.Refused] as well.
 */
class MoveProject(private val writes: ProjectTreeWrites) {
    suspend operator fun invoke(
        tree: ProjectTree,
        projectId: String,
        parentId: String?,
        over: ShownTarget? = ShownTarget(tree.parentOf(projectId)),
    ): RepositoryResult<ProjectMoveOutcome> {
        val refusal = tree.refusalOfMove(projectId, parentId)
        return if (refusal != null) {
            RepositoryResult.Content(ProjectMoveOutcome.Refused(refusal))
        } else {
            writes.moveProject(projectId, parentId, over = over)
        }
    }
}
