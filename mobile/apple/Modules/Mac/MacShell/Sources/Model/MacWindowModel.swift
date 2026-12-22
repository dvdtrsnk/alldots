import Combine
import CoreKit
import Foundation
import MacKit

/// What one window shows: its tabs with their histories, the Semp panel and the panels that float over the page. Every
/// window has a model of its own; what the windows share is in `MacShellModel`.
@MainActor
public final class MacWindowModel: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var tabs: [MacTab]
    @Published private(set) var activeTabId: UUID
    @Published private(set) var panel: MacPageStack?
    @Published private(set) var isPanelOpen = false
    @Published private(set) var creating: MacQuickCreate?
    @Published private(set) var isSearching = false
    /// Whether the choice of the project another one goes under is open.
    @Published var isMovingProject = false

    // MARK: - Properties
    let sempObjects = MacSempObjects()
    /// Whether the window is too narrow for the Semp panel beside the page: the peek and the panel then float over the
    /// page, and the one opened last is there alone.
    var showsOnePanel = false
    /// Opens the Settings window, which belongs to the app.
    public var openSettings: @MainActor (MacSettingsPage) -> Void = { _ in }
    /// Opens another window of the app with a tab of its own.
    public var openWindow: @MainActor (MacWindowModel) -> Void = { _ in }
    /// Closes the window, after its last tab was closed.
    public var closeWindow: @MainActor () -> Void = {}
    /// The tabs closed lately with the places they were in, the last one at the end.
    private var closed: [(tab: MacTab, index: Int)] = []
    /// How many tabs were opened behind the active one since it became active; the next one goes after them.
    private var openedBehind = 0
    /// The pages shown lately, the last one at the end: they stay mounted, so that going back to one is instant and
    /// finds it as it was left.
    private var shownLately: [UUID] = []
    private(set) lazy var tabNavigation = MacPlaceNavigation(window: self, place: .tab)
    private(set) lazy var peekNavigation = MacPlaceNavigation(window: self, place: .peek)
    private(set) lazy var panelNavigation = MacPlaceNavigation(window: self, place: .panel)
    private let shell: MacShellModel?

    // MARK: - Constants
    private static let mountedLimit = 12
    private static let closedLimit = 20

    // MARK: - Init
    /// A window with one tab on `destination`.
    public convenience init(shell: MacShellModel?, destination: MacDestination = .start) {
        self.init(shell: shell, tab: MacTab(pages: MacPageStack(MacPageEntry(
            destination, placement: .tab, hint: shell?.hint(for: destination)
        ))))
    }

    init(shell: MacShellModel?, tab: MacTab) {
        self.shell = shell
        tabs = [tab]
        activeTabId = tab.id
        settle()
    }

    init(shell: MacShellModel?, tabs: [MacTab], active: Int, panel: MacPageStack?, isPanelOpen: Bool) {
        self.shell = shell
        self.tabs = tabs
        self.panel = panel
        self.isPanelOpen = isPanelOpen && panel != nil
        activeTabId = tabs[tabs.indices.contains(active) ? active : 0].id
        settle()
    }

    // MARK: - Reading
    var activeIndex: Int { tabs.firstIndex { $0.id == activeTabId } ?? 0 }
    var activeTab: MacTab { tabs[activeIndex] }
    var current: MacPageEntry { activeTab.pages.current }
    public var canGoBack: Bool { activeTab.pages.canGoBack }
    public var canGoForward: Bool { activeTab.pages.canGoForward }
    public var canReopen: Bool { !closed.isEmpty }
    public var isSempOpen: Bool { isPanelOpen }
    public var tabCount: Int { tabs.count }
    /// Whether something floats over the page: the search or the quick create panel.
    public var isCovered: Bool { isSearching || creating != nil || isMovingProject }
    /// The page of the active tab.
    public var pageContext: MacPageContext { current.context }
    /// The pages in front, the one whose commands count first at the start.
    public var frontContexts: [MacPageContext] {
        [activeTab.peek?.current, current, isPanelOpen ? panel?.current : nil].compactMap { $0?.context }
    }
    /// The pages of the tabs that stay mounted.
    var mounted: Set<UUID> { Set(shownLately) }
}

// MARK: - Opening
extension MacWindowModel {

    /// Opens `destination` as a link in the active tab does.
    public func open(_ destination: MacDestination, _ disposition: MacDisposition = .current) {
        if case .settings(let page) = destination { return openSettings(page) }
        switch disposition {
        case .current:
            // A second click that arrives with the first opens the page once.
            guard current.destination != destination else { return }
            let entry = entry(destination, .tab)
            update { $0.pages.push(entry) }
        case .newTab: newTab(destination)
        case .backgroundTab: newTab(destination, isBehind: true)
        case .peek:
            if showsOnePanel { isPanelOpen = false }
            guard activeTab.peek?.current.destination != destination else { return }
            let entry = entry(destination, .peek)
            update { $0.peek = MacPageStack(entry) }
        case .newWindow: openWindow(MacWindowModel(shell: shell, destination: destination))
        }
    }

