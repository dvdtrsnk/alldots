import SwiftUI

/// Where the reader is in a conversation, as far as it decides whether the view goes along with what changes.
struct SempTimelinePlace: Equatable {

    // MARK: - Properties
    /// Whether the last message is in sight, or nearly.
    let isAtEnd: Bool
    let contentHeight: CGFloat
    /// The height between the bars.
    let viewportHeight: CGFloat

    // MARK: - Decisions
    /// `visibleMaxY` reaches down behind the bar at the bottom, so the end of the content rests `bottomBar` above it.
    static func isAtEnd(contentHeight: CGFloat, visibleMaxY: CGFloat, bottomBar: CGFloat) -> Bool {
        contentHeight + bottomBar - visibleMaxY < 120
    }

    /// Whether somebody who `wasAtEnd` is taken to it again: a composer that grows or a window that shrinks does not
    /// cover the last message, and an answer in the making stays in sight. Such a change comes in several steps, so
    /// `wasAtEnd` is where the reader was before the first of them and not what `old` says.
    func followsEnd(since old: SempTimelinePlace, wasAtEnd: Bool, isAnswering: Bool) -> Bool {
        guard wasAtEnd else { return false }
        return viewportHeight != old.viewportHeight || (isAnswering && contentHeight > old.contentHeight)
    }
}

// MARK: - Geometry
extension SempTimelinePlace {

    init(_ geometry: ScrollGeometry) {
        self.init(
            isAtEnd: Self.isAtEnd(
                contentHeight: geometry.contentSize.height,
                visibleMaxY: geometry.visibleRect.maxY,
                bottomBar: geometry.contentInsets.bottom
            ),
            contentHeight: geometry.contentSize.height,
            viewportHeight: geometry.containerSize.height
        )
    }
}
