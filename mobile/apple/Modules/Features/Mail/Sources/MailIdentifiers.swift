/// Accessibility identifiers of the Mail feature's elements; Apple-only until Android builds the screens.
enum MailIdentifiers {

    static let threadsScreen = "mail.threads.screen"
    static let threadsFilter = "mail.threads.filter"
    static let threadRowPrefix = "mail.threads.row."
    static let threadReadPrefix = "mail.threads.read."
    /// Followed by the thread id: the chip that names the subproject a thread of a project's list comes from.
    static let subprojectChipPrefix = "mail.threads.subproject."
    static let threadsFolders = "mail.threads.folders"
    static let threadsCompose = "mail.threads.compose"
    static let threadsReauth = "mail.threads.reauth"
    static let threadsRemoteSearch = "mail.threads.remoteSearch"
    /// The chip of the project the list is narrowed to.
    static let threadsProject = "mail.threads.project"
    /// The chip of the project of a space whose linked threads the list holds.
    static let threadsSpaceProject = "mail.threads.spaceProject"
    static let filterSheet = "mail.filter.sheet"
    static let filterClear = "mail.filter.clear"
    static let filterDone = "mail.filter.done"
    /// The switch that leaves out the threads of the chosen project's subprojects.
    static let filterOnlyThis = "mail.filter.onlyThis"

    static let threadScreen = "mail.thread.screen"
    static let threadFlag = "mail.thread.flag"
    static let threadArchive = "mail.thread.archive"
    static let threadTrash = "mail.thread.trash"
    static let threadRestore = "mail.thread.restore"
    static let messagePrefix = "mail.thread.message."
    static let messageLoadingPrefix = "mail.thread.body.loading."
    static let messageRetryPrefix = "mail.thread.body.retry."
    static let attachmentSavePrefix = "mail.thread.attachment.save."
    static let attachmentSavingPrefix = "mail.thread.attachment.saving."
    static let attachmentOpenPrefix = "mail.thread.attachment.open."
    static let attachmentFailurePrefix = "mail.thread.attachment.failure."
    static let taskPrefix = "mail.thread.task."
    static let addTask = "mail.thread.addTask"
    static let draftEditor = "mail.thread.draft.editor"
    static let draftEdit = "mail.thread.draft.edit"
    static let draftSend = "mail.thread.draft.send"
    static let reply = "mail.thread.reply"
    static let replyAll = "mail.thread.replyAll"
    static let forward = "mail.thread.forward"

    /// Followed by a dot and the project id: a project of a space the thread is linked to, with the menu that opens it
    /// and takes the conversation out.
    static let spaceLink = "mail.thread.space.link"
    static let spaceLinkAdd = "mail.thread.space.link.add"
    static let spaceLinkOpen = "mail.thread.space.link.open"
    /// The project the server suggests, which a tap asks to add.
    static let spaceSuggested = "mail.thread.space.suggested"
    static let spaceLinkRemove = "mail.thread.space.link.remove"
    static let spacePicker = "mail.thread.space.picker"
    static let spacePickerClose = "mail.thread.space.picker.close"
    static let spacePickerRetry = "mail.thread.space.picker.retry"
    /// Followed by the project id.
    static let spacePickerProjectPrefix = "mail.thread.space.picker.project."
    static let spaceFailure = "mail.thread.space.failure"
    /// Followed by a dot and the project id.
    static let spaceTaskAdd = "mail.thread.space.task.add"
    /// The task made last in the space, which it opens.
    static let spaceTaskMade = "mail.thread.space.task.made"
    static let spaceTaskSheet = "mail.thread.space.task.sheet"
    static let spaceTaskClose = "mail.thread.space.task.close"
    static let spaceTaskName = "mail.thread.space.task.name"
    static let spaceTaskNotice = "mail.thread.space.task.notice"
    static let spaceTaskHasDay = "mail.thread.space.task.hasDay"
    static let spaceTaskDay = "mail.thread.space.task.day"
    static let spaceTaskCreate = "mail.thread.space.task.create"
    /// Each followed by the attachment id, a dot and the project id: the copy of an attachment into the space.
    static let attachmentCopyPrefix = "mail.thread.attachment.copy."
    static let attachmentCopyingPrefix = "mail.thread.attachment.copying."
    static let attachmentCopyOpenPrefix = "mail.thread.attachment.copyOpen."
    static let attachmentCopyFailurePrefix = "mail.thread.attachment.copyFailure."

    static let composeScreen = "mail.compose.screen"
    static let composeCancel = "mail.compose.cancel"
    static let composeSend = "mail.compose.send"
    static let composeTo = "mail.compose.to"
    static let composeSubject = "mail.compose.subject"
    static let composeBody = "mail.compose.body"
    static let composeSender = "mail.compose.sender"

    static let foldersScreen = "mail.folders.screen"
    static let foldersAccounts = "mail.folders.accounts"
    static let smartPrefix = "mail.folders.smart."
    static let folderPrefix = "mail.folders.folder."
    static let accountTogglePrefix = "mail.folders.account."

    static let signalsScreen = "mail.signals.screen"
    static let signalsSave = "mail.signals.save"
    /// Followed by the person's address.
    static let signalsPersonPrefix = "mail.signals.person."
    /// Followed by the list (`domains`, `addresses`, `keywords`).
    static let signalsInputPrefix = "mail.signals.input."
    /// Followed by the list.
    static let signalsAddPrefix = "mail.signals.add."
    /// Followed by the list, a dot and the value.
    static let signalsRemovePrefix = "mail.signals.remove."
    /// Followed by the list.
    static let signalsInvalidPrefix = "mail.signals.invalid."
    static let signalsPreviewCount = "mail.signals.preview.count"
    static let signalsPreviewRetry = "mail.signals.preview.retry"
    /// Followed by the thread id.
    static let signalsThreadPrefix = "mail.signals.thread."
    static let signalsAssign = "mail.signals.assign"
    static let signalsAssignment = "mail.signals.assignment"

    static let projectMailScreen = "mail.project.screen"
    /// Followed by the thread id.
    static let projectMailRowPrefix = "mail.project.row."
    static let projectThreadScreen = "mail.project.thread.screen"
    /// Followed by the project id.
    static let projectChipPrefix = "mail.project.thread.project."
    static let projectThreadMenu = "mail.project.thread.menu"
    static let projectThreadOpenOwn = "mail.project.thread.openOwn"
    static let projectThreadTakeOut = "mail.project.thread.takeOut"
    /// Followed by the email id.
    static let messageMissingPrefix = "mail.thread.body.missing."
    /// Followed by the attachment id.
    static let attachmentPreviewPrefix = "mail.thread.attachment.preview."
    /// The line that names the projects whose members read an answer too.
    static let seenIn = "mail.seenIn"
}
