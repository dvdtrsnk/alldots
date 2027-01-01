import Foundation
import MacKit

/// What a page asks of its window, see `MacPlaceNavigation`.
extension MacWindowModel {

    // MARK: - Place
    /// Where a page is.
    private enum Place {

        case tab(MacTab)
        /// In the peek of `host`, a page of the tab.
        case peek(MacTab, host: MacPageEntry)
        case panel
    }

    /// The place of `page`; nil once it is closed or was replaced in the history.
    private func place(of page: MacPageEntry) -> Place? {
        for tab in allTabs {
            if tab.pages.contains(page) { return .tab(tab) }
            if let host = tab.pages.entries.first(where: { $0.peek?.contains(page) == true }) {
                return .peek(tab, host: host)
            }
        }
        return panel?.contains(page) == true ? .panel : nil
    }

    /// The place of `page` while it is the page the place shows, also behind another tab.
    private func placeShowing(_ page: MacPageEntry) -> Place? {
        let place = place(of: page)
        let shown = switch place {
        case .tab(let tab): tab.pages.current
        case .peek(_, let host): host.peek?.current
        case .panel: panel?.current
        case nil: MacPageEntry?.none
        }
        return shown === page ? place : nil
    }

    /// A page of this window on `destination`.
    func entry(_ destination: MacDestination, _ placement: MacPagePlacement) -> MacPageEntry {
        MacPageEntry(destination, placement: placement, hint: shell?.hint(for: destination))
    }

    /// `showPage(_:)` asked by `page`.
    func showPage(_ destination: MacDestination, from page: MacPageEntry) {
        switch placeShowing(page) {
        case .tab(let tab), .peek(let tab, _):
            select(tab.id)
            showPage(destination)
        case .panel: showPage(destination)
        case nil: break
        }
    }

    /// The shell of `page` in this window; a page that came from another window gets one of its own here.
    func navigation(of page: MacPageEntry) -> MacPlaceNavigation {
        if let navigation = page.navigation, navigation.window === self { return navigation }
        let navigation = MacPlaceNavigation(window: self, page: page)
        page.navigation = navigation
        return navigation
    }

    // MARK: - Opening
    func open(_ destination: MacDestination, _ disposition: MacDisposition, from page: MacPageEntry) {
        guard let place = placeShowing(page) else { return }
        switch (place, disposition, destination) {
        // A link between Semp's own places stays in the panel.
        case (.panel, .current, .semp(let sempPlace)): showSemp(sempPlace)
        case (.panel, .current, _): open(destination, destination.naturalDisposition)
        case (.peek(let tab, let host), .current, _), (.peek(let tab, let host), .peek, _):
            openInPeek(destination, of: host, in: tab.id)
        case (.tab(let tab), _, _): open(destination, disposition, in: tab.id)
        case (.panel, .newTab, _), (.panel, .backgroundTab, _), (.panel, .peek, _), (.panel, .newWindow, _),
             (.peek, .newTab, _), (.peek, .backgroundTab, _), (.peek, .newWindow, _):
            open(destination, disposition)
        }
    }

    /// The page of a panel at the side in a tab: that of the peek in the tab under it, that of the Semp panel in a new
    /// one, and either where `disposition` says when it is given.
    func openAsPage(_ destination: MacDestination, _ disposition: MacDisposition?, from page: MacPageEntry) {
        guard let place = placeShowing(page) else { return }
        closePeek(of: page)
        switch place {
        case .tab(let tab), .peek(let tab, _): open(destination, disposition ?? .current, in: tab.id)
        case .panel: open(destination, disposition ?? .newTab)
        }
    }

    // MARK: - History
    func goBack(from page: MacPageEntry) {
        switch placeShowing(page) {
        case .tab(let tab): change(tab.id) { $0.pages.goBack() }
        case .peek(let tab, let host): change(tab.id) { _ in host.peek?.goBack() }
        case .panel: changePanel { $0?.goBack() }
        case nil: break
        }
    }

    func goForward(from page: MacPageEntry) {
        switch placeShowing(page) {
        case .tab(let tab): change(tab.id) { $0.pages.goForward() }
        case .peek(let tab, let host): change(tab.id) { _ in host.peek?.goForward() }
        case .panel: changePanel { $0?.goForward() }
        case nil: break
        }
    }

