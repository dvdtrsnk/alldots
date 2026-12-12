@preconcurrency internal import SharedSDK

/// The Kotlin `InviteePickerViewModel` as an `InviteePickerScreenModel`. Releasing the bridge closes the Kotlin
/// ViewModel.
@MainActor
final class SharedInviteePickerScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.InviteePickerViewModel
    private let effectQueue: EffectQueue<InviteePickerEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.InviteePickerViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedInviteePickerScreenModel: ScreenModel {

    var state: InviteePickerState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<InviteePickerState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<InviteePickerEffect> {
        effectQueue.stream()
    }

    func send(_ action: InviteePickerAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedInviteePickerScreenModel {

    static func state(_ state: SharedSDK.InviteePickerState) -> InviteePickerState {
        InviteePickerState(
            query: state.query,
            phase: phase(state),
            rows: state.rows.map(row),
            picked: state.picked.map {
                PickedInvitee(
                    address: $0.address,
                    name: $0.name,
                    personId: $0.personId,
                    savesToPeople: $0.savesToPeople,
                    canChooseSave: $0.canChooseSave
                )
            },
            mailboxes: state.mailboxes.map { InviteMailbox(id: $0.id, name: $0.name, address: $0.address) },
            mailboxId: state.mailboxId,
            saving: state.saving,
            notice: state.notice.map(FailureKind.init),
            canConfirm: state.canConfirm,
            noMailbox: state.noMailbox
        )
    }

    static func action(_ action: InviteePickerAction) -> any SharedSDK.InviteePickerAction {
        switch action {
        case .search(let text): SharedSDK.InviteePickerActionSearch(text: text)
        case .retry: SharedSDK.InviteePickerActionRetry.shared
        case .toggle(let address): SharedSDK.InviteePickerActionToggle(address: address)
        case .setSaveToPeople(let address, let save):
            SharedSDK.InviteePickerActionSetSaveToPeople(address: address, save: save)
        case .selectMailbox(let id): SharedSDK.InviteePickerActionSelectMailbox(mailboxId: id)
        case .confirm: SharedSDK.InviteePickerActionConfirm.shared
        case .dismissNotice: SharedSDK.InviteePickerActionDismissNotice.shared
        }
    }

    static func effect(_ effect: any SharedSDK.InviteePickerEffect) -> InviteePickerEffect {
        switch onEnum(of: effect) {
        case .confirmed(let confirmed):
            .confirmed(confirmed.invitees.map(Invitee.init), mailboxId: confirmed.mailboxId)
        }
    }

    private static func phase(_ state: SharedSDK.InviteePickerState) -> InviteeSearchPhase {
        switch state.phase {
        case .idle: .idle
        case .searching: .searching
        case .ready: .ready
        case .error: .failed(state.failure.map(FailureKind.init))
        }
    }

    private static func row(_ row: SharedSDK.InviteeRow) -> InviteeRow {
        let kind: InviteeRowKind = switch row.kind {
        case .personAddress: .personAddress
        case .newAddress: .newAddress
        case .message: .message
        }
        return InviteeRow(
            kind: kind,
            name: row.name,
            address: row.address,
            phone: row.phone,
            personId: row.personId,
            picked: row.picked
        )
    }
}
