import AppKit
import Combine
import CoreKit
import Foundation
import MacKit

/// What one window shows: its workspaces with their panes and tabs, the Semp panel and the panels that float over the
/// page. Every window has a model of its own; what the windows share is in `MacShellModel`.
@MainActor
public final class MacWindowModel: ObservableObject {

    // MARK: - Published Properties
    /// The tabs of the upper row, each with its panes and their tabs.
    @Published private(set) var workspaces: [MacWorkspace]
    @Published private(set) var activeWorkspaceId: UUID
    /// The search for text on the page in front, nil while it is closed.
    @Published var finding: MacFindModel?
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
    /// The projects the window showed that the person lost, until they read it. A relaunch does not bring it back.
    @Published var lostNotice: MacLostNotice?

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
    /// The window that shows this model; the app sets it.
    public var nativeWindow: @MainActor () -> NSWindow? = { nil }
    /// The tabs closed lately with the places they were in, the last one at the end.
    private(set) var closed: [MacClosedTab] = []
    /// How many tabs were opened behind the active one since it became active; the next one goes after them.
    var openedBehind = 0
    /// The pages shown lately, the last one at the end: they stay mounted, so that going back to one is instant and
    /// finds it as it was left.
    private var shownLately: [UUID] = []
    /// The page in front and its peek when the window last settled.
    private var lastVisited: [UUID] = []
    /// The pages the window held when it last settled, so that those it dropped are told that they left.
    private var held: [MacPageContext] = []
    /// The link of each tab that waits to learn whether it is a subpage; the tab's next one takes its place.
    var pendingLinks: [UUID: Task<Void, Never>] = [:]
    /// Follows the lists beside the peeks, for the steps each peek can take.
    private var orders: Set<AnyCancellable> = []
    /// The view of the pages of each pane, where a search on the page looks.
    var paneViews: [UUID: () -> NSView?] = [:]
    /// The view of the peek of each pane, searched instead of its page while the peek shows one.
    var peekViews: [UUID: () -> MacPagesView?] = [:]
    /// The width the panes of the workspace in front share, which the view tells.
    var paneAreaWidth: CGFloat = 0
    /// Takes the answer of the person to whether the draft may go.
    var answered: (Bool) -> Void = { _ in }
    /// The quick create panel that closed itself last; what it made may still be opened.
    var finished: MacCreateNavigation?
    let shell: MacShellModel?
    /// The pages of the app with what this window keeps for itself.
    private(set) lazy var pages = shell?.pages.forWindow()

    // MARK: - Constants
    private static let mountedLimit = 12

    // MARK: - Init
    /// A window with one tab on `destination`.
    public convenience init(shell: MacShellModel?, destination: MacDestination = .start) {
        self.init(shell: shell, tab: MacTab(pages: MacPageStack(MacPageEntry(
            destination, placement: .tab, hint: shell?.hint(for: destination)
        ))))
    }

    convenience init(shell: MacShellModel?, tab: MacTab) {
        let workspace = MacWorkspace(panes: [MacPane(tabs: [tab])])
        self.init(shell: shell, workspaces: [workspace], active: 0, panel: nil, isPanelOpen: false)
    }

    init(
        shell: MacShellModel?, workspaces: [MacWorkspace], active: Int, panel: MacPageStack?, isPanelOpen: Bool
    ) {
        self.shell = shell
        self.workspaces = workspaces
        self.panel = panel
        self.isPanelOpen = isPanelOpen && panel != nil
        activeWorkspaceId = workspaces[workspaces.indices.contains(active) ? active : 0].id
        settle()
        shell?.register(self)
    }

    func arrangeClosed(_ arrange: (inout [MacClosedTab]) -> Void) { arrange(&closed) }

    // MARK: - Reading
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
        if disposition == .current || disposition == .peek { dropPendingLink(in: tabId) }
        if resolvesSubpage(destination, disposition, in: tabId) { return }
        show(destination, disposition, in: tabId)
    }
    func show(_ destination: MacDestination, _ disposition: MacDisposition, in tabId: UUID) {
        let tab = tab(tabId)
        switch disposition {
        case .current:
            // A second click that arrives with the first opens the page once.
            guard tab?.pages.current.destination != destination else { return }
            let entry = entry(destination, .tab)
            change(tabId) { $0.pages.push(entry) }
        case .newTab: newTab(destination, beside: tabId)
        case .backgroundTab: newTab(destination, isBehind: true, beside: tabId)
        case .peek:
            if showsOnePanel, tabId == activeTabId, isPanelOpen { closePanel() }
            guard tab?.peek?.current.destination != destination else { return }
            let entry = entry(destination, .peek)
            change(tabId) { $0.peek = MacPageStack(entry) }
        case .newWindow: openWindow(MacWindowModel(shell: shell, destination: destination))
        }
    }

    public func showPage(_ destination: MacDestination) {
        dropPendingLink(in: activeTabId)
        closePeek()
        if showsOnePanel, isPanelOpen { closePanel() }
        // The same item's page stays, however it was opened.
        if let itemId = destination.itemId, activeTab.pages.current.destination.itemId == itemId { return }
        open(destination, .current)
    }

    public func goBack() { change(activeTabId) { $0.pages.goBack() } }

    public func goForward() { change(activeTabId) { $0.pages.goForward() } }

    /// Changes the tab `id`, if it is still there.
    func change(_ id: UUID, _ change: (inout MacTab) -> Void) {
        guard let place = place(ofTab: id) else { return }
        change(&workspaces[place.workspace].panes[place.pane].tabs[place.tab])
        settle()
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
}

