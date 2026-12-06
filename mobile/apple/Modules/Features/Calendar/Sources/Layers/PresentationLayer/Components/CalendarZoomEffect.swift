import SwiftUI

/// How a view of the calendar looks partway into or out of a change of zoom: scaled about `anchor`, moved down by
/// `offset`, and shown by `share`. A month that keeps its row of the selected day (`keepsRow`, in a change to or from
/// a day) is not faded as a whole: through `calendarZoomFaded` its parts above that row fade, the row itself fades
/// into the day's week strip it moves onto, and the rows below it slide down by `drop`, off the screen, as the system
/// Calendar's do. A day in that change moves only its header, down by `stripShift` so its week strip lies on the
/// month's row, through `calendarZoomStripShift`, and fades as a whole, so its timeline comes in where it rests. Any
/// other view fades as a whole. At rest it is shown whole and adds no offscreen pass.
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
    /// How far a month that keeps its row moves the rows below that row down, out of the screen.
    var drop: CGFloat = 0
    /// How far a day moves its header down, so its week strip lies on the month's row of the selected day.
    var stripShift: CGFloat = 0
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
            .environment(\.calendarZoomDrop, keepsRow && share < 1 ? drop : 0)
            .environment(\.calendarZoomStripShift, share < 1 ? stripShift : 0)
            .opacity(isParked ? 0 : keepsRow ? 1 : share)
            .scaleEffect(scale, anchor: anchor)
            .offset(y: offset)
    }
}

/// Hides a part of a month in a change to or from a day: a part above the selected day's row, and that row itself,
/// which the day's week strip takes the place of, fade; a part below it slides down out of the screen, unfaded.
struct CalendarZoomFade: ViewModifier {

    /// Where a part of a month lies from the row of the selected day.
    enum Part: Equatable {
        case above
        case kept
        case below
    }

    var part = Part.above
    @Environment(\.calendarZoomFaded)
    private var isFaded
    @Environment(\.calendarZoomDrop)
    private var drop

    func body(content: Content) -> some View {
        content
            .opacity(isFaded && part != .below ? 0 : 1)
            .offset(y: part == .below ? drop : 0)
    }
}

// MARK: - Environment
extension EnvironmentValues {

    /// Whether a month's parts beside its row of the selected day are hidden, while it is changed to or from a day. It
    /// flips once when the change starts, and the animation of that change carries the parts' opacity over.
    @Entry var calendarZoomFaded = false

    /// How far a month's rows below its row of the selected day are moved down, while it is changed to or from a day.
    @Entry var calendarZoomDrop: CGFloat = 0

    /// How far the day's header is moved down, its week strip onto the month's row of the selected day, while the day
    /// is changed to or from a month.
    @Entry var calendarZoomStripShift: CGFloat = 0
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
