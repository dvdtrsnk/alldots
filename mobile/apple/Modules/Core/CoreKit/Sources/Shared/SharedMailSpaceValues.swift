@preconcurrency internal import SharedSDK

// MARK: - Linked project
extension CoreKit.MailSpaceProjectRef {

    init(_ project: SharedSDK.MailSpaceProjectRef) {
        self.init(spaceId: project.spaceId, projectId: project.projectId)
    }

    var shared: SharedSDK.MailSpaceProjectRef {
        SharedSDK.MailSpaceProjectRef(spaceId: spaceId, projectId: projectId)
    }
}

// MARK: - Names of a linked project
extension CoreKit.MailSpaceProjectView {

    init(_ view: SharedSDK.MailSpaceProjectView) {
        let phase: CoreKit.MailSpaceProjectPhase
        switch view.phase {
        case .loading: phase = .loading
        case .ready: phase = .ready
        case .unavailable: phase = .unavailable
        case .error: phase = .error
        }
        self.init(
            project: CoreKit.MailSpaceProjectRef(view.project),
            phase: phase,
            usable: view.usable,
            projectName: view.projectName,
            spaceName: view.spaceName
        )
    }
}

// MARK: - Refusals
extension SharedSDK.MailSpaceRefusal {

    /// The Swift value of the reason the server gave, case by case, so that a new Kotlin case fails the build here.
    var refusal: CoreKit.MailSpaceRefusal {
        switch self {
        case .notFound: .notFound
        case .notOwner: .notOwner
        case .projectUnavailable: .projectUnavailable
        case .notLinked: .notLinked
        case .linkChanged: .linkChanged
        }
    }
}

// MARK: - Failures
extension CoreKit.MailSpaceFailure {

    init(_ failure: SharedSDK.MailSpaceFailure) {
        self.init(
            kind: failure.kind.map(CoreKit.FailureKind.init),
            refusal: failure.refusal?.refusal,
            unavailable: failure.unavailable?.unavailable
        )
    }
}

// MARK: - Sheets
extension CoreKit.MailSpacePicker {

    @MainActor
    init(_ picker: SharedSDK.MailSpacePicker) {
        self.init(
            projects: picker.projects.map(CoreKit.ProjectRef.init),
            projectsPhase: SharedItemDetailsScreenModel.choices(picker.projectsPhase),
            failure: picker.failure.map(CoreKit.MailSpaceFailure.init)
        )
    }
}

// MARK: - Question
extension CoreKit.MailShareQuestion {

    init(_ question: SharedSDK.MailShareQuestion) {
        self.init(
            project: CoreKit.MailSpaceProjectView(question.project),
            preview: question.preview.map {
                CoreKit.MailSharePreview(
                    messages: Int($0.messages),
                    attachments: Int($0.attachments),
                    attachmentBytes: $0.attachmentBytes,
                    attachmentsKnown: $0.attachmentsKnown
                )
            }
        )
    }
}

// MARK: - Items of a space
extension CoreKit.MailSpaceItem {

    init(_ item: SharedSDK.MailSpaceItem) {
        let kind: CoreKit.MailSpaceItemKind
        switch item.kind {
        case .project: kind = .project
        case .task: kind = .task
        case .file: kind = .file
        }
        self.init(kind: kind, spaceId: item.spaceId, itemId: item.itemId)
    }

    var shared: SharedSDK.MailSpaceItem {
        let kind: SharedSDK.MailSpaceItemKind
        switch self.kind {
        case .project: kind = .project
        case .task: kind = .task
        case .file: kind = .file
        }
        return SharedSDK.MailSpaceItem(kind: kind, spaceId: spaceId, itemId: itemId)
    }
}

// MARK: - State of a thread
extension CoreKit.MailThreadSpaceState {

    @MainActor
    init(_ state: SharedSDK.MailThreadSpaceState) {
        self.init(
            canLink: state.canLink,
            links: state.links.map(CoreKit.MailSpaceProjectView.init),
            targets: state.targets.map(CoreKit.MailSpaceProjectView.init),
            suggested: state.suggested.map(CoreKit.MailSpaceProjectView.init),
            question: state.question.map(CoreKit.MailShareQuestion.init),
            writingLink: state.writingLink,
            picker: state.picker.map(CoreKit.MailSpacePicker.init),
            creatingTask: state.creatingTask,
            taskForm: state.taskForm.map {
                CoreKit.MailSpaceTaskForm(
                    project: CoreKit.MailSpaceProjectView($0.project),
                    suggestedName: $0.suggestedName,
                    failure: $0.failure.map(CoreKit.MailSpaceFailure.init)
                )
            },
            madeTask: state.madeTask.map {
                CoreKit.MailSpaceMadeTask(
                    item: CoreKit.MailSpaceItem($0.item),
                    name: $0.name,
                    spaceName: $0.spaceName
                )
            },
            failure: state.failure.map(CoreKit.MailSpaceFailure.init)
        )
    }
}

// MARK: - Actions
extension CoreKit.MailThreadSpaceAction {

    var shared: any SharedSDK.MailThreadSpaceAction {
        switch self {
        case .openPicker: SharedSDK.MailThreadSpaceActionOpenPicker.shared
        case .retryProjects: SharedSDK.MailThreadSpaceActionRetryProjects.shared
        case .link(let spaceId, let projectId):
            SharedSDK.MailThreadSpaceActionLink(spaceId: spaceId, projectId: projectId)
        case .confirmLink: SharedSDK.MailThreadSpaceActionConfirmLink.shared
        case .dismissLink: SharedSDK.MailThreadSpaceActionDismissLink.shared
        case .closePicker: SharedSDK.MailThreadSpaceActionClosePicker.shared
        case .unlink(let project): SharedSDK.MailThreadSpaceActionUnlink(project: project.shared)
        case .openTaskForm(let project): SharedSDK.MailThreadSpaceActionOpenTaskForm(project: project.shared)
        case .createTask(let name, let day): SharedSDK.MailThreadSpaceActionCreateTask(name: name, day: day)
        case .closeTaskForm: SharedSDK.MailThreadSpaceActionCloseTaskForm.shared
        }
    }
}
