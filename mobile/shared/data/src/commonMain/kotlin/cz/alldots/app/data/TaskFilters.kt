package cz.alldots.app.data

import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.TaskScope
import kotlinx.serialization.json.JsonObject

/**
 * The filters of the three task lists. They mirror the backend's own definition of the Today list
 * (`backend/packages/data/src/tasks/todayView.ts`: `tasksVisibleFilter`, `tasksTodayFilter`), so that the app shows
 * the tasks the Overview counts.
 */
internal object TaskFilters {
    /** A task is visible once it is no longer hidden until later and is not completed inside an event. */
    private fun visible(): JsonObject = Filter.and(
        Filter.or(Filter.isEmpty("hiddenUntil"), Filter.dateRelative("hiddenUntil", "beforeNow")),
        RelationFilter.isEmpty("completedInEvent"),
    )

    private fun doneToday(): JsonObject = Filter.and(
        Filter.equals("status", "done"),
        Filter.dateRelative("completedOn", "today"),
    )

    /** A task the person decided not to do today stays on its day, like one done today. */
    private fun skippedToday(): JsonObject = Filter.and(
        Filter.equals("status", "wontDo"),
        Filter.dateRelative("completedOn", "today"),
    )

    /** What is on today: open on its day, still open from before, done today (or done on its day without a stamp). */
    private fun today(): JsonObject = Filter.or(
        Filter.and(Filter.notEquals("status", "done"), Filter.dateRelative("effectiveDate", "today")),
        Filter.and(Filter.equals("status", "notDone"), Filter.dateRelative("effectiveDate", "past")),
        doneToday(),
        skippedToday(),
        Filter.and(
            Filter.equals("status", "done"),
            Filter.isEmpty("completedOn"),
            Filter.dateRelative("effectiveDate", "today"),
        ),
    )

    /**
     * Only Today leaves out what sits in an event that has not ended or was done inside one: it is shown there. The
     * other lists, and so a project's tasks, list every open task wherever it sits, so a task put into an event stays
     * on its project.
     */
    fun forScope(scope: TaskScope, assignee: String? = null): JsonObject {
        val tasks = forScope(scope)
        return if (assignee == null) tasks else Filter.and(tasks, Filter.oneOf(WorkKeys.ASSIGNEES, listOf(assignee)))
    }

    /**
     * Today in the day of the member [userId] of a space: the Today filter, and the member's own value of
     * `timelineVisibility` is `shown`, or is empty while the task is assigned to them. It is the rule the server's
     * timeline applies to a task of a space (`timelineMemberDay.ts`).
     */
    fun todayOfMember(userId: String): JsonObject = Filter.and(
        forScope(TaskScope.TODAY),
        Filter.or(
            Filter.equals(WorkKeys.TIMELINE_VISIBILITY, TimelineVisibility.SHOWN.wireName()),
            Filter.and(
                Filter.isEmpty(WorkKeys.TIMELINE_VISIBILITY),
                Filter.oneOf(WorkKeys.ASSIGNEES, listOf(userId)),
            ),
        ),
    )

    private fun forScope(scope: TaskScope): JsonObject = when (scope) {
        TaskScope.TODAY -> Filter.and(visible(), today())
        TaskScope.PLANNED -> Filter.or(
            Filter.and(Filter.equals("status", "notDone"), Filter.isNotEmpty("effectiveDate")),
            doneToday(),
            skippedToday(),
        )
        TaskScope.ALL -> Filter.or(Filter.equals("status", "notDone"), doneToday(), skippedToday())
    }
}
