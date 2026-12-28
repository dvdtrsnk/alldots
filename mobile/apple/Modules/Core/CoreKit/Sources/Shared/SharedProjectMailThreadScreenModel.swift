import Foundation
@preconcurrency internal import SharedSDK

/// The Kotlin `ProjectMailThreadViewModel` as a `ProjectMailThreadScreenModel`. Releasing the bridge closes the
/// Kotlin ViewModel.
@MainActor
final class SharedProjectMailThreadScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.ProjectMailThreadViewModel
    private let effectQueue: EffectQueue<ProjectMailThreadEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.ProjectMailThreadViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedProjectMailThreadScreenModel: ScreenModel {

    var state: ProjectMailThreadState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<ProjectMailThreadState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<ProjectMailThreadEffect> {
        effectQueue.stream()
    }

    func send(_ action: ProjectMailThreadAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedProjectMailThreadScreenModel {

    static func state(_ state: SharedSDK.ProjectMailThreadState) -> ProjectMailThreadState {
        ProjectMailThreadState(
            phase: phase(state.phase),
            failure: state.failure.map(FailureKind.init),
            refreshing: state.refreshing,
            subject: state.subject,
            projects: state.projects.map(project),
            addedBy: state.addedBy,
            messages: state.messages.map(SharedMailThreadScreenModel.message),
            tasks: state.tasks.map(SharedMailThreadScreenModel.task),
            canEdit: state.canEdit,
            canRemove: state.canRemove,
            canReply: state.canReply,
            hasOwn: state.hasOwn,
            creatingTask: state.creatingTask,
            takeOutFrom: state.takeOutFrom.map(project),
            question: state.question.map {
                ProjectMailTakeOut(projectId: $0.projectId, projectName: $0.projectName, others: $0.others)
            },
            takingOut: state.takingOut,
            actionFailed: state.actionFailed,
            sempTarget: state.sempTarget.map(SempTarget.init)
        )
    }

    static func action(_ action: ProjectMailThreadAction) -> any SharedSDK.ProjectMailThreadAction {
        action.shared
    }

    static func effect(_ effect: any SharedSDK.ProjectMailThreadEffect) -> ProjectMailThreadEffect {
        switch onEnum(of: effect) {
        case .close: .close
        case .preview(let preview):
            .preview(
                filename: preview.filename,
                contentType: preview.contentType,
                data: Data(base64Encoded: preview.base64) ?? { preconditionFailure("Kotlin encodes the bytes") }()
            )
        case .openFile(let file): .openFile(fileItemId: file.fileItemId, spaceId: file.spaceId)
        case .openTask(let task): .openTask(taskId: task.taskId, spaceId: task.spaceId)
        case .compose(let compose): .compose(MailComposeStart(compose.start))
        case .openOwnThread(let own): .openOwnThread(threadId: own.threadId)
        }
    }

    private static func phase(_ phase: SharedSDK.ProjectMailThreadPhase) -> ProjectMailThreadPhase {
        switch phase {
        case .loading: .loading
        case .content: .content
        case .error: .error
        }
    }

    private static func project(_ project: SharedSDK.ProjectMailProject) -> ProjectMailProject {
        ProjectMailProject(id: project.id, name: project.name)
    }
}

// MARK: - Actions
extension ProjectMailThreadAction {

    var shared: any SharedSDK.ProjectMailThreadAction {
        switch self {
        case .retry: SharedSDK.ProjectMailThreadActionRetry.shared
        case .refresh: SharedSDK.ProjectMailThreadActionRefresh.shared
        case .toggleMessage(let emailId): SharedSDK.ProjectMailThreadActionToggleMessage(emailId: emailId)
        case .showImages(let emailId): SharedSDK.ProjectMailThreadActionShowImages(emailId: emailId)
        case .preview(let emailId, let attachmentId):
            SharedSDK.ProjectMailThreadActionPreview(emailId: emailId, attachmentId: attachmentId)
        case .saveAttachment(let emailId, let attachmentId):
            SharedSDK.ProjectMailThreadActionSaveAttachment(emailId: emailId, attachmentId: attachmentId)
        case .open(let fileItemId): SharedSDK.ProjectMailThreadActionOpen(fileItemId: fileItemId)
        case .addTask: SharedSDK.ProjectMailThreadActionAddTask.shared
        case .openTask(let taskId): SharedSDK.ProjectMailThreadActionOpenTask(taskId: taskId)
        case .reply(let mode): SharedSDK.ProjectMailThreadActionReply(mode: mode.shared)
        case .openOwn: SharedSDK.ProjectMailThreadActionOpenOwn.shared
        case .takeOut(let projectId): SharedSDK.ProjectMailThreadActionTakeOut(projectId: projectId)
        case .confirmTakeOut: SharedSDK.ProjectMailThreadActionConfirmTakeOut.shared
        case .dismissTakeOut: SharedSDK.ProjectMailThreadActionDismissTakeOut.shared
        case .dismissFailure: SharedSDK.ProjectMailThreadActionDismissFailure.shared
        }
    }
}
