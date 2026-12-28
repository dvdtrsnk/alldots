import CoreKit
import SwiftUI

/// An event or a task with a time, drawn as a block of the day timeline: a bar and a tinted body with the title, the
/// place and time, and the tasks that sit inside an event.
struct CalendarTimedItemView: View {

    // MARK: - Dependencies
    let item: CalendarItem
    let selected: Bool
    let dropTarget: Bool
    let dragging: Bool
    /// Where the block is drawn, in minutes of the day; it differs from the item's own while it is dragged.
    let range: (start: Int, end: Int)
    /// How tall the block is, which decides how much of the item it has room to say.
    let height: CGFloat
    /// The checkbox of the task `itemId`, on its own block or in the event `inEventId`.
    let onToggle: (_ itemId: String, _ inEventId: String?) -> Void
    /// The quick second tap on the checkbox of the task on its own block: it will not be done.
    let onSkip: (_ itemId: String, _ inEventId: String?) -> Void
    let onOpenTask: (String) -> Void
    @Environment(\.calendarCarriedTaskRow)
    private var carriedTaskRow

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            if item.isTask {
                CalendarTaskCheckbox(
                    done: item.done,
                    skipped: item.skipped,
                    tint: selected ? .white : item.tint,
                    size: 18,
                    enabled: item.canToggle,
                    label: item.toggleLabel,
                    onSkip: { onSkip(item.id, nil) },
                    toggle: { onToggle(item.id, nil) }
                )
                .padding(.leading, 8)
                .padding(.top, Layout.checkboxTop(height))
            } else {
                Rectangle().fill(selected ? Color.clear : item.tint).frame(width: 4)
            }
            VStack(alignment: .leading, spacing: 2) {
                header
                if let time = timeText, Layout.showsTime(height, taskRows: shownTasks) {
                    Text(time).font(.caption2).foregroundStyle(secondaryStyle).lineLimit(1)
                }
                if let place = item.place, Layout.showsDetails(height) {
                    Text(place).font(.caption2).foregroundStyle(secondaryStyle).lineLimit(1)
                }
                if let missed = item.missedDescription, Layout.showsDetails(height) {
                    Text(missed).font(.caption2).foregroundStyle(warningStyle)
                } else if let carried = item.carriedDescription, Layout.showsDetails(height) {
                    Text(carried).font(.caption2).foregroundStyle(secondaryStyle)
                }
                ForEach(item.tasks.prefix(shownTasks)) { task in
                    taskRow(task)
                }
                if dropTarget {
                    Text("calendar.dropInto", bundle: .module)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(item.tint)
                }
            }
            .padding(.horizontal, 6)
            .padding(.vertical, Layout.verticalPadding(height))
            Spacer(minLength: 0)
        }
        // Exactly the height the timeline gives the block, content from the top: a chip too short for its lines
        // cuts them off rather than growing and being centred over its neighbours.
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .frame(height: height, alignment: .top)
        .background(selected ? item.tint : item.tint.opacity(item.isTask ? 0.08 : 0.16))
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay { outline }
        .opacity(dragging ? 0.85 : 1)
        .shadow(color: .black.opacity(dragging ? 0.25 : 0), radius: dragging ? 8 : 0, y: 3)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(accessibilityText)
        .accessibilityIdentifier(CalendarIdentifiers.item(item.id))
        .sempTarget(of: item, meta: timeText)
    }
}

// MARK: - Layout
extension CalendarTimedItemView {

    /// What a block of a given height has room for: a chip under about 40 points says its title alone, as the system
    /// Calendar's does, one with room for a second line adds the time, and a tall one the place and the tasks.
    enum Layout {

        /// The time goes under the title when there is room left after the task rows, which come first.
        static func showsTime(_ height: CGFloat, taskRows: Int = 0) -> Bool { height >= 40 + CGFloat(taskRows) * 18 }

        static func showsDetails(_ height: CGFloat) -> Bool { height >= 64 }

        /// How many of an event's `count` tasks fit under its title: what the person put into the event is shown
        /// before its time is.
        static func taskRows(_ height: CGFloat, count: Int) -> Int { min(count, max(Int((height - 25) / 18), 0)) }

        static func titleLines(_ height: CGFloat) -> Int { height >= 64 ? 2 : 1 }

        static func verticalPadding(_ height: CGFloat) -> CGFloat { height < 30 ? 2 : 4 }

        static func checkboxTop(_ height: CGFloat) -> CGFloat { height < 30 ? 2 : 4 }
    }
}

