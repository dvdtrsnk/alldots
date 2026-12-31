import AppKit
import MacKit

// MARK: - Workspaces
extension MacWindowModel {

    /// Opens a workspace with one tab on the start page, at the end of the upper row.
    public func newWorkspace() {
        let tab = MacTab(pages: MacPageStack(entry(.start, .tab)))
        arrange { workspaces, active, _ in
            let workspace = MacWorkspace(panes: [MacPane(tabs: [tab])])
            workspaces.append(workspace)
            active = workspace.id
        }
    }

    public func selectWorkspace(_ id: UUID) {
        guard id != activeWorkspaceId, workspaces.contains(where: { $0.id == id }) else { return }
        arrange { _, active, _ in active = id }
    }

    public func selectWorkspace(steps: Int) {
        selectWorkspace(workspaces[wrapped(workspaceIndex + steps, workspaces.count)].id)
    }

    /// The workspace `number` counted from 1; 9 is the last one.
    public func selectWorkspace(number: Int) {
        let index = number == 9 ? workspaces.count - 1 : number - 1
        if workspaces.indices.contains(index) { selectWorkspace(workspaces[index].id) }
    }

    public func closeActiveWorkspace() { closeWorkspace(activeWorkspaceId) }

    /// Closes every tab of the workspace; with the last workspace the window closes.
    func closeWorkspace(_ id: UUID) {
        guard let index = workspaces.firstIndex(where: { $0.id == id }) else { return }
        for pane in workspaces[index].panes {
            for (place, tab) in pane.tabs.enumerated() { remember(tab, at: place, in: pane.id) }
        }
        guard workspaces.count > 1 else { return closeWindow() }
        arrange { workspaces, active, _ in
            workspaces.remove(at: index)
            if active == id { active = workspaces[max(index - 1, 0)].id }
        }
    }

    func moveWorkspace(_ id: UUID, to index: Int) {
        guard let old = workspaces.firstIndex(where: { $0.id == id }) else { return }
        arrange { workspaces, _, _ in
            let workspace = workspaces.remove(at: old)
            workspaces.insert(workspace, at: min(max(index, 0), workspaces.count))
        }
    }

    /// Moves the workspace with all its panes into a window of its own.
    func moveWorkspaceToNewWindow(_ id: UUID) {
        guard workspaces.count > 1, let workspace = workspaces.first(where: { $0.id == id }) else { return }
        arrange { workspaces, active, _ in
            guard let index = workspaces.firstIndex(where: { $0.id == id }) else { return }
            workspaces.remove(at: index)
            if active == id { active = workspaces[max(index - 1, 0)].id }
        }
        openWindow(MacWindowModel(shell: shell, workspaces: [workspace], active: 0, panel: nil, isPanelOpen: false))
    }
}

// MARK: - Panes
extension MacWindowModel {

    public var canSplit: Bool { panes.count < MacWorkspace.paneLimit }
    public var isSplit: Bool { panes.count > 1 }

    /// Opens a pane with a tab on the start page to the right of the focused one.
    public func addSplit() {
        guard canSplit else { return }
        split(with: MacTab(pages: MacPageStack(entry(.start, .tab))), beside: focusedPaneId)
    }

    /// Moves the tab into a new pane to the right of its own.
    func moveToSplit(_ id: UUID) {
        guard let place = place(ofTab: id) else { return }
        let space = workspaces[place.workspace]
        let pane = space.panes[place.pane]
        guard space.panes.count < MacWorkspace.paneLimit, pane.tabs.count > 1, let tab = take(id) else { return }
        split(with: tab, beside: pane.id)
    }

    /// The new pane gets an even share of the width; the others shrink in their proportions.
    private func split(with tab: MacTab, beside paneId: UUID) {
        arrange { workspaces, active, _ in
            for workspace in workspaces.indices {
                guard let index = workspaces[workspace].panes.firstIndex(where: { $0.id == paneId }) else { continue }
                let panes = workspaces[workspace].panes
                let pane = MacPane(tabs: [tab], share: panes.reduce(0) { $0 + $1.share } / Double(panes.count))
                workspaces[workspace].panes.insert(pane, at: index + 1)
                workspaces[workspace].focusedPaneId = pane.id
                active = workspaces[workspace].id
                return
            }
        }
    }

    /// Closes the focused pane with its tabs; a workspace with one pane keeps it.
    public func closeSplit() { closeSplit(focusedPaneId) }

    func closeSplit(_ paneId: UUID) {
        guard let workspace = workspaces.firstIndex(where: { $0.panes.contains { $0.id == paneId } }),
              workspaces[workspace].panes.count > 1,
              let index = workspaces[workspace].panes.firstIndex(where: { $0.id == paneId })
        else { return }
        for (place, tab) in workspaces[workspace].panes[index].tabs.enumerated() {
            remember(tab, at: place, in: paneId)
        }
        arrange { workspaces, _, _ in workspaces[workspace].removePane(at: index) }
    }

