import SwiftUI

/// Where the shown day's timeline and the items drawn on the day are in the day view, and what the day view's gestures
/// keep between their events. Gestures read the frames when they need them, outside SwiftUI's state, so a scroll does
/// not redraw the day view, nor does a move of the day pages, which moves every item's frame in each frame of the move;
/// only a view that follows `contentTop` or `menuHeldBackFor` redraws when it changes.
@MainActor
@Observable
final class CalendarDayFrames {

    // MARK: - Properties
    /// The timeline's content, which moves as the day scrolls.
    @ObservationIgnored var content = CGRect.zero
    /// The visible part of the timeline.
    @ObservationIgnored var viewport = CGRect.zero
    /// Where the finger of a drag over the day is, as the day view last handled it, and as the system last reported
    /// it with the content under it then.
    @ObservationIgnored var dropLocation: CGPoint?
    @ObservationIgnored var reportedLocation: CGPoint?
    @ObservationIgnored var dropContentTop: CGFloat = 0
    /// Where the finger carrying an item is, and the move last told to the shared layer.
    @ObservationIgnored var carryLocation: CGPoint?
    @ObservationIgnored var sentMove: CalendarSentMove?
    /// Where each item is drawn, by id: what a drag that lifts at a place lifted.
    @ObservationIgnored var items: [String: CGRect] = [:]
    /// Where each event block is drawn, by id, so a task held over one can be put into it.
    @ObservationIgnored var events: [String: CGRect] = [:]
    /// Where each task row inside an event block is drawn, by event and task.
    @ObservationIgnored var taskRows: [String: CalendarTaskRowFrame] = [:]
    /// The top of the content.
    private(set) var contentTop: CGFloat = 0
    /// An item just dropped, which stays held where it landed without its menu, as in the system Calendar, until a
    /// long press takes hold of it again.
    var menuHeldBackFor: String?

    // MARK: - Methods
    func update(content frame: CGRect) {
        content = frame
        if frame.minY != contentTop { contentTop = frame.minY }
    }
}

/// A move of a carried item as the shared layer is told it: the day, the quarter hour, the all-day row and the event
/// under the finger.
struct CalendarSentMove: Equatable {

    let day: String
    let quarter: Int
    let overAllDayRow: Bool
    let overEventId: String?
}
