import CoreKit
import SwiftUI

/// Where each event block is in the day view's space, so a task held over one can be put into it.
struct CalendarEventFramesKey: PreferenceKey {

    static let defaultValue: [String: CGRect] = [:]

    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue()) { _, new in new }
    }
}

/// Where each item is drawn in the day view's space, by id: what a drag that lifts at a place lifted.
struct CalendarItemFramesKey: PreferenceKey {

    static let defaultValue: [String: CGRect] = [:]

    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue()) { _, new in new }
    }
}

/// A task listed inside an event block: which task and event it is, and where its row is drawn in the day view's space.
struct CalendarTaskRowFrame: Equatable {

    let taskId: String
    let eventId: String
    let title: String
    let done: Bool
    let frame: CGRect
}

/// Where each task row inside an event block is drawn, so a drag that lifts there carries the task, not the event.
struct CalendarTaskRowFramesKey: PreferenceKey {

    static let defaultValue: [String: CalendarTaskRowFrame] = [:]

    static func reduce(value: inout [String: CalendarTaskRowFrame], nextValue: () -> [String: CalendarTaskRowFrame]) {
        value.merge(nextValue()) { _, new in new }
    }
}

/// Reports where a task row of an event is, by the event and the task.
struct CalendarTaskRowReporter: View {

    let taskId: String
    let eventId: String
    let title: String
    let done: Bool

    var body: some View {
        GeometryReader { proxy in
            Color.clear.preference(
                key: CalendarTaskRowFramesKey.self,
                value: [
                    "\(eventId)/\(taskId)": CalendarTaskRowFrame(
                        taskId: taskId, eventId: eventId, title: title, done: done,
                        frame: proxy.frame(in: .calendarDay)
                    )
                ]
            )
        }
    }
}

/// Where the selected block is in the day view's space, which the menu of its actions is placed beside.
struct CalendarSelectedFrameKey: PreferenceKey {

    static let defaultValue: CGRect? = nil

    static func reduce(value: inout CGRect?, nextValue: () -> CGRect?) {
        value = nextValue() ?? value
    }
}

/// Reports the frame of the block that is selected, which the menu of its actions is placed by.
struct SelectedFrameReporter: View {

    var body: some View {
        GeometryReader { proxy in
            Color.clear.preference(key: CalendarSelectedFrameKey.self, value: proxy.frame(in: .calendarDay))
        }
    }
}

/// Reports the frame of an item under its id, and of an event block also among the events a task can be put into.
struct CalendarItemFrameReporter: View {

    let id: String
    let isEvent: Bool

    var body: some View {
        GeometryReader { proxy in
            let frame = proxy.frame(in: .calendarDay)
            Color.clear
                .preference(key: CalendarItemFramesKey.self, value: [id: frame])
                .preference(key: CalendarEventFramesKey.self, value: isEvent ? [id: frame] : [:])
        }
    }
}

// MARK: - Row as an item
extension CalendarTaskRowFrame {

    /// The task as an item of the shown day, for the drag that lifts it.
    func asItem(on day: String) -> CalendarItem {
        CalendarItem(id: taskId, kind: .task, title: title, color: "#8E8E93", date: day, allDay: true, done: done)
    }
}
