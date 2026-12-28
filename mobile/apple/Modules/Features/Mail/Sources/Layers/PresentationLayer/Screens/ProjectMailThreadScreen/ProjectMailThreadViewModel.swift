import Combine
import CoreKit
import Foundation

/// Thin adapter between the screen of a project's conversation and its shared screen model: republishes the state,
/// forwards intents, maps each effect to the router and holds the file the system's preview shows. It owns the model;
/// releasing it closes the shared ViewModel behind the model.
@MainActor
final class ProjectMailThreadViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any ProjectMailThreadScreenModel
    private let router: any MailRouting

    // MARK: - State
    private var choseProject = false

    // MARK: - Published Properties
    @Published private(set) var state: ProjectMailThreadState
    /// Counts the requests to leave the screen; the screen goes back whenever it grows.
    @Published private(set) var closeRequests = 0
    /// The attachment being previewed, as a temporary file that is removed with the preview.
    @Published private(set) var previewURL: URL?
    /// The attachment could not be written for the preview.
    @Published var isPreviewFailed = false

    // MARK: - Init
    init(model: any ProjectMailThreadScreenModel, router: any MailRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and routes shared effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: ProjectMailThreadAction) {
        if case .takeOut(let projectId) = action { choseProject = projectId != nil }
        model.send(action)
    }

    /// Drops the choice of the project to take the conversation out of, unless a project was chosen: the dialog
    /// reports its closing before the state that answers the choice has arrived.
    func dismissProjectChoice() {
        guard !choseProject, !state.takeOutFrom.isEmpty else { return }
        send(.dismissTakeOut)
    }

    /// Opens the project `projectId` of the conversation, which is in the space `spaceId`.
    func openProject(_ projectId: String, spaceId: String) {
        router.showInSpace(MailSpaceItem(kind: .project, spaceId: spaceId, itemId: projectId))
    }

    func closePreview() {
        guard let shown = previewURL else { return }
        previewURL = nil
        MailAttachmentFile.remove(shown)
    }

    /// Reloads in place and returns once the conversation is no longer refreshing, which ends a pull to refresh.
    func refresh() async {
        model.send(.refresh)
        for await state in model.states() where !state.refreshing && state.phase != .loading {
            break
        }
    }
}

// MARK: - Private
private extension ProjectMailThreadViewModel {

    func route(_ effect: ProjectMailThreadEffect) {
        switch effect {
        case .close:
            closePreview()
            closeRequests += 1
        case .preview(let filename, _, let data):
            closePreview()
            previewURL = MailAttachmentFile.write(data, named: filename)
            isPreviewFailed = previewURL == nil
        case .openFile(let fileItemId, let spaceId):
            router.showInSpace(MailSpaceItem(kind: .file, spaceId: spaceId, itemId: fileItemId))
        case .openTask(let taskId, let spaceId):
            router.showInSpace(MailSpaceItem(kind: .task, spaceId: spaceId, itemId: taskId))
        case .compose(let start): router.showCompose(start)
        case .openOwnThread(let threadId): router.showThread(threadId: threadId)
        }
    }
}
