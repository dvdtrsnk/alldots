package cz.alldots.app.core

/** The lists of the Tasks screen; [ASSIGNED_TO_ME] is the one of a shared space, beside [ALL]. */
enum class TasksTab { TODAY, PLANNED, ALL, ASSIGNED_TO_ME }

/** The groups of a task list, by the day the task is on. */
enum class TaskSectionKind { LATE, TODAY, TOMORROW, WEEK, LATER, NONE }
