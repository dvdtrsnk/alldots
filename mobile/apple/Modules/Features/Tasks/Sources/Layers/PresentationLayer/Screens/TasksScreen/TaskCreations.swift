import CoreKit

/// The tasks created from the card since the list was last settled. They stay where the person wrote them, above the
/// row with the dashed circle, instead of jumping to the group their day puts them in.
struct TaskCreations: Equatable {

    // MARK: - Values
    private var awaiting: [String] = []
    private var known: Set<String> = []
    private(set) var pinned: [String] = []

    var isEmpty: Bool { awaiting.isEmpty && pinned.isEmpty }

    // MARK: - Methods
    /// A task titled `title` has been sent for creation while the list shows `groups`.
    mutating func expect(title: String, in groups: [TaskGroup]) {
        if awaiting.isEmpty { known = Set(groups.flatMap(\.rows).map(\.id)).union(pinned) }
        awaiting.append(title)
    }

    /// Pins the rows of `groups` that are the tasks being waited for.
    mutating func observe(_ groups: [TaskGroup]) {
        guard !awaiting.isEmpty else { return }
        for row in groups.flatMap(\.rows) where !known.contains(row.id) {
            guard let index = awaiting.firstIndex(of: row.title) else { continue }
            awaiting.remove(at: index)
            known.insert(row.id)
            pinned.append(row.id)
        }
    }

    /// The list is arranged again: every task goes to its group.
    mutating func settle() {
        self = TaskCreations()
    }
}