    /// What a swipe to the side over `page` does; nil when its place has no page there.
    func swipeAction(_ direction: MacSwipe.Direction, on page: MacPageEntry) -> (() -> Void)? {
        let stack = switch placeShowing(page) {
        case .tab(let tab): tab.pages
        case .peek(_, let host): host.peek
        case .panel: panel
        case nil: MacPageStack?.none
        }
        switch direction {
        case .back: return stack?.canGoBack == true ? { [weak self] in self?.goBack(from: page) } : nil
        case .forward: return stack?.canGoForward == true ? { [weak self] in self?.goForward(from: page) } : nil
        }
    }

    /// Shows in the peek of `page` the thing `steps` after its own in the list beside it, in the place of `page`.
    func step(_ steps: Int, from page: MacPageEntry) {
        guard case .peek(let tab, let host) = placeShowing(page),
              let next = neighbour(of: page, beside: host, steps: steps)
        else { return }
        let entry = entry(next, .peek)
        change(tab.id) { _ in host.peek?.replace(with: entry) }
    }

    /// The thing `steps` after that of `page`, which the peek of `host` shows, in the list of `host`.
    func neighbour(of page: MacPageEntry, beside host: MacPageEntry, steps: Int) -> MacDestination? {
        let order = host.context.order
        guard let index = order.firstIndex(of: page.destination), order.indices.contains(index + steps)
        else { return nil }
        return order[index + steps]
    }

    /// Takes `page`, which has nothing to show any more, out of its place. The place goes back when it showed it; the
    /// first page of a tab leaves the start page, that of the peek closes it and that of the Semp panel a new chat.
    func leave(_ page: MacPageEntry) {
        switch place(of: page) {
        case .tab(let tab):
            let start = entry(.start, .tab)
            change(tab.id) { if !$0.pages.remove(page) { $0.pages = MacPageStack(start) } }
        case .peek(let tab, let host):
            change(tab.id) { _ in if host.peek?.remove(page) == false { host.peek = nil } }
        case .panel:
            let chat = entry(.semp(.new), .panel)
            changePanel { if $0?.remove(page) == false { $0 = MacPageStack(chat) } }
        case nil: leaveClosed(page)
        }
    }

    // MARK: - Panels
    /// The page in the peek `page` opened or is in, in that of the tab in front for a page of the Semp panel.
    func peeked(beside page: MacPageEntry) -> MacDestination? {
        switch place(of: page) {
        case .tab: page.peek?.current.destination
        case .peek(_, let host): host.peek?.current.destination
        case .panel: activeTab.peek?.current.destination
        case nil: nil
        }
    }

    func closePeek(of page: MacPageEntry) {
        switch placeShowing(page) {
        case .tab(let tab): change(tab.id) { $0.peek = nil }
        case .peek(let tab, let host): change(tab.id) { _ in host.peek = nil }
        case .panel: closePanel()
        case nil: break
        }
    }
}

// MARK: - Peek
extension MacWindowModel {

    /// Opens `destination` from a page in the peek of `host`, a page of the tab `tabId`, over that page.
    private func openInPeek(_ destination: MacDestination, of host: MacPageEntry, in tabId: UUID) {
        if case .settings(let page) = destination { return openSettings(page) }
        dropPendingLink(in: tabId)
        let asked = host.peek?.current.id
        let push: @MainActor (MacDestination) -> Void = { [weak self, weak host] destination in
            guard let self, let host, let peek = host.peek, peek.current.id == asked,
                  peek.current.destination != destination else { return }
            let entry = entry(destination, .peek)
            change(tabId) { _ in host.peek?.push(entry) }
        }
        if !resolvesLink(destination, in: tabId, replaces: true, open: push) { push(destination) }
    }

    public func canStepPeek(_ steps: Int) -> Bool { shownPeek?.current.context.steps.contains(steps) == true }

    /// Goes to another thing of the list beside the peek.
    public func stepPeek(_ steps: Int) {
        if let peek = shownPeek?.current { step(steps, from: peek) }
    }

    public func closePeek() {
        guard activeTab.peek != nil else { return }
        change(activeTabId) { $0.peek = nil }
    }
}

// MARK: - What is on top
extension MacWindowModel {

    public func toggleSearch() {
        if isSearching { endSearch() } else { showSearch() }
    }

    func showSearch() { leaveCreate { [weak self] in self?.isSearching = true } }

    func endSearch() { isSearching = false }

    /// What Escape does when nothing on the page used it: it closes what is on top. False when nothing is.
    public func escape() -> Bool {
        if finding != nil { endFind(); return true }
        if sharing != nil { sharing = nil; return true }
        if isSearching { endSearch(); return true }
        if creating != nil { endCreate(); return true }
        if movingProjectId != nil { movingProjectId = nil; return true }
        if isPanelAlone { closePanel(); return true }
        if activeTab.peek != nil { closePeek(); return true }
        return false
    }
}