// MARK: - Leaving
extension MacWindowModel {

    /// The window closed: none of its pages is on screen any more.
    public func retire() {
        endFind()
        for context in held { context.isActive = false }
        shell?.unregister(self)
    }

    /// Takes `page` out of the closed tab that holds it, so that reopening the tab does not bring back what is gone.
    func leaveClosed(_ page: MacPageEntry) {
        closed = closed.compactMap { last in
            var last = last
            guard last.tab.pages.contains(page) else { return last }
            return last.tab.pages.remove(page) ? last : nil
        }
    }
}

// MARK: - Settling
extension MacWindowModel {

    /// Puts the changed places in, for `change(_:)`.
    func replace(workspaces: [MacWorkspace], closed: [MacClosedTab], panel: MacPageStack?) {
        self.workspaces = workspaces
        self.closed = closed
        self.panel = panel
        settle()
    }

    /// Changes the workspaces and settles; the only way the tabs outside this file change them.
    func arrange(_ arrange: (inout [MacWorkspace], inout UUID, inout [MacClosedTab]) -> Void) {
        var workspaces = workspaces
        var active = activeWorkspaceId
        var closed = closed
        arrange(&workspaces, &active, &closed)
        self.closed = closed
        self.workspaces = workspaces
        activeWorkspaceId = active
        settle()
    }

    /// Tells every page whether it is in front, keeps the pages shown last mounted and remembers the visit.
    func settle() {
        let visible = Set(visibleContexts.map(ObjectIdentifier.init))
        let entries = allTabs.flatMap(\.entries) + (panel?.entries ?? [])
        for entry in entries {
            let isActive = visible.contains(ObjectIdentifier(entry.context))
            if entry.context.isActive != isActive { entry.context.isActive = isActive }
        }
        let kept = Set(entries.map { ObjectIdentifier($0.context) })
        for context in held where !kept.contains(ObjectIdentifier(context)) { context.isActive = false }
        held = entries.map(\.context)
        for stack in allTabs.flatMap(\.pages.entries).compactMap(\.peek) + [panel].compactMap({ $0 }) {
            let context = stack.current.context
            if context.canGoBack != stack.canGoBack { context.canGoBack = stack.canGoBack }
        }
        let known = Set(allTabs.flatMap(\.entries).map(\.id))
        let inFront = [current.id, activeTab.peek?.current.id].compactMap(\.self)
        // The focused pane's pages last, so that they stay mounted longest.
        let others = panes.filter { $0.id != focusedPaneId }.flatMap { pane in
            [pane.activeTab.pages.current.id, pane.activeTab.peek?.current.id].compactMap(\.self)
        }
        let shown = others + inFront
        if lastVisited != inFront {
            lastVisited = inFront
            // The search was of the page the person has left.
            if finding != nil { endFind() }
            visited()
        }
        let before = shownLately.filter { known.contains($0) && !shown.contains($0) }
        shownLately = (before + shown).suffix(Self.mountedLimit)
        sempObjects.follow((activeTab.peek?.current ?? current).context)
        followOrders()
        tellCovered()
    }

    /// A page in a pane the person does not work in takes no keys and has no commands, as one under a panel.
    func tellCovered() {
        let focused = Set(frontContexts.map(ObjectIdentifier.init))
        for context in visibleContexts {
            let covered = isCovered || !focused.contains(ObjectIdentifier(context))
            if context.isCovered != covered { context.isCovered = covered }
        }
    }
}

// MARK: - Private
private extension MacWindowModel {

    func followOrders() {
        orders = []
        for tab in panes.map(\.activeTab) {
            guard let peek = tab.peek?.current else { continue }
            let host = tab.pages.current
            host.context.$order.removeDuplicates().receive(on: DispatchQueue.main).sink { [weak self] _ in
                MainActor.assumeIsolated { self?.findSteps(peek, beside: host) }
            }
            .store(in: &orders)
            findSteps(peek, beside: host)
        }
    }

    func findSteps(_ peek: MacPageEntry, beside host: MacPageEntry) {
        let steps = Set([-1, 1].filter { neighbour(of: peek, beside: host, steps: $0) != nil })
        if peek.context.steps != steps { peek.context.steps = steps }
    }

    func visited() {
        openedBehind = 0
        shell?.recents.visit(current.context)
        if let peek = activeTab.peek?.current { shell?.recents.visit(peek.context) }
    }
}