    public func goBack() { update { $0.pages.goBack() } }

    public func goForward() { update { $0.pages.goForward() } }

    func leave() {
        if canGoBack { return update { $0.pages.leave() } }
        // The first page of a tab has nothing before it.
        let start = entry(.start, .tab)
        update { $0.pages = MacPageStack(start) }
    }

    /// Takes `page` away wherever it is: in front, behind another page or in a tab behind.
    func leave(_ page: MacPageContext) {
        for index in tabs.indices {
            if !tabs[index].pages.leave(page) { tabs[index].pages = MacPageStack(entry(.start, .tab)) }
            if tabs[index].peek?.leave(page) == false { tabs[index].peek = nil }
        }
        if panel?.leave(page) == false { panel = MacPageStack(entry(.semp(.new), .panel)) }
        settle()
    }

    /// Changes the active tab.
    private func update(_ change: (inout MacTab) -> Void) {
        change(&tabs[activeIndex])
        settle()
    }

    private func entry(_ destination: MacDestination, _ placement: MacPagePlacement) -> MacPageEntry {
        MacPageEntry(destination, placement: placement, hint: shell?.hint(for: destination))
    }
}

// MARK: - Peek
extension MacWindowModel {

    /// The page in the peek of the tab in front.
    var peeked: MacDestination? { activeTab.peek?.current.destination }

    /// Opens `destination` from a page in the peek, over the page before it.
    func openInPeek(_ destination: MacDestination) {
        guard activeTab.peek?.current.destination != destination else { return }
        let entry = entry(destination, .peek)
        update { tab in
            if tab.peek == nil { tab.peek = MacPageStack(entry) } else { tab.peek?.push(entry) }
        }
    }

    func goBackInPeek() { update { $0.peek?.goBack() } }

    func leavePeekPage() {
        guard activeTab.peek?.canGoBack == true else { return closePeek() }
        update { $0.peek?.leave() }
    }

    public func closePeek() {
        guard activeTab.peek != nil else { return }
        update { $0.peek = nil }
    }
}

// MARK: - Tabs
extension MacWindowModel {

    /// Opens a tab beside the active one, in front unless `isBehind`; a start page goes to the end of the strip.
    public func newTab(_ destination: MacDestination = .start, isBehind: Bool = false) {
        var tab = MacTab(pages: MacPageStack(entry(destination, .tab)))
        tab.opener = isBehind ? nil : activeTabId
        let beside = max(activeIndex + 1, tabs.filter(\.isPinned).count)
        let index = destination == .start ? tabs.count : min(beside + (isBehind ? openedBehind : 0), tabs.count)
        tabs.insert(tab, at: index)
        if isBehind { openedBehind += 1 } else { activeTabId = tab.id }
        settle()
    }

    public func select(_ id: UUID) {
        guard id != activeTabId, tabs.contains(where: { $0.id == id }) else { return }
        for index in tabs.indices { tabs[index].opener = nil }
        activeTabId = id
        settle()
    }

    /// The tab `steps` after the active one, before it for a negative number, going around at the ends.
    public func selectTab(steps: Int) {
        let index = (activeIndex + steps) % tabs.count
        select(tabs[index < 0 ? index + tabs.count : index].id)
    }

    /// The tab `number` counted from 1; 9 is the last one, as in a browser.
    public func selectTab(number: Int) {
        let index = number == 9 ? tabs.count - 1 : number - 1
        if tabs.indices.contains(index) { select(tabs[index].id) }
    }

    public func closeActiveTab() { close(activeTabId) }

