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
    @Published var creating: MacCreateNavigation? { didSet { tellCovered() } }
    @Published var isSearching = false { didSet { tellCovered() } }
    /// The project this window chooses a parent for. The choice itself is in the projects all windows share.
    @Published var movingProjectId: String? { didSet { tellCovered() } }
    /// The sharing sheet over the window. A relaunch does not bring it back.
    @Published var sharing: MacShownSharing? { didSet { tellCovered() } }
    /// The question to the person if what they typed into the quick create panel may go.
    @Published var discardQuestion: UUID?

    // MARK: - Properties
    let sempObjects = MacSempObjects()
    /// Whether the window is too narrow for the Semp panel beside the page: the peek and the panel then float over the
    /// page, and the one opened last is there alone.
    @Published var showsOnePanel = false { didSet { if showsOnePanel != oldValue { settle() } } }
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
    /// Follows the list beside the peek, for the steps the peek can take.
    private var order: AnyCancellable?
    /// Takes the answer of the person to whether the draft may go.
    var answered: (Bool) -> Void = { _ in }
    /// The quick create panel that closed itself last; what it made may still be opened.
    var finished: MacCreateNavigation?
    private let shell: MacShellModel?
    /// The pages of the app with what this window keeps for itself.
    private(set) lazy var pages = shell?.pages.forWindow()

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
    /// Whether something floats over the page: the search, the quick create panel, the choice of a parent or the
    /// sharing sheet.
    public var isCovered: Bool { isSearching || creating != nil || movingProjectId != nil || sharing != nil }
    /// The peek of the active tab, unless the Semp panel stands in its place.
    var shownPeek: MacPageStack? { isPanelAlone ? nil : activeTab.peek }
    /// Whether the Semp panel floats over the page and the peek.
    private var isPanelAlone: Bool { showsOnePanel && isPanelOpen }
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

    /// The pages of the tabs that stay mounted.
    var mounted: Set<UUID> { Set(shownLately) }
}

// MARK: - Opening
extension MacWindowModel {

    /// Opens `destination` as a link in the active tab does.
    public func open(_ destination: MacDestination, _ disposition: MacDisposition = .current) {
        open(destination, disposition, in: activeTabId)
    }

    /// Opens `destination` as a link in the tab `tabId` does.
    func open(_ destination: MacDestination, _ disposition: MacDisposition, in tabId: UUID) {
        if case .settings(let page) = destination { return openSettings(page) }
        let tab = tabs.first { $0.id == tabId }
        switch disposition {
        case .current:
            // A second click that arrives with the first opens the page once.
            guard tab?.pages.current.destination != destination else { return }
            let entry = entry(destination, .tab)
            change(tabId) { $0.pages.push(entry) }
        case .newTab: newTab(destination)
        case .backgroundTab: newTab(destination, isBehind: true)
        case .peek:
            if showsOnePanel, tabId == activeTabId, isPanelOpen { closePanel() }
            guard tab?.peek?.current.destination != destination else { return }
            let entry = entry(destination, .peek)
            change(tabId) { $0.peek = MacPageStack(entry) }
        case .newWindow: openWindow(MacWindowModel(shell: shell, destination: destination))
        }
    }

    public func goBack() { change(activeTabId) { $0.pages.goBack() } }

    public func goForward() { change(activeTabId) { $0.pages.goForward() } }

    /// Changes the tab `id`, if it is still there.
    func change(_ id: UUID, _ change: (inout MacTab) -> Void) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        change(&tabs[index])
        settle()
    }

    func entry(_ destination: MacDestination, _ placement: MacPagePlacement) -> MacPageEntry {
        MacPageEntry(destination, placement: placement, hint: shell?.hint(for: destination))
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

    /// What ⌘W closes: the panel over the page, and the tab when there is none.
    public func closeFront() {
        if isCovered { _ = escape() } else { closeActiveTab() }
    }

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

    func changePanel(_ change: (inout MacPageStack?) -> Void) {
        change(&panel)
        settle()
    }

    public func toggleSearch() {
        if isSearching { endSearch() } else { showSearch() }
    }

    func showSearch() { leaveCreate { [weak self] in self?.isSearching = true } }

    func endSearch() { isSearching = false }

    /// What Escape does when nothing on the page used it: it closes what is on top. False when nothing is.
    public func escape() -> Bool {
        if sharing != nil { sharing = nil; return true }
        if isSearching { endSearch(); return true }
        if creating != nil { endCreate(); return true }
        if movingProjectId != nil { movingProjectId = nil; return true }
        if isPanelAlone { closePanel(); return true }
        if activeTab.peek != nil { closePeek(); return true }
        return false
    }
}

// MARK: - Private
private extension MacWindowModel {

    /// Tells every page whether it is in front, keeps the pages shown last mounted and remembers the visit.
    func settle() {
        let peek = activeTab.peek?.current
        let front = Set([current, shownPeek?.current, isPanelOpen ? panel?.current : nil].compactMap { $0?.id })
        for entry in tabs.flatMap(\.entries) + (panel?.entries ?? []) {
            let isActive = front.contains(entry.id)
            if entry.context.isActive != isActive { entry.context.isActive = isActive }
        }
        for stack in tabs.flatMap(\.pages.entries).compactMap(\.peek) + [panel].compactMap({ $0 }) {
            let context = stack.current.context
            if context.canGoBack != stack.canGoBack { context.canGoBack = stack.canGoBack }
        }
        let known = Set(tabs.flatMap(\.entries).map(\.id))
        let shown = [current.id, peek?.id].compactMap { $0 }
        if shownLately.last != shown.last || !shownLately.contains(current.id) { visited() }
        let before = shownLately.filter { known.contains($0) && !shown.contains($0) }
        shownLately = (before + shown).suffix(Self.mountedLimit)
        sempObjects.follow((peek ?? current).context)
        followOrder(peek)
        tellCovered()
    }

    func tellCovered() {
        for context in frontContexts where context.isCovered != isCovered { context.isCovered = isCovered }
    }

    func followOrder(_ peek: MacPageEntry?) {
        order = peek.map { peek in
            current.context.$order.removeDuplicates().receive(on: DispatchQueue.main).sink { [weak self] _ in
                MainActor.assumeIsolated { self?.findSteps(peek) }
            }
        }
        peek.map(findSteps)
    }

    func findSteps(_ peek: MacPageEntry) {
        let steps = Set([-1, 1].filter { neighbour(of: peek, beside: current, steps: $0) != nil })
        if peek.context.steps != steps { peek.context.steps = steps }
    }

    func visited() {
        openedBehind = 0
        shell?.recents.visit(current.context)
        if let peek = activeTab.peek?.current { shell?.recents.visit(peek.context) }
    }
}