// MARK: - Subviews
private extension CalendarTimedItemView {

    var shownTasks: Int { Layout.taskRows(height, count: item.tasks.count) }

    var header: some View {
        HStack(spacing: 4) {
            Text(item.displayTitle)
                .font(.caption.weight(.semibold))
                .foregroundStyle(titleStyle)
                .lineLimit(Layout.titleLines(height))
            if let note = item.traceDescription {
                Text(note).font(.caption2).foregroundStyle(Color.orange).lineLimit(1)
            }
            if !item.tasks.isEmpty {
                Text("\(item.tasks.filter(\.isDone).count)/\(item.tasks.count)")
                    .font(.caption2)
                    .foregroundStyle(secondaryStyle)
            }
            if item.tentative {
                Image(systemName: "questionmark.circle").font(.caption2).foregroundStyle(secondaryStyle)
            }
        }
    }

    func taskRow(_ task: CalendarEventTask) -> some View {
        HStack(spacing: 4) {
            CalendarTaskCheckbox(
                done: task.isDone,
                skipped: task.skipped,
                tint: rowHeld(task) ? .white : item.tint,
                size: 12,
                enabled: item.offersTaskRings && !task.isLocked,
                label: task.toggleLabel,
                onSkip: { onSkip(task.id, item.id) },
                toggle: { onToggle(task.id, item.id) }
            )
            Text(task.title)
                .font(.caption2)
                .foregroundStyle(rowHeld(task) ? AnyShapeStyle(Color.white) : task.isDone ? secondaryStyle : titleStyle)
                .lineLimit(1)
            if let note = task.stateNote, !rowHeld(task) {
                Text(note)
                    .font(.caption2)
                    .foregroundStyle(task.isNotDoneHere ? AnyShapeStyle(Color.orange) : secondaryStyle)
                    .lineLimit(1)
            }
        }
        // A task held here stands out in the event's colour, ready to be carried; carried away, it stays faint here
        // until it lands.
        .padding(.horizontal, rowHeld(task) ? 4 : 0)
        .padding(.vertical, rowHeld(task) ? 1 : 0)
        .background(rowHeld(task) ? item.tint : Color.clear, in: RoundedRectangle(cornerRadius: 4))
        .shadow(color: .black.opacity(rowHeld(task) ? 0.2 : 0), radius: 4, y: 2)
        .scaleEffect(rowHeld(task) ? 1.04 : 1, anchor: .leading)
        .opacity(rowCarried(task) ? 0.3 : 1)
        .animation(.snappy(duration: 0.2), value: carriedTaskRow)
        // The whole width of the event is the row's, for a tap and for the long press that lifts the task.
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture { onOpenTask(task.id) }
        .background {
            CalendarTaskRowReporter(taskId: task.id, eventId: item.id, title: task.title, done: task.isDone)
        }
    }

    func rowHeld(_ task: CalendarEventTask) -> Bool {
        carriedTaskRow?.key == CalendarRowCarry.key(eventId: item.id, taskId: task.id) && carriedTaskRow?.away == false
    }

    func rowCarried(_ task: CalendarEventTask) -> Bool {
        carriedTaskRow?.key == CalendarRowCarry.key(eventId: item.id, taskId: task.id) && carriedTaskRow?.away == true
    }

    /// A held block is the colour of its calendar all through, with white words, as in the system Calendar.
    var titleStyle: AnyShapeStyle {
        if selected { return AnyShapeStyle(Color.white) }
        return item.isClosed ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary)
    }

    var secondaryStyle: AnyShapeStyle {
        selected ? AnyShapeStyle(Color.white.opacity(0.85)) : AnyShapeStyle(.secondary)
    }

    /// A missed task's note is orange, as its outline, until the block is held and filled with its colour.
    var warningStyle: AnyShapeStyle {
        selected ? secondaryStyle : AnyShapeStyle(Color.orange)
    }

    @ViewBuilder var outline: some View {
        let shape = RoundedRectangle(cornerRadius: 6)
        if item.isGhost {
            shape.strokeBorder(Color.orange, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        } else if dropTarget {
            shape.strokeBorder(item.tint, lineWidth: 2)
        }
    }

    var timeText: String? {
        guard item.startMinutes != nil else { return nil }
        return item.hasEnd || dragging ? CalendarDates.range(from: range.start, to: range.end)
            : CalendarDates.clock(minutes: range.start)
    }

    var accessibilityText: String {
        [item.title, timeText, item.place].compactMap { $0 }.joined(separator: ", ")
    }
}
