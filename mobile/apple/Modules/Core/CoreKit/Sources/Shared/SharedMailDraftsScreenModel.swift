@preconcurrency internal import SharedSDK

/// The Kotlin `MailDraftsViewModel` as a `MailDraftsScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedMailDraftsScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see that releasing the bridge closes it.
    let viewModel: SharedSDK.MailDraftsViewModel
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.MailDraftsViewModel) {
        self.viewModel = viewModel
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedMailDraftsScreenModel: ScreenModel {

    var state: MailDraftsState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<MailDraftsState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<Never> {
        AsyncStream { $0.finish() }
    }

    func send(_ action: MailDraftsAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedMailDraftsScreenModel {

    static func state(_ state: SharedSDK.MailDraftsState) -> MailDraftsState {
        MailDraftsState(phase: phase(state), drafts: state.drafts.map(draft), actionFailed: state.actionFailed)
    }

    static func action(_ action: MailDraftsAction) -> any SharedSDK.MailDraftsAction {
        switch action {
        case .retry: SharedSDK.MailDraftsActionRetry.shared
        case .refresh: SharedSDK.MailDraftsActionRefresh.shared
        case .discard(let id): SharedSDK.MailDraftsActionDiscard(draftId: id)
        case .dismissFailure: SharedSDK.MailDraftsActionDismissFailure.shared
        }
    }

    private static func phase(_ state: SharedSDK.MailDraftsState) -> MailDraftsPhase {
        switch state.phase {
        case .loading: .loading
        case .content: .content
        case .error: .failure(state.failure.map(FailureKind.init))
        }
    }

    private static func draft(_ item: SharedSDK.MailDraftItem) -> MailDraftItem {
        MailDraftItem(
            id: item.id,
            mailboxId: item.mailboxId,
            threadId: item.threadId,
            subject: item.subject,
            recipients: item.recipients,
            preview: item.preview,
            updatedAt: item.updatedAt,
            hasAttachment: item.hasAttachment,
            bySemp: item.bySemp
        )
    }
}
