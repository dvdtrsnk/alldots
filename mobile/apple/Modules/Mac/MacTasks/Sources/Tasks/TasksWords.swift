import CoreKit
import Foundation

/// The sentences of the list that hold a name or a number.
enum TasksWords {

    static func openCount(_ count: Int) -> String {
        String(localized: "tasks.openCount \(count)", bundle: .module)
    }

    static func nothingFound(_ search: String) -> String {
        String(format: String(localized: "tasks.search.empty", bundle: .module), locale: .current, search)
    }
}

/// Deleting tasks: which ask first, and the words of the question and of what was done.
enum TaskDeletion {

    /// Whether deleting `rows` takes more than the rows themselves: subtasks, or every occurrence of a series.
    static func asks(for rows: [TaskRow]) -> Bool {
        rows.contains { $0.hasSubtasks || $0.repeats != .never }
    }

    static func title(of rows: [TaskRow]) -> String {
        guard rows.count == 1, let row = rows.first else {
            return String(localized: "tasks.delete.titleMany \(rows.count)", bundle: .module)
        }
        return String(format: String(localized: "tasks.delete.title", bundle: .module), locale: .current, row.title)
    }

    static func message(of rows: [TaskRow]) -> String {
        var parts: [String] = []
        if rows.count == 1 {
            if rows[0].hasSubtasks { parts.append(String(localized: "tasks.delete.withSubtasks", bundle: .module)) }
            if rows[0].repeats != .never { parts.append(String(localized: "tasks.delete.repeating", bundle: .module)) }
        } else {
            if rows.contains(where: \.hasSubtasks) {
                parts.append(String(localized: "tasks.delete.manyWithSubtasks", bundle: .module))
            }
            if rows.contains(where: { $0.repeats != .never }) {
                parts.append(String(localized: "tasks.delete.manyRepeating", bundle: .module))
            }
        }
        return parts.joined(separator: " ")
    }

    static func button(for rows: [TaskRow]) -> String {
        rows.count == 1
            ? String(localized: "details.delete.task", bundle: .module)
            : String(localized: "tasks.delete.many", bundle: .module)
    }

    static func done(_ deleted: DeletedTask) -> String {
        guard deleted.count == 1 else {
            return String(localized: "tasks.deleted.many \(deleted.count)", bundle: .module)
        }
        return String(format: String(localized: "tasks.deleted", bundle: .module), locale: .current, deleted.title)
    }
}
