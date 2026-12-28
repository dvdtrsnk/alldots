package cz.alldots.app.presentation

import cz.alldots.app.core.SempTaskRule
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempProjectTask
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempTaskChange
import cz.alldots.app.domain.SempTaskDraft
import cz.alldots.app.domain.SempTaskTrigger
import cz.alldots.app.domain.SempTaskWrite
import cz.alldots.app.domain.map
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** The rule a new task starts with. */
private val NEW_TASK_RULE = SempTaskRule.DailyTime("08:00")

/**
 * The automatic tasks of a project's agent: switching one, running one now, and the form that creates or edits one. The
 * form stays open until the server took it, with what it refused named in it.
 */
internal class SempAgentTasksFlow(
    private val projectId: String,
    private val tasks: SempProjectTaskRepository,
    private val host: FlowHost<SempProjectAgentState, SempProjectAgentEffect>,
    private val count: WriteCount,
    private val mayEdit: () -> Boolean,
) {
    private val switches = SwitchWrites<Boolean>(
        scope = host.scope,
        count = count,
        show = { taskId, enabled -> change(taskId) { it.copy(enabled = enabled) } },
        failed = { host.update { it.copy(changeFailed = true) } },
        write = { taskId, enabled ->
            if (mayEdit()) guarded { tasks.setTaskEnabled(taskId, enabled) } else null
        },
    )

    fun setEnabled(taskId: String, enabled: Boolean) {
        val row = host.state.tasks.firstOrNull { it.id == taskId } ?: return
        switches.set(taskId, row.enabled, enabled)
    }

    /** The rows of the tasks the server answered, each switched as the person chose last. */
    fun rows(listed: List<SempProjectTask>): List<SempTaskRow> = listed.map { task ->
        val row = task.toRow(host.state.inSpace)
        row.copy(enabled = switches.value(row.id, row.enabled))
    }

    fun run(taskId: String) {
        val row = host.state.tasks.firstOrNull { it.id == taskId } ?: return
        if (!row.canRun || row.start == SempTaskStart.STARTING) return
        change(taskId) { it.copy(start = SempTaskStart.STARTING) }
        host.scope.launch {
            val result = guarded { tasks.runTask(taskId) }
            currentCoroutineContext().ensureActive()
            val start = when ((result as? RepositoryResult.Content)?.value) {
                SempTaskTrigger.STARTED -> SempTaskStart.STARTED
                SempTaskTrigger.ALREADY_RUNNING -> SempTaskStart.ALREADY_RUNNING
                null -> SempTaskStart.IDLE
            }
            change(taskId) { it.copy(start = start) }
            if (start == SempTaskStart.IDLE) host.update { it.copy(changeFailed = true) }
        }
    }

    fun open(taskId: String?) {
        if (host.state.form?.saving == true) return
        val row = host.state.tasks.firstOrNull { it.id == taskId }
        val form = when {
            taskId == null -> SempTaskForm(null, "", "", NEW_TASK_RULE, "")
            row != null -> SempTaskForm(row.id, row.name, row.task, row.rule, row.ruleLabel)
            else -> return
        }
        host.update { it.copy(form = form) }
    }

    fun close() {
        host.update { it.copy(form = it.form?.takeIf(SempTaskForm::saving)) }
    }

    fun save(name: String, task: String, rule: SempTaskRule?) {
        val form = host.state.form?.takeUnless { it.saving } ?: return
        host.update { it.copy(form = form.copy(saving = true, refusal = null, failed = false)) }
        host.scope.launch {
            val written = if (form.taskId == null) {
                create(name.trim(), task.trim(), rule ?: NEW_TASK_RULE)
            } else {
                edit(form.taskId, form.changeTo(name.trim(), task.trim(), rule))
            }
            currentCoroutineContext().ensureActive()
            val outcome = (written as? RepositoryResult.Content)?.value
            host.update {
                it.copy(
                    form = when (outcome) {
                        is SempTaskWrite.Done -> null
                        is SempTaskWrite.Refused -> it.form?.copy(saving = false, refusal = outcome.field)
                        null -> it.form?.copy(saving = false, failed = true)
                    },
                )
            }
        }
    }

    private suspend fun create(
        name: String,
        task: String,
        rule: SempTaskRule,
    ): RepositoryResult<SempTaskWrite<Unit>>? {
        val answer = guarded { tasks.createTask(projectId, SempTaskDraft(name, rule, task)) }
        currentCoroutineContext().ensureActive()
        val created = ((answer as? RepositoryResult.Content)?.value as? SempTaskWrite.Done)?.value
        if (created != null) host.update { it.copy(tasks = it.tasks + created.toRow(it.inSpace)) }
        return answer?.map { it.withoutValue() }
    }

    private suspend fun edit(taskId: String, change: SempTaskChange): RepositoryResult<SempTaskWrite<Unit>>? {
        if (change == SempTaskChange()) return RepositoryResult.Content(SempTaskWrite.Done(Unit))
        val answer = guarded { tasks.editTask(taskId, change) }
        currentCoroutineContext().ensureActive()
        if ((answer as? RepositoryResult.Content)?.value is SempTaskWrite.Done) showEdited(taskId, change)
        return answer
    }

    /** The answer of an edit does not name the rule, so the list is read again; one that cannot be read says so. */
    private suspend fun showEdited(taskId: String, change: SempTaskChange) {
        val listed = count.settled { guarded { tasks.tasks(projectId) } }
        if (listed is RepositoryResult.Content) {
            host.update { current ->
                val starts = current.tasks.associate { it.id to it.start }
                current.copy(
                    tasks = rows(listed.value).map { it.copy(start = starts[it.id] ?: SempTaskStart.IDLE) },
                )
            }
        } else {
            change(taskId) {
                it.copy(name = change.name ?: it.name, task = change.task ?: it.task, rule = change.rule ?: it.rule)
            }
            host.update { it.copy(partialFailure = true) }
        }
    }

    private fun change(taskId: String, transform: (SempTaskRow) -> SempTaskRow) {
        host.update { state -> state.copy(tasks = state.tasks.map { if (it.id == taskId) transform(it) else it }) }
    }
}

/** What saving this form with these values changes. */
private fun SempTaskForm.changeTo(name: String, task: String, rule: SempTaskRule?) = SempTaskChange(
    name = name.takeIf { it != this.name },
    rule = rule.takeIf { this.rule != null && it != this.rule },
    task = task.takeIf { it != this.task },
)

private fun SempTaskWrite<*>.withoutValue(): SempTaskWrite<Unit> = when (this) {
    is SempTaskWrite.Done -> SempTaskWrite.Done(Unit)
    is SempTaskWrite.Refused -> this
}
