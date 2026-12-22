import Foundation
import MacKit

/// What a page asks of its window, see `MacPlaceNavigation`.
extension MacWindowModel {

    // MARK: - Place
    /// Where a page is.
    private enum Place {

        case tab(MacTab)
        case peek(MacTab)
        case panel
    }

    /// The place of `page`; nil once it is closed or was replaced in the history.
    private func place(of page: MacPageEntry) -> Place? {
        for tab in tabs {
            if tab.pages.contains(page) { return .tab(tab) }
            if tab.peek?.contains(page) == true { return .peek(tab) }
        }
        return panel?.contains(page) == true ? .panel : nil
    }

    /// The place of `page` while it is the page the place shows, also behind another tab.
    private func placeShowing(_ page: MacPageEntry) -> Place? {
        let place = place(of: page)
        let shown = switch place {
        case .tab(let tab): tab.pages.current
        case .peek(let tab): tab.peek?.current
        case .panel: panel?.current
        case nil: MacPageEntry?.none
        }
        return shown === page ? place : nil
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
        case (.peek(let tab), .current, _), (.peek(let tab), .peek, _): openInPeek(destination, of: tab.id)
        case (.tab(let tab), _, _): open(destination, disposition, in: tab.id)
        default: open(destination, disposition)
        }
    }

    /// The page of a panel at the side in a tab: that of the peek in the tab under it, that of the Semp panel in a new
    /// one, and either where `disposition` says when it is given.
    func openAsPage(_ destination: MacDestination, _ disposition: MacDisposition?, from page: MacPageEntry) {
        guard let place = placeShowing(page) else { return }
        closePeek(of: page)
        switch place {
        case .tab(let tab), .peek(let tab): open(destination, disposition ?? .current, in: tab.id)
        case .panel: open(destination, disposition ?? .newTab)
        }
    }

    // MARK: - History
    func goBack(from page: MacPageEntry) {
        switch placeShowing(page) {
        case .tab(let tab): change(tab.id) { $0.pages.goBack() }
        case .peek(let tab): change(tab.id) { $0.peek?.goBack() }
        case .panel: changePanel { $0?.goBack() }
        case nil: break
        }
    }

    func goForward(from page: MacPageEntry) {
        switch placeShowing(page) {
        case .tab(let tab): change(tab.id) { $0.pages.goForward() }
        case .peek(let tab): change(tab.id) { $0.peek?.goForward() }
        case .panel: changePanel { $0?.goForward() }
        case nil: break
        }
    }

    /// What a swipe to the side over `page` does; nil when its place has no page there.
    func swipeAction(_ direction: MacSwipe.Direction, on page: MacPageEntry) -> (() -> Void)? {
        let stack = switch placeShowing(page) {
        case .tab(let tab): tab.pages
        case .peek(let tab): tab.peek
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
        guard case .peek(let tab) = placeShowing(page), let next = neighbour(of: page, in: tab, steps: steps)
        else { return }
        let entry = entry(next, .peek)
        change(tab.id) { $0.peek?.replace(with: entry) }
    }

    /// The thing `steps` after that of `page`, which the peek of `tab` shows, in the list of the page beside it.
    func neighbour(of page: MacPageEntry, in tab: MacTab, steps: Int) -> MacDestination? {
        let order = tab.pages.current.context.order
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
        case .peek(let tab): change(tab.id) { if $0.peek?.remove(page) == false { $0.peek = nil } }
        case .panel:
            let chat = entry(.semp(.new), .panel)
            changePanel { if $0?.remove(page) == false { $0 = MacPageStack(chat) } }
        case nil: break
        }
    }

    // MARK: - Panels
    /// The page in the peek of the tab `page` is in, of the one in front for a page of the Semp panel.
    func peeked(beside page: MacPageEntry) -> MacDestination? {
        switch place(of: page) {
        case .tab(let tab), .peek(let tab): tab.peek?.current.destination
        case .panel: activeTab.peek?.current.destination
        case nil: nil
        }
    }

    func closePeek(of page: MacPageEntry) {
        switch placeShowing(page) {
        case .tab(let tab), .peek(let tab): change(tab.id) { $0.peek = nil }
        case .panel: closePanel()
        case nil: break
        }
    }
}

// MARK: - Peek
extension MacWindowModel {

    /// Opens `destination` from a page in the peek of the tab `tabId`, over that page.
    func openInPeek(_ destination: MacDestination, of tabId: UUID) {
        if case .settings(let page) = destination { return openSettings(page) }
        guard let peek = tabs.first(where: { $0.id == tabId })?.peek, peek.current.destination != destination
        else { return }
        let entry = entry(destination, .peek)
        change(tabId) { $0.peek?.push(entry) }
    }

    public func canStepPeek(_ steps: Int) -> Bool { activeTab.peek?.current.context.steps.contains(steps) == true }

    /// Goes to another thing of the list beside the peek.
    public func stepPeek(_ steps: Int) {
        if let peek = activeTab.peek?.current { step(steps, from: peek) }
    }

    public func closePeek() {
        guard activeTab.peek != nil else { return }
        change(activeTabId) { $0.peek = nil }
    }
}
