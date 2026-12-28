import CoreKit
import Foundation

/// Where dragged tasks go when they are let go now: into the group `section` between two shown tasks, or onto one,
/// under which they go.
struct TaskDropPlace: Equatable {

    let section: TaskSectionKind
    var after: String?
    var before: String?
    var onto: String?
    /// Where the line that shows the place is drawn, and how many levels it is moved in.
    var lineY: CGFloat = 0
    var depth = 0
}

/// One line of the list as a drag sees it, with its place in the list.
struct TaskDropLine: Equatable {

    enum Content: Equatable {

        case header
        case row(id: String, depth: Int)
    }

    let section: TaskSectionKind
    let content: Content
    let minY: CGFloat
    let maxY: CGFloat

    var rowId: String? {
        if case .row(let id, _) = content { id } else { nil }
    }

    var depth: Int {
        if case .row(_, let depth) = content { depth } else { 0 }
    }
}

/// Finds the place under the pointer. Over the middle of a task that can take the dragged ones they go under it, as in
/// Reminders; elsewhere they go between tasks, on the level of the task below. Nothing goes into the late group from
/// another one, and nothing between or onto the dragged tasks themselves.
enum TaskDropRule {

    /// The part of a row, from its top and its bottom, that means "between" rather than "onto".
    private static let edge = 0.28

    /// Whether the `dragged` tasks may be below `row` in the tree: a tree is of one tenant, and a task the person only
    /// reads keeps its place in it, its own and as a parent.
    static func canBeBelow(_ dragged: [TaskRow], _ row: TaskRow) -> Bool {
        row.mayChange && dragged.allSatisfy { $0.mayChange && $0.spaceId == row.spaceId }
    }

    /// `lines` are the shown ones from top to bottom, `moving` the dragged tasks with the ones shown below them, and
    /// `areLate` whether all of them are in the late group, `canNest` whether every one may go under the task with
    /// the id, and `canIndent` whether they may stand on the level of the subtask with the id.
    static func place(
        at height: CGFloat,
        in lines: [TaskDropLine],
        moving: Set<String>,
        areLate: Bool,
        canNest: (String) -> Bool,
        canIndent: (String) -> Bool = { _ in true }
    ) -> TaskDropPlace? {
        guard let line = lines.last(where: { $0.minY <= height }) ?? lines.first else { return nil }
        let rows = lines.filter { $0.section == line.section && $0.rowId != nil }
        guard line.section != .late || areLate else { return nil }
        guard let id = line.rowId, let index = rows.firstIndex(of: line) else {
            return levelled(between(rows, before: 0, in: line, moving: moving), canIndent: canIndent)
        }
        let share = (height - line.minY) / max(line.maxY - line.minY, 1)
        if share > edge, share < 1 - edge, !moving.contains(id), canNest(id) {
            return TaskDropPlace(section: line.section, onto: id)
        }
        let place = between(rows, before: share < 0.5 ? index : index + 1, in: line, moving: moving)
        return levelled(place, canIndent: canIndent)
    }
}

// MARK: - Private
private extension TaskDropRule {

    /// The line of a place where the dragged tasks do not become subtasks starts at the top level.
    static func levelled(_ place: TaskDropPlace?, canIndent: (String) -> Bool) -> TaskDropPlace? {
        guard var place, place.depth > 0, let below = place.before, !canIndent(below) else { return place }
        place.depth = 0
        return place
    }

    static func isMoving(_ line: TaskDropLine, _ moving: Set<String>) -> Bool {
        line.rowId.map(moving.contains) ?? false
    }

    /// The place in front of the row at `index` of `rows`, passing over the dragged ones.
    static func between(
        _ rows: [TaskDropLine],
        before index: Int,
        in line: TaskDropLine,
        moving: Set<String>
    ) -> TaskDropPlace? {
        let above = rows.prefix(index).last { !isMoving($0, moving) }
        let below = rows.dropFirst(index).first { !isMoving($0, moving) }
        // A gap between two dragged tasks, or beside the only one, is where they are.
        if above == nil, below == nil, !rows.isEmpty { return nil }
        let lineY = index < rows.count ? rows[index].minY : (rows.last ?? line).maxY
        return TaskDropPlace(
            section: line.section,
            after: above?.rowId,
            before: below?.rowId,
            lineY: lineY,
            depth: below?.depth ?? 0
        )
    }
}