    /// Takes the person to the pane, whose workspace comes to the front.
    public func focusPane(_ paneId: UUID) {
        guard let workspace = workspaces.first(where: { $0.panes.contains { $0.id == paneId } }),
              workspace.id != activeWorkspaceId || workspace.focusedPaneId != paneId
        else { return }
        arrange { workspaces, active, _ in
            guard let index = workspaces.firstIndex(where: { $0.id == workspace.id }) else { return }
            workspaces[index].focusedPaneId = paneId
            active = workspace.id
        }
    }

    public func focusPane(steps: Int) {
        focusPane(panes[wrapped(activeWorkspace.focusedIndex + steps, panes.count)].id)
    }

    /// The pane `number` counted from 1, from the left.
    public func focusPane(number: Int) {
        if panes.indices.contains(number - 1) { focusPane(panes[number - 1].id) }
    }

    /// Moves the tab into the pane `paneId` of its workspace, at its end and in front.
    func move(_ id: UUID, toPane paneId: UUID) {
        guard let place = place(ofTab: id), workspaces[place.workspace].panes[place.pane].id != paneId,
              workspaces[place.workspace].panes.contains(where: { $0.id == paneId }), let tab = take(id)
        else { return }
        arrange { workspaces, active, _ in
            for workspace in workspaces.indices {
                guard let index = workspaces[workspace].panes.firstIndex(where: { $0.id == paneId }) else { continue }
                var pane = workspaces[workspace].panes[index]
                pane.tabs.append(tab)
                pane.activeTabId = tab.id
                pane.orderPins()
                workspaces[workspace].panes[index] = pane
                workspaces[workspace].focusedPaneId = paneId
                active = workspaces[workspace].id
            }
        }
    }

    /// Moves the active tab to the pane beside; beyond the last one a new pane opens for it.
    public func moveActiveTab(panes steps: Int) {
        let index = activeWorkspace.focusedIndex + steps
        if panes.indices.contains(index) {
            move(activeTabId, toPane: panes[index].id)
        } else if steps > 0 {
            moveToSplit(activeTabId)
        }
    }

    /// Moves the edge after the pane at `index` by `delta` of the width of all panes; only the two panes at the edge
    /// change, and neither gets narrower than `minimum`.
    func resize(edgeAfter index: Int, by delta: Double, minimum: Double) {
        guard panes.indices.contains(index), panes.indices.contains(index + 1) else { return }
        let total = panes.reduce(0) { $0 + $1.share }
        let pair = panes[index].share + panes[index + 1].share
        let least = min(minimum * total, pair / 2)
        let leading = (panes[index].share + delta * total).clamped(to: least...(pair - least))
        arrange { workspaces, active, _ in
            guard let workspace = workspaces.firstIndex(where: { $0.id == active }) else { return }
            workspaces[workspace].panes[index].share = leading
            workspaces[workspace].panes[index + 1].share = pair - leading
        }
    }

    /// Widens the focused pane at the cost of the one beside it, or narrows it for a negative `step`.
    public func resizeFocusedPane(by step: Double) {
        guard isSplit else { return }
        let index = activeWorkspace.focusedIndex
        let minimum = paneAreaWidth > 0 ? MacWorkspace.paneMinimum / paneAreaWidth : 0
        // The last pane has its edge before it.
        if index == panes.count - 1 {
            resize(edgeAfter: index - 1, by: -step, minimum: minimum)
        } else {
            resize(edgeAfter: index, by: step, minimum: minimum)
        }
    }

    public func equalizeSplits() {
        arrange { workspaces, active, _ in
            guard let workspace = workspaces.firstIndex(where: { $0.id == active }) else { return }
            for index in workspaces[workspace].panes.indices { workspaces[workspace].panes[index].share = 1 }
        }
    }
}

// MARK: - Dragging
extension MacWindowModel {

    /// What happens to a dragged tab let go at `point` of the window: it joins the pane under it, or leaves into a
    /// window of its own when it was let go away from its strip.
    func drop(_ id: UUID, isOutside: Bool, at point: NSPoint) {
        let target = panes.first { pane in
            guard let view = paneViews[pane.id]?(), view.window != nil else { return false }
            let local = view.convert(point, from: nil)
            return local.x >= view.safeAreaInsets.left && view.bounds.contains(local)
        }
        if let target, !target.tabs.contains(where: { $0.id == id }) {
            move(id, toPane: target.id)
        } else if isOutside, target == nil {
            moveToNewWindow(id)
        }
    }
}
