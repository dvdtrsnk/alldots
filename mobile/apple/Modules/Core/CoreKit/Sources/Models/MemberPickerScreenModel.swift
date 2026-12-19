import Foundation

public enum MemberPickerPhase: Equatable, Sendable {

    case loading, content, error
}

/// A member the picker lists; `chosen` marks the ones that are assigned.
public struct MemberPickerRow: Equatable, Sendable, Identifiable {

    public let member: MemberView
    public let chosen: Bool

    public var id: String { member.userId }

    public init(member: MemberView, chosen: Bool) {
        self.member = member
        self.chosen = chosen
    }
}

/// The members of a space to pick from: the active ones, and a former member only while that member is chosen.
public struct MemberPickerState: Equatable, Sendable {

    public var phase: MemberPickerPhase
    public var failure: FailureKind?
    public var rows: [MemberPickerRow]

    public init(phase: MemberPickerPhase = .loading, failure: FailureKind? = nil, rows: [MemberPickerRow] = []) {
        self.phase = phase
        self.failure = failure
        self.rows = rows
    }
}

public enum MemberPickerAction: Equatable, Sendable {

    case retry
    /// Marks or unmarks a member; a former member who is not chosen cannot be marked.
    case toggle(userId: String)
    /// Hands the chosen members to the screen that opened the picker.
    case confirm
}

public enum MemberPickerEffect: Equatable, Sendable {

    /// The members the person ended with, their user ids.
    case confirmed([String])
}

public typealias MemberPickerScreenModel = ScreenModel<MemberPickerState, MemberPickerAction, MemberPickerEffect>

/// Member picker screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedMemberPickerScreenModel =
    ScriptedScreenModel<MemberPickerState, MemberPickerAction, MemberPickerEffect>
