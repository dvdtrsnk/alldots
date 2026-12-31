import Foundation
import MacKit

/// A window as it survives a relaunch: its frame, its workspaces with their panes, the tabs with their histories and
/// whether the Semp panel was open.
public struct MacWindowSnapshot: Codable, Equatable {

    struct Page: Codable, Equatable {

        let destination: MacDestination
        let title: String?
        let icon: MacPageIcon?
    }

    struct Tab: Codable, Equatable {

        /// The history without the pages this build cannot read, and the place of the current one in it.
        let pages: [Page]
        let index: Int
        let peek: MacDestination?
        let isPinned: Bool

        init(pages: [Page], index: Int, peek: MacDestination?, isPinned: Bool) {
            self.pages = pages
            self.index = index
            self.peek = peek
            self.isPinned = isPinned
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            let stored = try container.decode(MacLossyList<Page>.self, forKey: .pages)
            let current = try container.decode(Int.self, forKey: .index)
            pages = stored.values
            index = stored.elements.prefix(max(current, 0)).compactMap(\.self).count
            // A peek this build cannot read stays closed.
            peek = try? container.decodeIfPresent(MacDestination.self, forKey: .peek)
            isPinned = try container.decode(Bool.self, forKey: .isPinned)
        }
    }

    struct Pane: Codable, Equatable {

        let tabs: [Tab]
        let active: Int
        let share: Double

        init(tabs: [Tab], active: Int, share: Double) {
            self.tabs = tabs
            self.active = active
            self.share = share
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            let stored = try container.decode(MacLossyList<Tab>.self, forKey: .tabs)
            let current = try container.decode(Int.self, forKey: .active)
            tabs = stored.values
            active = stored.elements.prefix(max(current, 0)).compactMap(\.self).count
            share = try container.decode(Double.self, forKey: .share)
        }
    }

    struct Workspace: Codable, Equatable {

        let panes: [Pane]
        let focused: Int

        init(panes: [Pane], focused: Int) {
            self.panes = panes
            self.focused = focused
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            let stored = try container.decode(MacLossyList<Pane>.self, forKey: .panes)
            let current = try container.decode(Int.self, forKey: .focused)
            panes = stored.values
            focused = stored.elements.prefix(max(current, 0)).compactMap(\.self).count
        }
    }

    /// The window's frame as `NSWindow.frameDescriptor` writes it.
    public var frame: String?
    let workspaces: [Workspace]
    let activeWorkspace: Int
    let isSempOpen: Bool

    /// The tabs of the pane the window was left in.
    var tabs: [Tab] {
        guard workspaces.indices.contains(activeWorkspace) else { return [] }
        let workspace = workspaces[activeWorkspace]
        return workspace.panes.indices.contains(workspace.focused) ? workspace.panes[workspace.focused].tabs : []
    }

    init(frame: String?, workspaces: [Workspace], activeWorkspace: Int, isSempOpen: Bool) {
        self.frame = frame
        self.workspaces = workspaces
        self.activeWorkspace = activeWorkspace
        self.isSempOpen = isSempOpen
    }

    private enum CodingKeys: String, CodingKey {

        case frame, workspaces, activeWorkspace, isSempOpen, tabs, active
    }

    /// A window stored without workspaces has one, with one pane.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        frame = try container.decodeIfPresent(String.self, forKey: .frame)
        isSempOpen = try container.decode(Bool.self, forKey: .isSempOpen)
        if container.contains(.workspaces) {
            let stored = try container.decode(MacLossyList<Workspace>.self, forKey: .workspaces)
            let current = try container.decode(Int.self, forKey: .activeWorkspace)
            workspaces = stored.values
            activeWorkspace = stored.elements.prefix(max(current, 0)).compactMap(\.self).count
        } else {
            let stored = try container.decode(MacLossyList<Tab>.self, forKey: .tabs)
            let current = try container.decode(Int.self, forKey: .active)
            let active = stored.elements.prefix(max(current, 0)).compactMap(\.self).count
            workspaces = [Workspace(panes: [Pane(tabs: stored.values, active: active, share: 1)], focused: 0)]
            activeWorkspace = 0
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(frame, forKey: .frame)
        try container.encode(workspaces, forKey: .workspaces)
        try container.encode(activeWorkspace, forKey: .activeWorkspace)
        try container.encode(isSempOpen, forKey: .isSempOpen)
    }

