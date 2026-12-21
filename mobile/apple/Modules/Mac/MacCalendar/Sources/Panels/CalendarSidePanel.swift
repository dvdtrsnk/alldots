import CoreKit
import MacKit
import SwiftUI

/// Beside the day view: the small month, and under it the details of the selected item or what else is on the day.
struct CalendarSidePanel: View {

    // MARK: - Dependencies
    @ObservedObject var board: CalendarBoard
    let calendars: [CalendarRow]
    let models: any ScreenModelFactory

    static let width: CGFloat = 316

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            CalendarMiniMonth(day: board.day, today: board.today, marks: { _ in 0 }) { board.reveal($0) }
                .padding(.horizontal, 42)
                .padding(.vertical, 12)
            Divider()
            if let item = board.selectedItem, item.hasDetails {
                CalendarEditorHolder(item: item, board: board, calendars: calendars, models: models, isAtSide: true)
                    .id(item.key)
            } else if let item = board.selectedItem {
                CalendarFactView(item: item)
                Spacer(minLength: 0)
            } else {
                CalendarDayList(day: board.day, board: board, isPopover: false)
                Spacer(minLength: 0)
            }
        }
        .frame(width: Self.width)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.side)
    }
}

/// Keeps the editor of an item for as long as its details are shown, and hands it back to the page when they close.
struct CalendarEditorHolder: View {

    // MARK: - Dependencies
    let item: CalendarItem
    let board: CalendarBoard
    let calendars: [CalendarRow]
    let models: any ScreenModelFactory
    var isAtSide = false
    @State private var editor: CalendarEditor?

    // MARK: - Body
    var body: some View {
        Group {
            if let editor {
                CalendarEditorView(
                    editor: editor, item: item, board: board, calendars: calendars, isAtSide: isAtSide
                )
            } else {
                Color.clear.frame(height: 150)
            }
        }
        .onAppear {
            guard editor == nil else { return }
            let made = board.editor(for: item, models: models)
            if !board.editors.contains(where: { $0 === made }) { board.editors.append(made) }
            editor = made
        }
        .onDisappear {
            editor.map(board.retire)
            editor = nil
        }
    }
}

/// What is not an item of the person's own and only tells something: a birthday, a holiday or the trace of a task.
struct CalendarFactView: View {

    let item: CalendarItem

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if item.kind == .birthday {
                    Image(systemName: "gift.fill").foregroundStyle(Color(calendar: item.color))
                } else {
                    CalendarDot(color: item.color)
                }
                Text(verbatim: item.shownTitle).font(.system(size: 15, weight: .semibold))
            }
            if let day = item.firstDay {
                Text(verbatim: [CalendarFormats.fullDay(day), item.timeText].compactMap { $0 }.joined(separator: ", "))
                    .foregroundStyle(.secondary)
            }
            if let note = item.note { Text(verbatim: note).foregroundStyle(.secondary) }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.fact)
    }
}
