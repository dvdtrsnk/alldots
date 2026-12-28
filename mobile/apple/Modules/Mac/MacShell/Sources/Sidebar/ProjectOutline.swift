import CoreKit

/// The projects as one tree for the sidebar. The shared layer nests the projects inside the areas of the all-projects
/// list, where a project stands in every area it has and its subprojects under it; here each project stands once, under
/// its parent, in the order the areas list them.
struct ProjectOutline: Equatable {

    // MARK: - Node
    struct Node: Equatable, Identifiable {

        let id: String
        let title: String
        let color: String?
        let status: String?
        /// Shown only for a project below it that matches what the list is narrowed by.
        let isDimmed: Bool
        let isClosed: Bool
        let hasParent: Bool
        /// The shared project it is in; nil for a personal one.
        let spaceId: String?
        /// It is the root of a shared project.
        let isShared: Bool
        /// The person can only read it.
        let readOnly: Bool
        /// The person may put it under another parent; where they can only read, their own place of a shared project,
        /// its pin and leaving stay theirs.
        let takesNewParent: Bool
        fileprivate(set) var children: [String] = []

        /// Whether the person may rename it, set its status and add a subproject.
        var canEdit: Bool { !readOnly }

        /// What Semp is given when the row is dragged to it.
        func sempTarget(named name: String) -> SempTarget {
            SempTarget(kind: .project, title: name, itemId: id, spaceId: spaceId)
        }
    }

    /// One row of the opened tree.
    struct Row: Equatable, Identifiable {

        let node: Node
        let depth: Int
        let isExpanded: Bool

        var id: String { node.id }
    }

    // MARK: - Properties
    private(set) var roots: [String] = []
    private(set) var nodes: [String: Node] = [:]
    private var parents: [String: String] = [:]

    // MARK: - Init
    init(sections: [CollectionSection]) {
        var order: [String] = []
        for section in sections {
            var path: [String] = []
            for row in Self.rows(of: section) {
                path = Array(path.prefix(row.depth))
                if nodes[row.id] == nil {
                    nodes[row.id] = Node(row)
                    order.append(row.id)
                }
                if let parent = path.last, parents[row.id] == nil {
                    parents[row.id] = parent
                    nodes[parent]?.children.append(row.id)
                }
                path.append(row.id)
            }
        }
        // A project whose parent no area shows stands at the top.
        roots = order.filter { parents[$0] == nil }
    }

    private static func rows(of section: CollectionSection) -> [ProjectTreeRow] {
        guard section.tree.isEmpty else { return section.tree }
        return section.rows.map { ProjectTreeRow(row: $0, depth: 0, childCount: 0, expanded: false, dimmed: false) }
    }

    // MARK: - Reading
    var isEmpty: Bool { nodes.isEmpty }

    /// The rows of the tree below `ids`, with the projects opened for which `isExpanded` answers true.
    func rows(from ids: [String], isExpanded: (String) -> Bool) -> [Row] {
        var rows: [Row] = []
        append(ids, depth: 0, isExpanded: isExpanded, to: &rows)
        return rows
    }

    private func append(_ ids: [String], depth: Int, isExpanded: (String) -> Bool, to rows: inout [Row]) {
        for node in ids.compactMap({ nodes[$0] }) {
            let expanded = !node.children.isEmpty && isExpanded(node.id)
            rows.append(Row(node: node, depth: depth, isExpanded: expanded))
            if expanded { append(node.children, depth: depth + 1, isExpanded: isExpanded, to: &rows) }
        }
    }
}

// MARK: - Node
private extension ProjectOutline.Node {

    init(_ row: ProjectTreeRow) {
        self.init(
            id: row.id, title: row.row.title, color: row.row.color, status: row.row.group?.key, isDimmed: row.dimmed,
            isClosed: row.closed, hasParent: row.hasParent, spaceId: row.row.spaceId, isShared: row.row.isShared,
            readOnly: row.row.readOnly, takesNewParent: row.row.takesNewParent
        )
    }
}
