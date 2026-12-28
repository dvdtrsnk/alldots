/// Accessibility identifiers of the sharing sheet, `sharing.<element>`.
enum MacSharingIdentifiers {

    // MARK: - Elements
    static let sheet = "sharing.sheet"
    static let email = "sharing.email"
    static let role = "sharing.role"
    static let `continue` = "sharing.continue"
    static let back = "sharing.back"
    static let confirm = "sharing.confirm"
    static let done = "sharing.done"
    static let cancel = "sharing.cancel"
    static let retry = "sharing.retry"
    static let failure = "sharing.failure"
    static let failureDismiss = "sharing.failureDismiss"
    static let notice = "sharing.notice"
    static let contents = "sharing.contents"
    static let calendar = "sharing.calendar"
    static let progress = "sharing.progress"
    static let invite = "sharing.invite"
    static let send = "sharing.send"
    static let end = "sharing.end"
    static let leave = "sharing.leave"
    static let feedStatus = "sharing.feedStatus"
    static let feedUrl = "sharing.feedUrl"
    static let feedCreate = "sharing.feedCreate"
    static let feedReplace = "sharing.feedReplace"
    static let feedRevoke = "sharing.feedRevoke"
    static let feedCopy = "sharing.feedCopy"
    static let feedSubscribe = "sharing.feedSubscribe"

    // MARK: - Prefixes
    /// Followed by the id of the person or of the invitation.
    static let personPrefix = "sharing.person."
    static let personMenuPrefix = "sharing.personMenu."
    static let invitationPrefix = "sharing.invitation."
    static let invitationMenuPrefix = "sharing.invitationMenu."
    /// Followed by the item id of the event.
    static let blockedEventPrefix = "sharing.blockedEvent."
}
