import CoreKit

/// What changes several tasks at once: the actions of one gesture. One undo takes them back, unless one of them cannot
/// be taken back, as finishing a repeating task or "won't do".
enum TaskBulk {

    /// Finishes every open one of `rows`, or opens them all again when none is open.
    static func toggleDone(_ rows: [TaskRow]) -> [TasksAction] {
        let open = rows.filter { !$0.done && !$0.skipped }
        return (open.isEmpty ? rows : open).map { .toggleDone(taskId: $0.id) }
    }

    /// Marks every one of `rows` as important, or none when all are.
    static func toggleFlag(_ rows: [TaskRow]) -> [TasksAction] {
        let flagged = !rows.allSatisfy(\.flagged)
        return rows.filter { $0.flagged != flagged }.map { .flag(taskId: $0.id, flagged: flagged) }
    }

    /// Says of every open one of `rows` that it will not be done, or of the finished ones when none is open.
    static func skip(_ rows: [TaskRow]) -> [TasksAction] {
        let open = rows.filter { !$0.done && !$0.skipped }
        return (open.isEmpty ? rows.filter { !$0.skipped } : open).map { .skip(taskId: $0.id) }
    }

    /// Moves `rows` to `day`, each with the times it has; a task without a day has none.
    static func move(_ rows: [TaskRow], to day: String?) -> [TasksAction] {
        rows.map {
            .reschedule(
                taskId: $0.id,
                date: day,
                timeFrom: day == nil ? nil : $0.timeFrom,
                timeTo: day == nil ? nil : $0.timeTo
            )
        }
    }

    // MARK: - Schedule
    /// The day and the times all of `rows` have; what differs is left out.
    static func commonSchedule(of rows: [TaskRow]) -> TaskSchedule {
        func common(_ value: KeyPath<TaskRow, String?>) -> String? {
            let values = Set(rows.map { $0[keyPath: value] })
            return values.count == 1 ? values.first ?? nil : nil
        }
        return TaskSchedule(date: common(\.date), timeFrom: common(\.timeFrom), timeTo: common(\.timeTo))
    }

    /// Writes to `rows` what changed between `old`, what they have in common, and `new`: a new day leaves each task its
    /// times, a new time its day, and a time that did not change is the task's own.
    static func reschedule(_ rows: [TaskRow], from old: TaskSchedule, to new: TaskSchedule) -> [TasksAction] {
        guard new.date != nil else { return move(rows, to: nil) }
        let removesTime = new.timeFrom == nil && old.timeFrom != nil
        return rows.map { row in
            let end = new.timeTo == old.timeTo ? row.timeTo : new.timeTo
            return .reschedule(
                taskId: row.id,
                date: new.date == old.date ? row.date : new.date,
                timeFrom: new.timeFrom == old.timeFrom ? row.timeFrom : new.timeFrom,
                timeTo: removesTime ? nil : end
            )
        }
    }

    // MARK: - Tree
    /// Those of `ids` that are not shown below another of them, in the order of the list: a change of the level of a
    /// task takes the tasks below it along.
    static func topmost(_ ids: [String], in groups: [TaskGroup]) -> [String] {
        ids.filter { id in !withSubtasks(Set(ids).subtracting([id]), in: groups).contains(id) }
    }

    /// `ids` with the tasks shown below them in `groups`, which move along.
    static func withSubtasks(_ ids: Set<String>, in groups: [TaskGroup]) -> Set<String> {
        var found = ids
        for group in groups {
            var depth: Int?
            for row in group.rows {
                if let above = depth, row.depth > above {
                    found.insert(row.id)
                } else {
                    depth = ids.contains(row.id) ? row.depth : nil
                }
            }
        }
        return found
    }
}
