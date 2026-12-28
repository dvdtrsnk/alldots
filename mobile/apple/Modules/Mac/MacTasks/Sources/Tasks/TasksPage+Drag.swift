import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - Drag
extension TasksPage {

    func dragged(from row: TaskRow) -> [String] { targets(of: row) }

    func beginDrag(_ row: TaskRow) -> NSItemProvider {
        commit()
        drag.begin(dragged(from: row))
        return MacSempDrag(target: sempTarget(row)).itemProvider
    }

    /// The task as Semp shows it: its title, and when it is, what it is under, its project and how it repeats.
    func sempTarget(_ row: TaskRow) -> SempTarget {
        let kind = groups.first { $0.rows.contains { $0.id == row.id } }?.kind ?? .noDate
        let parts = [
            WorkFormatting.whenText(for: row, in: kind, today: IsoDay.today()),
            row.parentTrail.joined(separator: " › "),
            row.projectTitle ?? "",
            WorkFormatting.repeatText(for: row)
        ]
        let meta = parts.filter { !$0.isEmpty }.joined(separator: " · ")
        return SempTarget(
            kind: .task,
            title: row.title,
            meta: meta.isEmpty ? nil : meta,
            itemId: row.id,
            spaceId: row.spaceId
        )
    }

    /// Nothing is moved while a card is open or the list is searched, whose order is not the real one.
    var dropDelegate: TaskDropDelegate {
        TaskDropDelegate(
            session: drag,
            isEnabled: session == nil && !searching,
            place: { dropPlace(at: $0) },
            hover: { scrollAtEdge(pointer: $0) },
            move: { ids, place in
                write(.moveTasks(
                    taskIds: ids,
                    section: place.section,
                    afterTaskId: place.after,
                    beforeTaskId: place.before,
                    ontoTaskId: place.onto
                ))
            }
        )
    }

    private func dropPlace(at height: CGFloat) -> TaskDropPlace? {
        // A drag over the bars reaches the list under them, where nobody sees what the task would go beside.
        guard viewport.shows(height + (drag.listTop ?? 0)) else { return nil }
        let dragged = Set(drag.ids)
        let moved = rows.filter { dragged.contains($0.id) }
        let late = groups.first { $0.kind == .late }?.rows.map(\.id) ?? []
        let mayBeBelow = { (id: String) in
            rows.first { $0.id == id }.map { TaskDropRule.canBeBelow(moved, $0) } ?? false
        }
        return TaskDropRule.place(
            at: height,
            in: dropLines,
            moving: TaskBulk.withSubtasks(dragged, in: groups),
            areLate: dragged.isSubset(of: late),
            canNest: { id in mayBeBelow(id) && moved.allSatisfy { $0.nestTargets.contains(id) } },
            canIndent: mayBeBelow
        )
    }

    /// The lines on the screen and just beside it: the place of one the lazy list let go of may be an old one.
    private var dropLines: [TaskDropLine] {
        let top = viewport.offset - (drag.listTop ?? 0) - TaskRowView.height
        let shown = top...(top + viewport.height + 2 * TaskRowView.height)
        func frame(_ line: TaskListLine) -> CGRect? {
            drag.frames[line].flatMap { $0.maxY >= shown.lowerBound && $0.minY <= shown.upperBound ? $0 : nil }
        }
        return groups.flatMap { group -> [TaskDropLine] in
            let header = frame(.header(group.kind)).map {
                TaskDropLine(section: group.kind, content: .header, minY: $0.minY, maxY: $0.maxY)
            }
            let rows = group.rows.compactMap { row in
                frame(.row(row.id)).map {
                    TaskDropLine(
                        section: group.kind,
                        content: .row(id: row.id, depth: row.depth),
                        minY: $0.minY,
                        maxY: $0.maxY
                    )
                }
            }
            return [header].compactMap { $0 } + rows
        }
    }

    // MARK: - Marks
    /// The line between two tasks where the dragged ones would go, at the level they would take.
    @ViewBuilder var dropMark: some View {
        if let place = drag.place, place.onto == nil {
            HStack(spacing: 0) {
                Circle().strokeBorder(Theme.Colors.appAccent, lineWidth: 2).frame(width: 8, height: 8)
                Capsule().fill(Theme.Colors.appAccent).frame(height: 2)
            }
            .padding(.leading, 8 + TaskRowView.indentWidth * CGFloat(place.depth))
            .offset(y: place.lineY - 4)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }

    /// The task the dragged ones would go under.
    @ViewBuilder
    func dropFill(_ row: TaskRow) -> some View {
        if drag.place?.onto == row.id {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.row)
                .fill(Theme.Colors.appAccent.opacity(0.08))
                .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
        }
    }

    // MARK: - Edge scroll
    /// Scrolls the list while the pointer holds a task near its upper or lower edge; nil once the drag left the list.
    func scrollAtEdge(pointer: CGFloat?) {
        edgeScroll?.cancel()
        edgeScroll = nil
        guard let pointer, let top = drag.listTop else { return }
        // The pointer rests on the screen while the content moves under it.
        let place = pointer + top - viewport.offset
        edgeScroll = Task {
            while !Task.isCancelled, let next = viewport.edgeStep(pointer: viewport.offset + place) {
                scroll.scrollTo(y: next)
                try? await Task.sleep(for: .milliseconds(16))
            }
        }
    }
}

/// What the pointer holds while tasks are dragged: the task's title and how many there are.
struct TaskDragPreview: View {

    // MARK: - Dependencies
    let row: TaskRow
    let count: Int

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .strokeBorder(Color(macHex: row.projectColor) ?? .secondary, lineWidth: 1.25)
                .frame(width: 15, height: 15)
            Text(verbatim: row.title).font(MacTypography.body).lineLimit(1).widthCapped(260)
            if count > 1 {
                Text(verbatim: count.formatted())
                    .font(MacTypography.groupHeader)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 18, minHeight: 18)
                    .background(Theme.Colors.appAccent, in: .capsule)
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 32)
        .macCard(radius: MacMetrics.Radius.row)
        .macShadow(.drag)
        // The picture the pointer holds ends at the edge of the view, which would cut the shadow.
        .padding(MacMetrics.Spacing.medium)
    }
}
