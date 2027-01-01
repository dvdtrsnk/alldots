import MacKit

// MARK: - Pages that moved or were lost
extension MacWindowModel {

    /// Every page the window holds: those of the tabs with their histories and peeks, of the tabs closed lately and of
    /// the Semp panel.
    var allEntries: [MacPageEntry] {
        (allTabs + closed.map(\.tab)).flatMap(\.entries) + (panel?.entries ?? [])
    }

    /// Whether `page` can be on screen or hold something that was typed: it is mounted, or in the Semp panel.
    func keeps(_ page: MacPageEntry) -> Bool {
        mounted.contains(page.id) || panel?.contains(page) == true
    }

    /// Asks `change` about every page and replaces or takes out what it says. A page that is replaced is a new one at
    /// the same place of its history; what it held on screen is made anew.
    func change(_ change: (MacPageEntry) -> MacPageChange) {
        var isChanged = false
        func asked(_ page: MacPageEntry) -> MacPageChange {
            let answer = change(page)
            if answer != .stays { isChanged = true }
            return answer
        }
        var workspaces = workspaces
        for workspace in workspaces.indices {
            for pane in workspaces[workspace].panes.indices {
                for index in workspaces[workspace].panes[pane].tabs.indices
                where !workspaces[workspace].panes[pane].tabs[index].pages.change(asked) {
                    workspaces[workspace].panes[pane].tabs[index].pages = MacPageStack(entry(.start, .tab))
                }
            }
        }
        let closed = closed.compactMap { last in
            var last = last
            return last.tab.pages.change(asked) ? last : nil
        }
        var panel = panel
        if panel?.change(asked) == false { panel = MacPageStack(entry(.semp(.new), .panel)) }
        guard isChanged else { return }
        replace(workspaces: workspaces, closed: closed, panel: panel)
    }
}
