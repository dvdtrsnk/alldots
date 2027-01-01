import Foundation

/// One of the parts a workspace is split into, side by side: its tabs and the one of them in front.
@MainActor
struct MacPane: Identifiable {

    // MARK: - Properties
    let id: UUID
    var tabs: [MacTab]
    var activeTabId: UUID
    /// How much of the width the pane takes, against the shares of the others.
    var share: Double

    var activeIndex: Int { tabs.firstIndex { $0.id == activeTabId } ?? 0 }
    var activeTab: MacTab { tabs[activeIndex] }

    // MARK: - Init
    init(id: UUID = UUID(), tabs: [MacTab], active: Int = 0, share: Double = 1) {
        self.id = id
        self.tabs = tabs
        activeTabId = tabs[tabs.indices.contains(active) ? active : 0].id
        self.share = share
    }

    // MARK: - Methods
    /// The tab that comes to the front when the one at `index` leaves: the one it was opened from, or a neighbour.
    func successor(of index: Int) -> UUID {
        if let opener = tabs[index].opener, tabs.contains(where: { $0.id == opener }) { return opener }
        return tabs[index + 1 < tabs.count ? index + 1 : index - 1].id
    }

    /// The pinned tabs come first; both groups keep their order.
    mutating func orderPins() { tabs = tabs.filter(\.isPinned) + tabs.filter { !$0.isPinned } }
}

/// What one tab of the upper row holds: its panes and the one the person works in. It always holds a pane, and a pane
/// always holds a tab.
@MainActor
struct MacWorkspace: Identifiable {

    static let paneLimit = 4
    /// The narrowest a drag or the keyboard makes a pane, in points.
    static let paneMinimum: CGFloat = 280

    // MARK: - Properties
    let id: UUID
    var panes: [MacPane]
    var focusedPaneId: UUID

    var focusedIndex: Int { panes.firstIndex { $0.id == focusedPaneId } ?? 0 }
    var focusedPane: MacPane { panes[focusedIndex] }

    // MARK: - Init
    init(id: UUID = UUID(), panes: [MacPane], focused: Int = 0) {
        self.id = id
        self.panes = panes
        focusedPaneId = panes[panes.indices.contains(focused) ? focused : 0].id
    }

    // MARK: - Methods
    /// The share of the width each pane gets, in their order, adding up to 1.
    var fractions: [Double] {
        let total = panes.reduce(0) { $0 + $1.share }
        return panes.map { $0.share / total }
    }

    /// Takes out the pane at `index`; its width goes to the one before it, the first one's to the next.
    mutating func removePane(at index: Int) {
        let removed = panes.remove(at: index)
        let heir = max(index - 1, 0)
        panes[heir].share += removed.share
        if focusedPaneId == removed.id { focusedPaneId = panes[heir].id }
    }
}
