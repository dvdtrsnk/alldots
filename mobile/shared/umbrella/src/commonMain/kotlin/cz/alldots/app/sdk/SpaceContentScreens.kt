package cz.alldots.app.sdk

import cz.alldots.app.presentation.ProjectMailThreadViewModel
import cz.alldots.app.presentation.ProjectMailViewModel
import cz.alldots.app.presentation.ProjectMailViewModelFactory
import cz.alldots.app.presentation.SempProjectAgentViewModel
import cz.alldots.app.presentation.SempProjectAgentViewModelFactory
import cz.alldots.app.presentation.SempRunViewModel

/** The shared project's mail and agent screens. */
abstract class SpaceContentScreens internal constructor() {
    internal abstract val mailViewModels: ProjectMailViewModelFactory
    internal abstract val agents: SempProjectAgentViewModelFactory

    /** The conversations in the mail of the project [projectId] of the space and of the projects below it. */
    fun projectMailViewModel(projectId: String): ProjectMailViewModel = mailViewModels.projectMailViewModel(projectId)

    /** A conversation of the mail of a project, by its thread or by its Threads item; [showsHtml] as in the mail. */
    fun projectMailThreadViewModel(threadId: String, showsHtml: Boolean = false): ProjectMailThreadViewModel =
        mailViewModels.projectMailThreadViewModel(threadId, showsHtml)

    /** The agent of the project [projectId] of the space. */
    fun projectAgentViewModel(projectId: String): SempProjectAgentViewModel = agents.projectAgentViewModel(projectId)

    /** The run [runId] of an agent of the space; [messageId] narrows it to one answer of a chat run. */
    fun runViewModel(runId: String, messageId: String?): SempRunViewModel = agents.runViewModel(runId, messageId)
}
