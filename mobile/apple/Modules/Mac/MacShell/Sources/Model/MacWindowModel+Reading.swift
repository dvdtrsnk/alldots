import MacKit

// MARK: - Reading
extension MacWindowModel {

    var activeIndex: Int { tabs.firstIndex { $0.id == activeTabId } ?? 0 }
    var activeTab: MacTab { tabs[activeIndex] }
    var current: MacPageEntry { activeTab.pages.current }
    public var canGoBack: Bool { activeTab.pages.canGoBack }
    public var canGoForward: Bool { activeTab.pages.canGoForward }
    public var canReopen: Bool { !closed.isEmpty }
    public var isSempOpen: Bool { isPanelOpen }
    public var tabCount: Int { tabs.count }
    /// Whether something floats over the page: the search, the quick create panel, the choice of a parent or the
    /// sharing sheet.
    public var isCovered: Bool { isSearching || creating != nil || movingProjectId != nil || sharing != nil }
    /// The peek of the active tab, unless the Semp panel stands in its place.
    var shownPeek: MacPageStack? { isPanelAlone ? nil : activeTab.peek }
    /// Whether the Semp panel floats over the page and the peek.
    var isPanelAlone: Bool { showsOnePanel && isPanelOpen }
    /// The page of the active tab.
    public var pageContext: MacPageContext { current.context }
    /// The pages in front, the one whose commands count first at the start.
    public var frontContexts: [MacPageContext] {
        [shownPeek?.current, current, isPanelOpen ? panel?.current : nil].compactMap { $0?.context }
    }
    /// The command `id` as `page` offers it now; nil when the page is not in front or a panel floats over it. Two pages
    /// of one kind in front have commands of the same ids.
    public func command(_ id: String, of page: MacPageContext) -> MacCommand? {
        guard !isCovered, frontContexts.contains(where: { $0 === page }) else { return nil }
        return page.commands.first { $0.id == id }
    }
}
