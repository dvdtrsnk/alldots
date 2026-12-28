import Combine
import CoreKit
import Foundation

/// The button of the sheet whose request is on its way; it shows the progress in place of its label.
enum SharingButton: Equatable {

    case `continue`
    case confirm
    case invite
    case end
    case trash
    case leave
    case feed
    case feedRevocation
    /// The menu of a person or of an invitation, by the id of its row.
    case person(String)
}

/// Thin adapter between the sharing sheet and its shared screen model: republishes the state, keeps the drafts of the
/// invitation the person is typing and asks for a confirmation before what cannot be taken back. It owns the model;
/// releasing it closes the shared ViewModel behind the model.
@MainActor
final class SharingViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any ProjectSharingScreenModel
    private let router: any SharingRouting
    private let copyToPasteboard: @MainActor (String) -> Void

    /// Set while the person's own leave or deletion may end the sheet, which then closes the project too.
    private var endsByOwnAction = false
    /// Set while the deletion the person asked for runs, which the sheet may be closed before.
    private var isDeleting = false

    // MARK: - Published Properties
    @Published private(set) var state: ProjectSharingState
    @Published var email = "" {
        didSet {
            if email != oldValue && state.invalidAddress != nil { model.send(.dismissFailure) }
        }
    }
    @Published var role: SpaceRole = .editor
    @Published var isInviting = false
    @Published var confirmation: SharingConfirmation?
    @Published private(set) var isFinished = false
    @Published private(set) var pressed: SharingButton?

    // MARK: - Init
    init(
        model: any ProjectSharingScreenModel,
        router: any SharingRouting,
        copyToPasteboard: @escaping @MainActor (String) -> Void = FeedLinkPasteboard.copy
    ) {
        self.model = model
        self.router = router
        self.copyToPasteboard = copyToPasteboard
        state = model.state
        if let draft = router.takeDraft() {
            email = draft.email
            role = draft.role
        }
    }

    // MARK: - Methods
    /// Applies shared state and routes shared effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.apply($0) },
            onEffect: { [weak self] in self?.route($0) }
        )
        if isDeleting {
            isDeleting = false
            let deletion = AbandonedDeletion(model: model, router: router)
            router.awaitAbandonedDeletion { await deletion.wait() }
        }
    }

    var isOwner: Bool {
        state.role == .owner
    }

    /// Whether a new share or a new end can be asked for: while events stand in the way it would end the same way.
    var offersNewTry: Bool {
        !state.hasEventsInTheWay
    }

    var trimmedEmail: String {
        email.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var canSendInvitation: Bool {
        !trimmedEmail.isEmpty
    }

    /// Whether `button` is the one whose request runs.
    func isBusy(_ button: SharingButton) -> Bool {
        state.working && pressed == button
    }

    /// When the member's active feed link was made; `nil` without a link or with a time that cannot be read.
    var feedLinkSince: Date? {
        guard state.feedLinkActive, let created = state.feedLinkCreatedAt else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: created) ?? ISO8601DateFormatter().date(from: created)
    }

    /// The address of the link just made with the `webcal` scheme, which opens the Calendar app's subscription.
    var feedLinkSubscribeUrl: URL? {
        guard let address = state.feedLinkUrl, var components = URLComponents(string: address) else { return nil }
        components.scheme = "webcal"
        return components.url
    }

    /// Opens an event that stands in the way. Before the project is shared it is the person's own. Opening it closes
    /// the sheet, so what was typed is kept for the next one.
    func open(_ event: BlockingEvent) {
        if !trimmedEmail.isEmpty { router.keepDraft(SharingDraft(email: email, role: role)) }
        router.openEvent(itemId: event.id, spaceId: state.phase == .shared ? state.spaceId : nil)
    }

    func retry() {
        model.send(.retry)
    }

    func continueToPreview() {
        send(.continue(invitees: [ProjectInvitee(email: trimmedEmail, role: role)]), from: .continue)
    }

    func back() {
        model.send(.back)
    }

    func confirmSharing() {
        send(.confirm, from: .confirm)
    }

    func startInviting() {
        isInviting = true
    }

    func cancelInviting() {
        clearDrafts()
    }

    func invite() {
        send(.invite(email: trimmedEmail, role: role), from: .invite)
    }

    func revoke(_ invitation: ProjectPendingInvitationRow) {
        send(.revoke(invitationId: invitation.id), from: .person(invitation.id))
    }

    func changeRole(of person: ProjectPersonRow, to role: SpaceRole) {
        send(.changeRole(userId: person.userId, role: role), from: .person(person.userId))
    }

    func setCalendarWriteThrough(_ isOn: Bool) {
        // The switch shows no progress of its own, so no button may take it over.
        pressed = nil
        model.send(.setCalendarWriteThrough(isOn))
    }

    func createFeedLink() {
        send(.createFeedLink, from: .feed)
    }

    /// Sends what the person confirmed.
    func perform(_ confirmation: SharingConfirmation) {
        switch confirmation {
        case .end:
            send(.end(trash: false), from: .end)
        case .trash:
            // While a request runs the shared screen takes no other, which then is not the person's deletion.
            if !state.working {
                endsByOwnAction = true
                isDeleting = true
            }
            send(.end(trash: true), from: .trash)
        case .leave:
            if !state.working { endsByOwnAction = true }
            send(.leave, from: .leave)
        case .remove(let person):
            send(.remove(userId: person.userId), from: .person(person.userId))
        case .handOver(let person):
            send(.handOver(userId: person.userId), from: .person(person.userId))
        case .replaceFeedLink:
            send(.replaceFeedLink, from: .feed)
        case .revokeFeedLink:
            send(.revokeFeedLink, from: .feedRevocation)
        }
    }

    /// Puts the address of the link just made on the pasteboard.
    func copyFeedLink() {
        if let address = state.feedLinkUrl { copyToPasteboard(address) }
    }

    func dismissFailure() {
        model.send(.dismissFailure)
    }
}

// MARK: - Private
private extension SharingViewModel {

    func send(_ action: ProjectSharingAction, from button: SharingButton) {
        pressed = button
        model.send(action)
    }

    /// Shows `new`; the drafts are cleared once the invitation they made is sent or the project is shared. A second
    /// invitation finds the confirmation of the one before still up, so the end of its own request counts too.
    func apply(_ new: ProjectSharingState) {
        let old = state
        state = new
        let sharedNow = new.phase == .shared && old.phase != .shared
        let sentNow = new.invitationSent && new.writeFailure == nil
            && (!old.invitationSent || (old.working && !new.working && pressed == .invite))
        if sharedNow || sentNow { clearDrafts() }
        // A request that ends with the project still shared did not end its sharing.
        let stayedShared = old.working && !new.working && new.phase == .shared
        if sharedNow || stayedShared || new.writeFailure != nil {
            endsByOwnAction = false
            isDeleting = false
        }
    }

    func clearDrafts() {
        email = ""
        role = .editor
        isInviting = false
    }

    func route(_ effect: ProjectSharingEffect) {
        switch effect {
        case .sharingEnded:
            isFinished = true
        case .projectGone:
            isDeleting = false
            if endsByOwnAction { router.closeProject() }
            isFinished = true
        }
    }
}
