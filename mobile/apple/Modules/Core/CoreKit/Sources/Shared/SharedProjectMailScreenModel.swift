@preconcurrency internal import SharedSDK

/// The Kotlin `ProjectMailViewModel` as a `ProjectMailScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedProjectMailScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.ProjectMailViewModel
    private let effectQueue: EffectQueue<ProjectMailEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.ProjectMailViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedProjectMailScreenModel: ScreenModel {

    var state: ProjectMailState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<ProjectMailState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<ProjectMailEffect> {
        effectQueue.stream()
    }

    func send(_ action: ProjectMailAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedProjectMailScreenModel {

    static func state(_ state: SharedSDK.ProjectMailState) -> ProjectMailState {
        ProjectMailState(
            phase: phase(state.phase),
            failure: state.failure.map(FailureKind.init),
            refreshing: state.refreshing,
            loadingMore: state.loadingMore,
            hasMore: state.hasMore,
            threads: state.threads.map(thread)
        )
    }

    static func action(_ action: ProjectMailAction) -> any SharedSDK.ProjectMailAction {
        action.shared
    }

    static func effect(_ effect: any SharedSDK.ProjectMailEffect) -> ProjectMailEffect {
        switch onEnum(of: effect) {
        case .openThread(let open): .openThread(threadId: open.threadId, spaceId: open.spaceId)
        }
    }

    private static func phase(_ phase: SharedSDK.ProjectMailPhase) -> ProjectMailPhase {
        switch phase {
        case .loading: .loading
        case .content: .content
        case .empty: .empty
        case .error: .error
        }
    }

    private static func thread(_ item: SharedSDK.ProjectMailThreadItem) -> ProjectMailThreadItem {
        ProjectMailThreadItem(
            threadId: item.threadId,
            subject: item.subject,
            senderName: item.senderName,
            senderAddress: item.senderAddress,
            lastMessageAt: item.lastMessageAt,
            preview: item.preview,
            messageCount: Int(item.messageCount),
            hasAttachment: item.hasAttachment,
            addedByName: item.addedByName,
            subprojectName: item.subprojectName
        )
    }
}

// MARK: - Actions
extension ProjectMailAction {

    var shared: any SharedSDK.ProjectMailAction {
        switch self {
        case .retry: SharedSDK.ProjectMailActionRetry.shared
        case .refresh: SharedSDK.ProjectMailActionRefresh.shared
        case .loadMore: SharedSDK.ProjectMailActionLoadMore.shared
        case .open(let threadId): SharedSDK.ProjectMailActionOpen(threadId: threadId)
        }
    }
}
