import Foundation
import MacKit

/// A tab that was closed, with the pane and the place it was in.
@MainActor
struct MacClosedTab {

    var tab: MacTab
    let index: Int
    let paneId: UUID
}

// MARK: - Reading
extension MacWindowModel {

    /// Where a tab is in `workspaces`.
    struct TabPlace {

        let workspace: Int
        let pane: Int
        let tab: Int
    }

    var workspaceIndex: Int { workspaces.firstIndex { $0.id == activeWorkspaceId } ?? 0 }
    var activeWorkspace: MacWorkspace { workspaces[workspaceIndex] }
    /// The panes of the workspace in front.
    var panes: [MacPane] { activeWorkspace.panes }
    var allPanes: [MacPane] { workspaces.flatMap(\.panes) }
    var allTabs: [MacTab] { allPanes.flatMap(\.tabs) }
    var focusedPane: MacPane { activeWorkspace.focusedPane }
    var focusedPaneId: UUID { activeWorkspace.focusedPaneId }
    /// The tabs of the pane the person works in, and the one of them in front.
    var tabs: [MacTab] { focusedPane.tabs }
    var activeTabId: UUID { focusedPane.activeTabId }

    func place(ofTab id: UUID) -> TabPlace? {
        for (workspace, space) in workspaces.enumerated() {
            for (pane, part) in space.panes.enumerated() {
                if let tab = part.tabs.firstIndex(where: { $0.id == id }) {
                    return TabPlace(workspace: workspace, pane: pane, tab: tab)
                }
            }
        }
        return nil
    }

    func tab(_ id: UUID) -> MacTab? {
        place(ofTab: id).map { workspaces[$0.workspace].panes[$0.pane].tabs[$0.tab] }
    }
}

// MARK: - Tabs
extension MacWindowModel {

    /// Opens a tab beside the active one, in front unless `isBehind`; a start page goes to the end of the strip. It
    /// joins the pane of the tab `source`, the focused one without it.
    public func newTab(_ destination: MacDestination = .start, isBehind: Bool = false, beside source: UUID? = nil) {
        var tab = MacTab(pages: MacPageStack(entry(destination, .tab)))
        let found = source.flatMap(place(ofTab:))
        arrange { workspaces, _, _ in
            let workspace = found?.workspace ?? workspaceIndex
            var pane = workspaces[workspace].panes[found?.pane ?? workspaces[workspace].focusedIndex]
            tab.opener = isBehind ? nil : pane.activeTabId
            let beside = max(pane.activeIndex + 1, pane.tabs.filter(\.isPinned).count)
            let index = destination == .start
                ? pane.tabs.count : min(beside + (isBehind ? openedBehind : 0), pane.tabs.count)
            pane.tabs.insert(tab, at: index)
            if !isBehind { pane.activeTabId = tab.id }
            workspaces[workspace].panes[found?.pane ?? workspaces[workspace].focusedIndex] = pane
        }
        if isBehind { openedBehind += 1 }
    }

    /// Brings the tab to the front, with its pane and workspace.
    public func select(_ id: UUID) {
        guard let place = place(ofTab: id) else { return }
        let space = workspaces[place.workspace]
        let pane = space.panes[place.pane]
        guard space.id != activeWorkspaceId || pane.id != space.focusedPaneId || pane.activeTabId != id else { return }
        arrange { workspaces, active, _ in
            if pane.activeTabId != id {
                for index in pane.tabs.indices {
                    workspaces[place.workspace].panes[place.pane].tabs[index].opener = nil
                }
            }
            workspaces[place.workspace].panes[place.pane].activeTabId = id
            workspaces[place.workspace].focusedPaneId = pane.id
            active = space.id
        }
    }

    /// The tab `steps` after the active one of the pane, before it for a negative number, going around at the ends.
    public func selectTab(steps: Int) {
        select(tabs[wrapped(focusedPane.activeIndex + steps, tabs.count)].id)
    }

    /// The tab `number` counted from 1; 9 is the last one, as in a browser.
    public func selectTab(number: Int) {
        let index = number == 9 ? tabs.count - 1 : number - 1
        if tabs.indices.contains(index) { select(tabs[index].id) }
    }

    public func closeActiveTab() { close(activeTabId) }

    /// What ⌘W closes: the search, the panel over the page, and the tab when there is neither.
    public func closeFront() {
        if isCovered || finding != nil { _ = escape() } else { closeActiveTab() }
    }

    /// Closes the tab. A pane without a tab goes with it, a workspace without a pane, and the window without a
    /// workspace.
    func close(_ id: UUID) {
        guard let place = place(ofTab: id) else { return }
        let pane = workspaces[place.workspace].panes[place.pane]
        remember(pane.tabs[place.tab], at: place.tab, in: pane.id)
        if pane.tabs.count == 1, workspaces.count == 1, workspaces[0].panes.count == 1 { return closeWindow() }
        arrange { workspaces, active, _ in
            var pane = pane
            if pane.tabs.count > 1 {
                if id == pane.activeTabId { pane.activeTabId = pane.successor(of: place.tab) }
                pane.tabs.remove(at: place.tab)
                workspaces[place.workspace].panes[place.pane] = pane
            } else {
                Self.remove(pane: place.pane, of: place.workspace, from: &workspaces, active: &active)
            }
        }
    }

