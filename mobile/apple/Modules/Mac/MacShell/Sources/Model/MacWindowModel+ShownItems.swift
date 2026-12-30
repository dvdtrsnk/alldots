import MacKit

// MARK: - Shown items
extension MacWindowModel {

    /// The items whose pages the window shows: the page of the tab in front and the peek over it.
    var shownItems: Set<String> {
        Set([current, activeTab.peek?.current].compactMap { $0?.destination.itemId })
    }
}
