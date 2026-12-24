import CoreKit

/// The tasks sent for creation whose rows have not come yet. The shared state does not name a created task, so its row
/// is the first unknown one with its title.
struct TaskArrivals: Equatable {

    // MARK: - Values
    private var awaiting: [String] = []
    private var known: Set<String> = []

    // MARK: - Methods
    /// A task titled `title` has been sent while the list shows `groups`.
    mutating func expect(title: String, in groups: [TaskGroup]) {
        if awaiting.isEmpty { known = Set(groups.flatMap(\.rows).map(\.id)) }
        awaiting.append(title)
    }

    /// The ids of the rows of `groups` that are the tasks being waited for, which are then no longer waited for.
    mutating func arrived(in groups: [TaskGroup]) -> [String] {
        guard !awaiting.isEmpty else { return [] }
        var arrived: [String] = []
        for row in groups.flatMap(\.rows) where !known.contains(row.id) {
            guard let index = awaiting.firstIndex(of: row.title) else { continue }
            awaiting.remove(at: index)
            known.insert(row.id)
            arrived.append(row.id)
        }
        return arrived
    }
}