    /// Closes the tabs of its pane that are not pinned but `id`.
    func closeOthers(_ id: UUID) {
        closeInPane(of: id) { _, tab in tab.id != id && !tab.isPinned }
        select(id)
    }

    func closeToTheRight(of id: UUID) {
        guard let place = place(ofTab: id) else { return }
        closeInPane(of: id) { index, tab in index > place.tab && !tab.isPinned }
    }

    /// Opens the tab closed last where it was, with its history.
    public func reopenTab() {
        guard let last = closed.last else { return }
        arrange { workspaces, active, closed in
            closed.removeLast()
            var found: (Int, Int)?
            for workspace in workspaces.indices {
                if let pane = workspaces[workspace].panes.firstIndex(where: { $0.id == last.paneId }) {
                    found = (workspace, pane)
                }
            }
            let workspace = found?.0 ?? workspaceIndex
            let pane = found?.1 ?? workspaces[workspace].focusedIndex
            var part = workspaces[workspace].panes[pane]
            part.tabs.insert(last.tab, at: min(last.index, part.tabs.count))
            part.activeTabId = last.tab.id
            part.orderPins()
            workspaces[workspace].panes[pane] = part
            workspaces[workspace].focusedPaneId = part.id
            active = workspaces[workspace].id
        }
    }

    /// Moves the tab to `index` of its pane's strip, within the pinned tabs or the others, whichever it is one of.
    func move(_ id: UUID, to index: Int) {
        changePane(of: id) { pane, old in
            let tab = pane.tabs.remove(at: old)
            pane.tabs.insert(tab, at: min(max(index, 0), pane.tabs.count))
            pane.orderPins()
        }
    }

    func duplicate(_ id: UUID) {
        guard let original = tab(id) else { return }
        let copy = MacTab(pages: MacPageStack(copy(of: original.pages.current)))
        changePane(of: id) { pane, index in
            pane.tabs.insert(copy, at: index + 1)
            pane.orderPins()
        }
        select(copy.id)
    }

    func togglePin(_ id: UUID) {
        changePane(of: id) { pane, index in
            pane.tabs[index].isPinned.toggle()
            pane.orderPins()
        }
    }

    public func togglePinOfActiveTab() { togglePin(activeTabId) }

    /// Whether the window holds another tab than `id`, so that the tab can leave it.
    var holdsSeveralTabs: Bool { allTabs.count > 1 }

    /// Moves the tab into a window of its own.
    func moveToNewWindow(_ id: UUID) {
        guard holdsSeveralTabs, let tab = take(id) else { return }
        openWindow(MacWindowModel(shell: shell, tab: tab))
    }

    /// Takes the tab out of its pane, which closes when it was its last one.
    func take(_ id: UUID) -> MacTab? {
        guard let place = place(ofTab: id) else { return nil }
        var pane = workspaces[place.workspace].panes[place.pane]
        let tab = pane.tabs[place.tab]
        arrange { workspaces, active, _ in
            if pane.tabs.count > 1 {
                if id == pane.activeTabId { pane.activeTabId = pane.successor(of: place.tab) }
                pane.tabs.remove(at: place.tab)
                workspaces[place.workspace].panes[place.pane] = pane
            } else {
                Self.remove(pane: place.pane, of: place.workspace, from: &workspaces, active: &active)
            }
        }
        return tab
    }

    /// Takes the pane out of its workspace, and the workspace when it was the only one in it.
    static func remove(pane: Int, of workspace: Int, from workspaces: inout [MacWorkspace], active: inout UUID) {
        if workspaces[workspace].panes.count > 1 {
            workspaces[workspace].removePane(at: pane)
        } else {
            let removed = workspaces.remove(at: workspace)
            if removed.id == active { active = workspaces[max(workspace - 1, 0)].id }
        }
    }

    func wrapped(_ index: Int, _ count: Int) -> Int { ((index % count) + count) % count }

    func remember(_ tab: MacTab, at index: Int, in paneId: UUID) {
        guard tab.pages.current.destination != .start || tab.pages.canGoBack else { return }
        arrangeClosed { $0 = Array(($0 + [MacClosedTab(tab: tab, index: index, paneId: paneId)]).suffix(20)) }
    }

    private func closeInPane(of id: UUID, where closes: (Int, MacTab) -> Bool) {
        guard let place = place(ofTab: id) else { return }
        let pane = workspaces[place.workspace].panes[place.pane]
        let gone = Set(pane.tabs.enumerated().filter { closes($0.offset, $0.element) }.map(\.element.id))
        for (index, tab) in pane.tabs.enumerated() where gone.contains(tab.id) { remember(tab, at: index, in: pane.id) }
        changePane(of: id) { pane, _ in
            if gone.contains(pane.activeTabId) { pane.activeTabId = id }
            pane.tabs.removeAll { gone.contains($0.id) }
        }
    }

    private func changePane(of id: UUID, _ change: (inout MacPane, Int) -> Void) {
        guard let place = place(ofTab: id) else { return }
        arrange { workspaces, _, _ in
            change(&workspaces[place.workspace].panes[place.pane], place.tab)
        }
    }

    private func copy(of entry: MacPageEntry) -> MacPageEntry {
        MacPageEntry(
            entry.destination, placement: .tab,
            hint: MacPageHint(title: entry.context.title, icon: entry.context.icon)
        )
    }
}
