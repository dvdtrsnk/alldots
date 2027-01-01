import Foundation
import MacKit

/// The windows kept in the defaults for the next opening of the app, the one in front first.
@MainActor
public struct MacStoredWindows {

    // MARK: - Properties
    private static let key = "macWindows"
    private let defaults: UserDefaults

    // MARK: - Init
    public init(defaults: UserDefaults) {
        self.defaults = defaults
    }

    // MARK: - Methods
    /// The stored windows. Names of the pages above a shared note, which an earlier build stored, are taken out of
    /// them, here and in the defaults.
    public func read() -> [MacWindowSnapshot] {
        change { tab in tab.pages.change { $0.destination.changeWithoutSharedTrail } }
    }

    public func store(_ windows: [MacWindowSnapshot]) {
        guard !windows.isEmpty else { return clear() }
        defaults.set(MacWindowSnapshot.data(of: windows), forKey: Self.key)
    }

    public func clear() { defaults.removeObject(forKey: Self.key) }

    /// Changes the tabs of the stored windows, see `MacWindowSnapshot.changed(_:)`, and answers with the windows left.
    @discardableResult
    func change(_ change: (inout MacTab) -> Bool) -> [MacWindowSnapshot] {
        let stored = defaults.data(forKey: Self.key).map(MacWindowSnapshot.windows) ?? []
        let changed = stored.compactMap { $0.changed(change) }
        if changed != stored { store(changed) }
        return changed
    }
}

// MARK: - Pages
extension MacWindowSnapshot {

    private var allTabs: [Tab] { workspaces.flatMap(\.panes).flatMap(\.tabs) }

    /// What every page of the window shows, those in a history and in a peek among them.
    var destinations: [MacDestination] {
        allTabs.flatMap { tab in tab.pages.map(\.destination) + [tab.peek].compactMap(\.self) }
    }

    /// What the pages show that the window keeps a title of.
    var titledDestinations: [MacDestination] {
        allTabs.flatMap(\.pages).filter { $0.title != nil }.map(\.destination)
    }

    /// The window after `change` of each of its tabs. A tab it answers false for is closed, with its pane and its
    /// workspace when it was the last one there; nil when the window has no tab left.
    @MainActor
    func changed(_ change: (inout MacTab) -> Bool) -> MacWindowSnapshot? {
        guard var (workspaces, active) = places else { return nil }
        // From the end, so that closing a tab leaves the places of those still to come.
        for workspace in workspaces.indices.reversed() {
            for pane in workspaces[workspace].panes.indices.reversed() {
                for tab in workspaces[workspace].panes[pane].tabs.indices.reversed()
                where !change(&workspaces[workspace].panes[pane].tabs[tab]) {
                    guard workspaces.flatMap(\.panes).flatMap(\.tabs).count > 1 else { return nil }
                    let place = MacWindowModel.TabPlace(workspace: workspace, pane: pane, tab: tab)
                    MacWindowModel.remove(place, from: &workspaces, active: &active)
                }
            }
        }
        return MacWindowSnapshot(frame: frame, workspaces: workspaces, active: active, isSempOpen: isSempOpen)
    }
}
