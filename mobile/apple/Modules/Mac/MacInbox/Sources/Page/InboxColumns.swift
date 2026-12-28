import SwiftUI

/// How wide the list is beside the card. In a narrow place, such as the panel at the side, the two take turns.
struct InboxColumns: Equatable {

    // MARK: - Limits
    static let listRange: ClosedRange<CGFloat> = 220...460
    static let listDefault: CGFloat = 330
    static let detailMinimum: CGFloat = 330

    // MARK: - Properties
    /// nil when the list and the card take turns.
    let list: CGFloat?

    // MARK: - Init
    /// `listWidth` is what the person dragged the list to.
    init(width: CGFloat, listWidth: CGFloat) {
        guard width >= Self.listRange.lowerBound + Self.detailMinimum else {
            list = nil
            return
        }
        list = min(Self.clamped(listWidth), width - Self.detailMinimum)
    }

    static func clamped(_ width: CGFloat) -> CGFloat {
        min(max(width, listRange.lowerBound), listRange.upperBound)
    }
}
