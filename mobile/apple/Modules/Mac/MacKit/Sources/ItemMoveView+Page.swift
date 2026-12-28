import CoreKit

/// What a page that asked for a move to another tenant waits for, in one place for all of them.
public extension ItemMoveView {

    /// The confirmed move is not answered yet, so the store of a page that closes is kept.
    var isBeingMade: Bool { working }
    /// The move was not made.
    var isRefused: Bool { refusal != nil || failure != nil }
    /// The move waits for the person: an offer to confirm, or why it did not happen.
    var isQuestion: Bool { offer != nil || isRefused }
}
