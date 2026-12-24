import SwiftUI

/// What the list shows of its content between the bars over it and the bottom of the page. The content also scrolls
/// under the bars; that part does not count as shown.
struct TaskViewport: Equatable {

    // MARK: - Properties
    /// How far the content is scrolled, 0 at rest.
    let offset: CGFloat
    let height: CGFloat
    let contentHeight: CGFloat

    /// How near to an edge the pointer scrolls the list, and by how much each time.
    private static let band: CGFloat = 36
    private static let step: CGFloat = 9

    // MARK: - Init
    init(offset: CGFloat = 0, height: CGFloat = 0, contentHeight: CGFloat = 0) {
        self.offset = offset
        self.height = height
        self.contentHeight = contentHeight
    }

    init(_ geometry: ScrollGeometry) {
        self.init(
            offset: geometry.contentOffset.y + geometry.contentInsets.top,
            height: geometry.containerSize.height,
            contentHeight: geometry.contentSize.height
        )
    }

    // MARK: - Methods
    /// Whether the height `pointer` of the content is shown, and not under the bars.
    func shows(_ pointer: CGFloat) -> Bool { pointer >= offset && pointer <= offset + height }

    /// The offset to scroll to next while something is dragged at the height `pointer` of the content; nil away from
    /// the edges and where the list ends.
    func edgeStep(pointer: CGFloat) -> CGFloat? {
        let place = pointer - offset
        let speed: CGFloat
        if place < Self.band {
            speed = -Self.step
        } else if place > height - Self.band {
            speed = Self.step
        } else {
            return nil
        }
        let next = min(max(offset + speed, 0), max(contentHeight - height, 0))
        return next == offset ? nil : next
    }
}
