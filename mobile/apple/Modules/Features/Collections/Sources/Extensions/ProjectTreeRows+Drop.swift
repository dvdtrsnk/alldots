import CoreKit

// MARK: - Drops on a section's rows
extension [ProjectTreeRow] {

    /// The ids of the project `projectId` and of the rows shown below it, which follow it with a greater depth. A
    /// project under a closed one is no row, so it can be dropped on by nobody and is not listed. Empty for a project
    /// that is not a row of these.
    func shownSubtree(of projectId: String) -> Set<String> {
        guard let start = firstIndex(where: { $0.id == projectId }) else { return [] }
        let depth = self[start].depth
        let below = self[(start + 1)...].prefix { $0.depth > depth }
        return Set([projectId] + below.map(\.id))
    }

    /// Whether the project being dragged may be dropped on the row `targetId`: not on itself and not on a row below it
    /// in this section. This only decides which rows light up and take a drop; the shared ViewModel still refuses
    /// every invalid move itself, a system project and a tree too deep included. So a row that lies below the dragged
    /// project only in a section where the dragged project is not shown lights up, and the drop on it is refused with
    /// the reason. A drag whose project is not known (it began in another window) may land anywhere.
    func accepts(dragged projectId: String?, onto targetId: String) -> Bool {
        guard let projectId else { return true }
        return !shownSubtree(of: projectId).contains(targetId)
    }
}

// MARK: - Drops on the top level
extension [CollectionSection] {

    /// Whether a project of these sections lies under another one, which is when the top level has something to take.
    var hasNestedProjects: Bool {
        contains { section in section.tree.contains(where: \.hasParent) }
    }

    /// Whether the project being dragged may be dropped on the top level: not when it lies under no project already.
    func acceptsTopLevel(dragged projectId: String?) -> Bool {
        guard let projectId else { return true }
        let row = lazy.flatMap(\.tree).first { $0.id == projectId }
        return row?.hasParent ?? true
    }
}
