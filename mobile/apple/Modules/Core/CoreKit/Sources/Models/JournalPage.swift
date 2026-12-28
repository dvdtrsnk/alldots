import Foundation

/// The kinds of period the diary keeps a page for. The time axis shows every kind but `.quarter` and `.week`.
public enum JournalPeriodKind: Equatable, Hashable, Codable, Sendable {

    case year
    case quarter
    case month
    case week
    case day
}

/// Which page of the diary: the period it belongs to, named by its canonical key (`2026-Q4`, `2026-W42`).
public struct JournalPageRef: Equatable, Hashable, Codable, Sendable {

    public let kind: JournalPeriodKind
    public let period: String

    public init(kind: JournalPeriodKind, period: String) {
        self.kind = kind
        self.period = period
    }
}

public struct JournalPage: Equatable, Sendable {

    public let ref: JournalPageRef

    public init(ref: JournalPageRef) {
        self.ref = ref
    }
}