    func close(_ id: UUID) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        remember(tabs[index], at: index)
        guard tabs.count > 1 else { return closeWindow() }
        if id == activeTabId { activeTabId = successor(of: index) }
        tabs.remove(at: index)
        settle()
    }

    /// The tab that comes to the front when the one at `index` closes: the one it was opened from, or a neighbour.
    private func successor(of index: Int) -> UUID {
        if let opener = tabs[index].opener, tabs.contains(where: { $0.id == opener }) { return opener }
        return tabs[index + 1 < tabs.count ? index + 1 : index - 1].id
    }

    /// Closes the tabs that are not pinned but `id`.
    func closeOthers(_ id: UUID) {
        closeAll { $0.id != id && !$0.isPinned }
        activeTabId = id
        settle()
    }

    func closeToTheRight(of id: UUID) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        let right = Set(tabs[(index + 1)...].filter { !$0.isPinned }.map(\.id))
        if right.contains(activeTabId) { activeTabId = id }
        closeAll { right.contains($0.id) }
        settle()
    }

    /// Opens the tab closed last where it was, with its history.
    public func reopenTab() {
        guard let last = closed.popLast() else { return }
        tabs.insert(last.tab, at: min(last.index, tabs.count))
        activeTabId = last.tab.id
        orderPins()
        settle()
    }

    /// Moves the tab to `index` of the strip, within the pinned tabs or the others, whichever it is one of.
    func move(_ id: UUID, to index: Int) {
        guard let old = tabs.firstIndex(where: { $0.id == id }) else { return }
        let tab = tabs.remove(at: old)
        tabs.insert(tab, at: min(max(index, 0), tabs.count))
        orderPins()
    }

    func duplicate(_ id: UUID) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        let copy = MacTab(pages: MacPageStack(copy(of: tabs[index].pages.current)))
        tabs.insert(copy, at: index + 1)
        activeTabId = copy.id
        orderPins()
        settle()
    }

    func togglePin(_ id: UUID) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        tabs[index].isPinned.toggle()
        orderPins()
    }

    /// Moves the tab into a window of its own.
    func moveToNewWindow(_ id: UUID) {
        guard tabs.count > 1, let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        if id == activeTabId { activeTabId = successor(of: index) }
        let tab = tabs.remove(at: index)
        settle()
        openWindow(MacWindowModel(shell: shell, tab: tab))
    }

    private func closeAll(where closes: (MacTab) -> Bool) {
        for (index, tab) in tabs.enumerated() where closes(tab) { remember(tab, at: index) }
        tabs.removeAll(where: closes)
    }

    private func remember(_ tab: MacTab, at index: Int) {
        guard tab.pages.current.destination != .start || tab.pages.canGoBack else { return }
        closed = Array((closed + [(tab, index)]).suffix(Self.closedLimit))
    }

    private func copy(of entry: MacPageEntry) -> MacPageEntry {
        MacPageEntry(
            entry.destination, placement: .tab,
            hint: MacPageHint(title: entry.context.title, icon: entry.context.icon)
        )
    }

    /// The pinned tabs come first; both groups keep their order.
    private func orderPins() {
        let ordered = tabs.filter(\.isPinned) + tabs.filter { !$0.isPinned }
        if ordered.map(\.id) != tabs.map(\.id) { tabs = ordered }
    }
}

// MARK: - Panels
extension MacWindowModel {

    /// Opens the Semp panel on `place`; nil keeps what it showed last. `objects` go into the next message.
    public func showSemp(_ place: MacSempPlace? = nil, about objects: [SempTarget] = []) {
        sempObjects.add(objects)
        if panel == nil {
            panel = MacPageStack(entry(.semp(place ?? .latest), .panel))
        } else if let place, panel?.current.destination != .semp(place) {
            panel?.push(entry(.semp(place), .panel))
        }
        isPanelOpen = true
        settle()
    }

    /// Shows the Semp panel, or closes it when it is open.
    public func toggleSemp() {
        if isPanelOpen { closePanel() } else { showSemp() }
    }

    func closePanel() {
        isPanelOpen = false
        settle()
    }

    func goBackInPanel() {
        panel?.goBack()
        settle()
    }

    func leavePanelPage() {
        if panel?.canGoBack == true { panel?.leave() } else { panel = MacPageStack(entry(.semp(.new), .panel)) }
        settle()
    }

    public func create(_ what: MacQuickCreate) {
        isSearching = false
        creating = what
    }

    public func endCreate() { creating = nil }

    public func toggleSearch() {
        if isSearching { endSearch() } else { showSearch() }
    }

    func showSearch() {
        creating = nil
        isSearching = true
    }

    func endSearch() { isSearching = false }

    /// What Escape does when nothing on the page used it: it closes what is on top. False when nothing is.
    public func escape() -> Bool {
        if isSearching { endSearch(); return true }
        if creating != nil { endCreate(); return true }
        if activeTab.peek != nil { closePeek(); return true }
        return false
    }
}

// MARK: - Private
private extension MacWindowModel {

    /// Tells every page whether it is in front, keeps the pages shown last mounted and remembers the visit.
    func settle() {
        let peek = activeTab.peek?.current
        let front = Set([current, peek, isPanelOpen ? panel?.current : nil].compactMap { $0?.id })
        for entry in tabs.flatMap(\.entries) + (panel?.entries ?? []) {
            let isActive = front.contains(entry.id)
            if entry.context.isActive != isActive { entry.context.isActive = isActive }
        }
        for stack in tabs.compactMap(\.peek) + [panel].compactMap({ $0 }) {
            let context = stack.current.context
            if context.canGoBack != stack.canGoBack { context.canGoBack = stack.canGoBack }
        }
        let known = Set(tabs.flatMap(\.entries).map(\.id))
        let shown = [current.id, peek?.id].compactMap { $0 }
        if shownLately.last != shown.last || !shownLately.contains(current.id) { visited() }
        let before = shownLately.filter { known.contains($0) && !shown.contains($0) }
        shownLately = (before + shown).suffix(Self.mountedLimit)
        sempObjects.follow(current.context)
    }

    func visited() {
        openedBehind = 0
        shell?.recents.visit(current.context)
        if let peek = activeTab.peek?.current { shell?.recents.visit(peek.context) }
    }
}
