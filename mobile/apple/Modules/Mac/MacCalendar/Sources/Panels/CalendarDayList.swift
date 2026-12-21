import CoreKit
import MacKit
import SwiftUI

/// Everything on one day, one item under another: in the popover of a day whose cell has no room for it, and beside
/// the day view while nothing is selected.
struct CalendarDayList: View {

    // MARK: - Dependencies
    let day: CalDay
    @ObservedObject var board: CalendarBoard
    /// In a popover the day is named and the list goes there; beside the day view it only lists.
    var isPopover = true

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isPopover {
                Button { board.show(.day, day: day) } label: {
                    Text(verbatim: CalendarFormats.longDay(day)).font(MacTypography.bodyStrong)
                }
                .buttonStyle(.macQuiet)
                .foregroundStyle(.primary)
                .padding(.horizontal, 6)
                .padding(.top, 8)
                .accessibilityIdentifier(MacCalendarIdentifiers.listDay)
            }
            if items.isEmpty {
                Text("calendar.agenda.empty", bundle: .module)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(items, id: \.key) { item in
                            CalendarListRow(item: item, toggle: { board.toggle(taskId: item.id, inEventId: nil) }) {
                                open(item)
                            }
                        }
                    }
                    .padding(6)
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: isPopover ? 380 : .infinity)
                .fixedSize(horizontal: false, vertical: isPopover)
            }
        }
    }

    private var items: [CalendarItem] {
        (board.days[day]?.items ?? []).filter { $0.kind != .sleep }.sorted {
            ($0.allDay ? -1 : $0.startMinutes ?? 0, $0.key) < ($1.allDay ? -1 : $1.startMinutes ?? 0, $1.key)
        }
    }

    private func open(_ item: CalendarItem) {
        guard isPopover else {
            board.select(item, on: day, opens: true)
            return
        }
        board.listedDay = nil
        // The year has no place for an item to stand at; its day has.
        if board.mode == .year { board.show(.day, day: day) }
        board.select(item, on: day, opens: true)
    }
}

/// An item in a list: its mark, its title and its time, with the place or the note under them.
struct CalendarListRow: View {

    // MARK: - Dependencies
    let item: CalendarItem
    let toggle: () -> Void
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            mark.frame(width: 14, height: 18)
            Button(action: open) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: item.shownTitle)
                            .strikethrough(item.isClosed)
                            .foregroundStyle(item.isClosed ? .secondary : .primary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        if let detail {
                            Text(verbatim: detail)
                                .font(MacTypography.caption)
                                .foregroundStyle(item.noteWarns ? Color(nsColor: CalendarPalette.warning) : .secondary)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                    if let time = item.timeText {
                        Text(verbatim: time).font(MacTypography.caption).monospacedDigit().foregroundStyle(.secondary)
                            .fixedSize()
                    }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .macRow()
        .help(item.spoken)
        .accessibilityIdentifier(MacCalendarIdentifiers.listItem(item.id))
    }

    private var detail: String? { item.note ?? item.place.flatMap { $0.isEmpty ? nil : $0 } }

    @ViewBuilder private var mark: some View {
        if item.isTask {
            Button(action: toggle) {
                Image(systemName: item.skipped ? "xmark.circle" : item.done ? "smallcircle.filled.circle"
                    : item.missed ? "circle.dashed" : "circle")
                    .font(.system(size: 13))
                    .foregroundStyle(Color(calendar: item.color))
            }
            .buttonStyle(.plain)
            .disabled(!item.canToggle)
            .macHelp(Text(verbatim: CalendarItem.words(
                item.isClosed ? "calendar.toggle.open" : "calendar.toggle.done", item.shownTitle
            )))
        } else if item.kind == .birthday {
            Image(systemName: "gift.fill").font(.system(size: 10.5)).foregroundStyle(Color(calendar: item.color))
        } else {
            CalendarDot(color: item.color, size: 9)
        }
    }
}
