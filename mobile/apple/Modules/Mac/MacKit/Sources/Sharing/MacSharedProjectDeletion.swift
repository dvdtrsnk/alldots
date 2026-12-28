import AppKit
import CoreKit

/// Deleting a project that may be shared: a shared one ends for the others and goes to the trash of its owner.
public struct MacSharedProjectDeletion {

    public typealias Present = @MainActor (MacAlert, NSWindow?) async -> Bool

    /// `ordinary`: nothing was done, the item is deleted as any other. `handled`: it was told or cancelled. `gone`: the
    /// server took it.
    public enum Outcome: Sendable {
        case ordinary, handled, gone
    }

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    private let patience: Duration
    private let present: Present

    // MARK: - Init
    public init(
        models: any ScreenModelFactory,
        patience: Duration = .seconds(5),
        present: @escaping Present = { await $0.present(over: $1) }
    ) {
        self.models = models
        self.patience = patience
        self.present = present
    }

    // MARK: - Methods
    /// Reads how `projectId` is shared, asks what that needs and sends it. While events keep the sharing from ending
    /// nothing is sent, and `share` opens the sharing that lists them.
    @MainActor
    public func callAsFunction(
        _ projectId: String, title: String, over window: NSWindow?, share: @escaping @MainActor () -> Void
    ) async -> Outcome {
        let session = MacPageWork.shared.endedSessions
        let model = models.makeProjectSharing(projectId: projectId)
        let read = await first(of: model, within: patience) { $0.phase != .loading }
        guard !Task.isCancelled, session == MacPageWork.shared.endedSessions else { return .handled }
        guard let read, !read.isPartOfShared else { return .ordinary }
        switch read.phase {
        case .loading, .error, .none, .preview:
            return .ordinary
        case .preparing, .ending:
            _ = await present(
                failureAlert(ProjectSharingFailure(kind: nil, refusal: .transferRunning).macMessage), window
            )
            return .handled
        case .shared:
            let isOwner = read.role == .owner
            if isOwner, let reason = read.obstacle?.macReason(after: .return) {
                let told = await present(.eventsInTheWay(reason, obstacle: read.obstacle), window)
                if told, !Task.isCancelled, session == MacPageWork.shared.endedSessions { share() }
                return .handled
            }
            let question: MacAlert = isOwner ? .deletingSharedProject(named: title) : .leavingSharedProject
            guard await present(question, window), !Task.isCancelled,
                  session == MacPageWork.shared.endedSessions else { return .handled }
            // The model ignores what no longer fits, which would read as done: it is read and asked about anew.
            guard model.state.phase == .shared, model.state.role == read.role else {
                return await self(projectId, title: title, over: window, share: share)
            }
            MacOwnDepartures.shared.begin(projectId)
            return await send(
                isOwner ? .end(trash: true) : .leave, to: model, projectId: projectId, of: session, over: window
            )
        }
    }
}

// MARK: - Private
private extension MacSharedProjectDeletion {

    @MainActor
    func send(
        _ action: ProjectSharingAction,
        to model: any ProjectSharingScreenModel,
        projectId: String,
        of session: Int,
        over window: NSWindow?
    ) async -> Outcome {
        model.send(action)
        MacPageWork.shared.keep(while: { model.state.working }, isRefused: { model.state.writeFailure != nil })
        // The request ends by itself, so it is waited for without a limit. It is waited for, and its failure told, also
        // when the page that asked is gone: a task of its own takes no cancellation from the caller, and an alert
        // presented in a cancelled task does not show.
        let waiting = Task { @MainActor () -> Outcome in
            guard let ended = await first(of: model, within: nil, where: { !$0.working }),
                  session == MacPageWork.shared.endedSessions else { return .handled }
            guard let failure = ended.writeFailure else { return .gone }
            MacOwnDepartures.shared.cancel(projectId)
            _ = await present(failureAlert(failure.macMessage), window)
            return .handled
        }
        return await waiting.value
    }

    func failureAlert(_ message: String) -> MacAlert {
        MacAlert(title: String(localized: "sharing.failed", bundle: .module), message: message)
    }

    /// The first state of `model` that `matches`, the one it has now included; nil when `time` ran out before it or the
    /// task was cancelled.
    @MainActor
    func first(
        of model: any ProjectSharingScreenModel,
        within time: Duration?,
        where matches: @escaping @MainActor @Sendable (ProjectSharingState) -> Bool
    ) async -> ProjectSharingState? {
        if matches(model.state) { return model.state }
        let reading = Task { @MainActor () -> ProjectSharingState? in
            for await state in model.states() where matches(state) { return state }
            return nil
        }
        let timer = time.map { time in
            Task {
                try? await Task.sleep(for: time)
                reading.cancel()
            }
        }
        defer { timer?.cancel() }
        let state = await withTaskCancellationHandler { await reading.value } onCancel: { reading.cancel() }
        guard state == nil, !Task.isCancelled else { return state }
        // It may have come as the time ran out.
        return matches(model.state) ? model.state : nil
    }
}
