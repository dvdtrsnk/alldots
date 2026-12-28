package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.movesToAnotherTenant
import cz.alldots.app.domain.tenantOf

/**
 * [movesToAnotherTenant] for a task of the shared space [spaceId] (`null` for the person's own), for a screen that
 * has to know before the change is sent whether choosing [projectId] moves the task to another tenant.
 */
fun taskLeavesTenant(spaceId: String?, currentProjectId: String?, projectId: String?, chosen: ProjectRef?): Boolean =
    movesToAnotherTenant(tenantOf(spaceId), currentProjectId, projectId, chosen)