    /// The stored windows; one this build cannot read is left out.
    public static func windows(from data: Data) -> [MacWindowSnapshot] {
        (try? JSONDecoder().decode(MacLossyList<MacWindowSnapshot>.self, from: data))?.values ?? []
    }

    public static func data(of windows: [MacWindowSnapshot]) -> Data? {
        try? JSONEncoder().encode(MacLossyList(values: windows))
    }
}

// MARK: - Snapshot
extension MacWindowModel {

    /// How much of a tab's history is worth storing.
    private static let storedHistory = 15

    public var snapshot: MacWindowSnapshot {
        MacWindowSnapshot(
            frame: nil,
            workspaces: workspaces.map { workspace in
                MacWindowSnapshot.Workspace(
                    panes: workspace.panes.map { pane in
                        MacWindowSnapshot.Pane(
                            tabs: pane.tabs.map(Self.stored), active: pane.activeIndex, share: pane.share
                        )
                    },
                    focused: workspace.focusedIndex
                )
            },
            activeWorkspace: workspaceIndex,
            isSempOpen: isSempOpen
        )
    }

    private static func stored(_ tab: MacTab) -> MacWindowSnapshot.Tab {
        // The pages around the current one, which then is at `index` of the stored ones.
        let first = max(0, tab.pages.index - storedHistory + 1)
        let kept = tab.pages.entries[first...].prefix(storedHistory)
        return MacWindowSnapshot.Tab(
            pages: kept.map { .init(destination: $0.destination, title: $0.context.title, icon: $0.context.icon) },
            index: tab.pages.index - first,
            peek: tab.peek?.current.destination,
            isPinned: tab.isPinned
        )
    }

    private static func tab(_ stored: MacWindowSnapshot.Tab) -> MacTab? {
        let entries = stored.pages.map {
            MacPageEntry($0.destination, placement: .tab, hint: MacPageHint(title: $0.title, icon: $0.icon))
        }
        let index = min(stored.index, entries.count - 1)
        guard let pages = MacPageStack(entries: entries, index: index) else { return nil }
        let peek = stored.peek.map { MacPageStack(MacPageEntry($0, placement: .peek)) }
        return MacTab(pages: pages, peek: peek, isPinned: stored.isPinned)
    }

    private static func pane(_ stored: MacWindowSnapshot.Pane) -> MacPane? {
        let tabs = stored.tabs.compactMap(tab)
        guard !tabs.isEmpty else { return nil }
        let before = stored.tabs.prefix(max(stored.active, 0)).count { !$0.pages.isEmpty }
        return MacPane(tabs: tabs, active: before, share: stored.share > 0 ? stored.share : 1)
    }

    private static func workspace(_ stored: MacWindowSnapshot.Workspace) -> MacWorkspace? {
        let kept = stored.panes.prefix(MacWorkspace.paneLimit)
        let panes = kept.compactMap(pane)
        guard !panes.isEmpty else { return nil }
        let before = kept.prefix(max(stored.focused, 0)).count { pane($0) != nil }
        return MacWorkspace(panes: panes, focused: before)
    }

    /// The window `snapshot` was made of; a tab without a page left is dropped, as are a pane without a tab and a
    /// workspace without a pane, and a window without a workspace opens on the start page.
    public convenience init(shell: MacShellModel?, snapshot: MacWindowSnapshot) {
        let workspaces = snapshot.workspaces.compactMap(Self.workspace)
        guard !workspaces.isEmpty else {
            self.init(shell: shell)
            return
        }
        self.init(
            shell: shell,
            workspaces: workspaces,
            // The workspaces dropped before the active one move it forward.
            active: snapshot.workspaces.prefix(max(snapshot.activeWorkspace, 0))
                .count { Self.workspace($0) != nil },
            panel: snapshot.isSempOpen ? MacPageStack(MacPageEntry(.semp(), placement: .panel)) : nil,
            isPanelOpen: snapshot.isSempOpen
        )
    }
}
