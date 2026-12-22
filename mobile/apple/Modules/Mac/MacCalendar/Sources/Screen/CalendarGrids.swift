import CoreKit
import SwiftUI

/// The hour grid in SwiftUI.
struct CalendarTimelineGrid: NSViewRepresentable {

    // MARK: - Dependencies
    let board: CalendarBoard
    let span: Int
    let input: CalendarTimelineView.Input

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> CalendarTimelineView {
        let view = CalendarTimelineView(span: span, first: span == 1 ? board.day : board.day.monday)
        view.actions = board
        view.metrics.hourHeight = board.hourHeight
        board.timeline = view
        return view
    }

    func updateNSView(_ view: CalendarTimelineView, context: Context) { view.show(input) }
}

/// The weeks of the month in SwiftUI.
struct CalendarMonthGridView: NSViewRepresentable {

    // MARK: - Dependencies
    let board: CalendarBoard
    let input: CalendarMonthView.Input

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> CalendarMonthView {
        let view = CalendarMonthView(month: board.day)
        view.actions = board
        board.month = view
        return view
    }

    func updateNSView(_ view: CalendarMonthView, context: Context) { view.show(input) }
}

// MARK: - Input
extension CalendarBoard {

    var timelineInput: CalendarTimelineView.Input {
        var input = CalendarTimelineView.Input()
        input.version = version
        input.today = today
        input.now = state.nowMinutes
        input.selectedKey = selectedItem?.key
        input.selectedDay = selection?.day
        input.isAnchored = isOpen || isDraftOpen || wantsReveal
        input.drag = state.drag
        input.sleepDrag = state.sleepDrag
        input.draft = draft
        input.hourHeight = hourHeight
        return input
    }

    var monthInput: CalendarMonthView.Input {
        var input = CalendarMonthView.Input()
        input.version = version
        input.today = today
        input.now = state.nowMinutes
        input.month = day.firstOfMonth
        input.selectedKey = selectedItem?.key
        input.selectedDay = selection?.day
        input.isAnchored = isOpen || isDraftOpen || listedDay != nil
        input.listedDay = listedDay
        input.drag = state.drag
        input.draft = draft
        return input
    }
}
