import Foundation

/// Whether the People search of the invitee picker runs: nothing typed, on its way, answered, or failed with
/// `FailureKind` (`nil` for an unexpected failure).
public enum InviteeSearchPhase: Equatable, Sendable {

    case idle
    case searching
    case ready
    case failed(FailureKind?)
}

/// What a row of the invitee picker offers: an e-mail address of a person, a typed address no person found has, or a
/// person or a typed number without an address, who can only be sent a message.
public enum InviteeRowKind: Equatable, Sendable {

    case personAddress
    case newAddress
    case message
}

/// One row of the invitee picker. An address row has `address` and is `picked` while the person keeps it; a message
/// row has no address and `phone` is the number to send the message to, when one is known.
public struct InviteeRow: Equatable, Sendable {

    public let kind: InviteeRowKind
    public let name: String?
    public let address: String?
    public let phone: String?
    public let personId: String?
    public let picked: Bool

    public init(
        kind: InviteeRowKind,
        name: String?,
        address: String?,
        phone: String? = nil,
        personId: String? = nil,
        picked: Bool = false
    ) {
        self.kind = kind
        self.name = name
        self.address = address
        self.phone = phone
        self.personId = personId
        self.picked = picked
    }
}

/// An invitee the person picked and has not confirmed yet. `savesToPeople` tells that confirming creates a person for
/// the address, `canChooseSave` that the person may turn that on or off.
public struct PickedInvitee: Equatable, Sendable {

    public let address: String
    public let name: String?
    public let personId: String?
    public let savesToPeople: Bool
    public let canChooseSave: Bool

    public init(
        address: String,
        name: String?,
        personId: String?,
        savesToPeople: Bool = false,
        canChooseSave: Bool = false
    ) {
        self.address = address
        self.name = name
        self.personId = personId
        self.savesToPeople = savesToPeople
        self.canChooseSave = canChooseSave
    }
}

/// A mailbox an invitation by mail can be sent from.
public struct InviteMailbox: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let address: String

    public init(id: String, name: String, address: String) {
        self.id = id
        self.name = name
        self.address = address
    }
}

/// The invitee picker. `rows` answer `query`; `picked` are kept across searches until confirmed. `mailboxes` are listed
/// when an event that invites by mail has several to send from, and `mailboxId` is the chosen one. `saving` while the
/// people to save are created; `notice` a failed save or mailbox read; `canConfirm` once confirming is possible.
/// `noMailbox` says an event that invites by mail cannot be confirmed: no mailbox has an address to send from.
public struct InviteePickerState: Equatable, Sendable {

    public var query: String
    public var phase: InviteeSearchPhase
    public var rows: [InviteeRow]
    public var picked: [PickedInvitee]
    public var mailboxes: [InviteMailbox]
    public var mailboxId: String?
    public var saving: Bool
    public var notice: FailureKind?
    public var canConfirm: Bool
    public var noMailbox: Bool

    public init(
        query: String = "",
        phase: InviteeSearchPhase = .idle,
        rows: [InviteeRow] = [],
        picked: [PickedInvitee] = [],
        mailboxes: [InviteMailbox] = [],
        mailboxId: String? = nil,
        saving: Bool = false,
        notice: FailureKind? = nil,
        canConfirm: Bool = false,
        noMailbox: Bool = false
    ) {
        self.query = query
        self.phase = phase
        self.rows = rows
        self.picked = picked
        self.mailboxes = mailboxes
        self.mailboxId = mailboxId
        self.saving = saving
        self.notice = notice
        self.canConfirm = canConfirm
        self.noMailbox = noMailbox
    }
}

public enum InviteePickerAction: Equatable, Sendable {

    /// Searches People for a name, an e-mail address or a phone number.
    case search(String)
    /// Searches again after a failed search.
    case retry
    /// Picks the address row with the address; picking it again unpicks it.
    case toggle(address: String)
    case setSaveToPeople(address: String, save: Bool)
    case selectMailbox(String)
    /// Saves the people to save, then hands the picked invitees over.
    case confirm
    case dismissNotice
}

public enum InviteePickerEffect: Equatable, Sendable {

    /// The person confirmed the invitees, to be sent from `mailboxId` by an event that invites by mail.
    case confirmed([Invitee], mailboxId: String?)
}

public typealias InviteePickerScreenModel = ScreenModel<InviteePickerState, InviteePickerAction, InviteePickerEffect>

/// Invitee picker screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedInviteePickerScreenModel =
    ScriptedScreenModel<InviteePickerState, InviteePickerAction, InviteePickerEffect>
