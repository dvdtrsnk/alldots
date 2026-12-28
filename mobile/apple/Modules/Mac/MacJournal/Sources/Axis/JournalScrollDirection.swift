import CoreGraphics

/// Which way a two-finger scroll goes, decided once from its first few points and kept until the fingers lift, so
/// that a scroll along the page never drifts sideways and a swipe never scrolls.
struct JournalScrollDirection: Equatable {

    // MARK: - Verdict
    enum Verdict: Equatable {

        case undecided, sideways, vertical
    }

    // MARK: - Properties
    private(set) var verdict = Verdict.undecided
    /// How far the fingers went before the verdict.
    private(set) var travel = CGSize.zero

    // MARK: - Methods
    /// Takes the next move of the fingers and answers which way the scroll goes.
    mutating func add(_ delta: CGSize) -> Verdict {
        guard verdict == .undecided else { return verdict }
        travel.width += delta.width
        travel.height += delta.height
        if max(abs(travel.width), abs(travel.height)) >= Self.threshold {
            verdict = abs(travel.width) > abs(travel.height) ? .sideways : .vertical
        }
        return verdict
    }

    /// How far, in points, the fingers go before the way counts.
    private static let threshold: CGFloat = 3
}
