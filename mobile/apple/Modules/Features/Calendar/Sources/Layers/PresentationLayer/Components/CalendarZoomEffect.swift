import SwiftUI

/// How a view of the calendar looks partway into or out of a change of zoom: scaled about `anchor`, moved down by
/// `offset`, and shown by `share`. A month that keeps its row of the selected day (`keepsRow`, in a change to or from
/// a day) fades only its other parts, through `calendarZoomFaded`; any other view fades as a whole. At rest it is
/// shown whole and adds no offscreen pass.
///
/// `share` is only ever 0 or 1: the animation of a change moves a view between its hidden look and its shown one, and
/// SwiftUI interpolates the opacity, scale and offset itself. Nothing is recomputed from frame to frame, in particular
/// not the parts of a month, which are told once that they fade and once that they do not.
struct CalendarZoomEffect: ViewModifier, Equatable {

    // MARK: - Properties
    var scale: CGFloat = 1
    var anchor: UnitPoint = .center
    var offset: CGFloat = 0
    var share: Double = 0
    var keepsRow = false
    /// Set while the view waits, mounted and laid out, to be the next one to come in: nothing of it shows.
    var isParked = false

    /// The same view at rest, fully shown, which this look animates from or to.
    var shown: Self {
        Self(anchor: anchor, share: 1, keepsRow: keepsRow)
    }

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .environment(\.calendarZoomFaded, keepsRow && share < 1)
            .opacity(isParked ? 0 : keepsRow ? 1 : share)
            .scaleEffect(scale, anchor: anchor)
            .offset(y: offset)
    }
}

/// Fades a part of a month in a change to or from a day, unless it is the part that stays (`isKept`).
struct CalendarZoomFade: ViewModifier {

    var isKept = false
    @Environment(\.calendarZoomFaded)
    private var isFaded

    func body(content: Content) -> some View {
        content.opacity(isHidden ? 0 : 1)
    }

    private var isHidden: Bool { isFaded && !isKept }
}

// MARK: - Environment
extension EnvironmentValues {

    /// Whether a month's parts beside its row of the selected day are hidden, while it is changed to or from a day. It
    /// flips once when the change starts, and the animation of that change carries the parts' opacity over.
    @Entry var calendarZoomFaded = false
}

/// Whether the view of a layer is the one shown. A view that is not shown yet, one that is parked or just come out of
/// the park, takes what changed meanwhile at once, as a view made new would have it. It is read where a change is
/// handled and never in a body, so that showing the view does not evaluate it again.
@MainActor
final class CalendarLayerVisibility: Equatable {

    var isShown = true

    nonisolated static func == (lhs: CalendarLayerVisibility, rhs: CalendarLayerVisibility) -> Bool { lhs === rhs }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry var calendarLayerVisibility = CalendarLayerVisibility()
}
