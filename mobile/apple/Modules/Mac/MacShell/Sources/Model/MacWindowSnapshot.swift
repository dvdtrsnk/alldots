import Foundation
import MacKit

/// A window as it survives a relaunch: its frame, its tabs with their histories and whether the Semp panel was open.
public struct MacWindowSnapshot: Codable, Equatable {

    struct Page: Codable, Equatable {

        let destination: MacDestination
        let title: String?
        let icon: MacPageIcon?
    }

    struct Tab: Codable, Equatable {

        let pages: MacLossyPages
        let index: Int
        let peek: MacDestination?
        let isPinned: Bool

        init(pages: MacLossyPages, index: Int, peek: MacDestination?, isPinned: Bool) {
            self.pages = pages
            self.index = index
            self.peek = peek
            self.isPinned = isPinned
        }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            pages = try container.decode(MacLossyPages.self, forKey: .pages)
            index = try container.decode(Int.self, forKey: .index)
            // A peek this build cannot read stays closed.
            peek = try? container.decodeIfPresent(MacDestination.self, forKey: .peek)
            isPinned = try container.decode(Bool.self, forKey: .isPinned)
        }
    }

    /// The window's frame as `NSWindow.frameDescriptor` writes it.
    public var frame: String?
    let tabs: [Tab]
    let active: Int
    let isSempOpen: Bool

    /// The stored windows; one this build cannot read is left out.
    public static func windows(from data: Data) -> [MacWindowSnapshot] {
        (try? JSONDecoder().decode(MacLossyList<MacWindowSnapshot>.self, from: data))?.values ?? []
    }

    public static func data(of windows: [MacWindowSnapshot]) -> Data? {
        try? JSONEncoder().encode(MacLossyList(values: windows))
    }
}

/// The pages of a stored history. A page this build cannot read is left out.
struct MacLossyPages: Codable, Equatable {

    let values: [MacWindowSnapshot.Page]

    init(_ values: [MacWindowSnapshot.Page]) {
        self.values = values
    }

    init(from decoder: any Decoder) throws {
        values = try MacLossyList<MacWindowSnapshot.Page>(from: decoder).values
    }

    func encode(to encoder: any Encoder) throws {
        try MacLossyList(values: values).encode(to: encoder)
    }
}

// MARK: - Snapshot
extension MacWindowModel {

    /// How much of a tab's history is worth storing.
    private static let storedHistory = 15

    public var snapshot: MacWindowSnapshot {
        MacWindowSnapshot(
            frame: nil,
            tabs: tabs.map { tab in
                // The pages around the current one, which then is at `index` of the stored ones.
                let first = max(0, tab.pages.index - Self.storedHistory + 1)
                let kept = tab.pages.entries[first...].prefix(Self.storedHistory)
                return MacWindowSnapshot.Tab(
                    pages: MacLossyPages(kept.map {
                        .init(destination: $0.destination, title: $0.context.title, icon: $0.context.icon)
                    }),
                    index: tab.pages.index - first,
                    peek: tab.peek?.current.destination,
                    isPinned: tab.isPinned
                )
            },
            active: activeIndex,
            isSempOpen: isSempOpen
        )
    }

    /// The window `snapshot` was made of; a tab without a page left is dropped, and a window without a tab opens on
    /// the start page.
    public convenience init(shell: MacShellModel?, snapshot: MacWindowSnapshot) {
        let tabs = snapshot.tabs.compactMap { stored -> MacTab? in
            let entries = stored.pages.values.map {
                MacPageEntry($0.destination, placement: .tab, hint: MacPageHint(title: $0.title, icon: $0.icon))
            }
            let index = min(stored.index, entries.count - 1)
            guard let pages = MacPageStack(entries: entries, index: index) else { return nil }
            let peek = stored.peek.map { MacPageStack(MacPageEntry($0, placement: .peek)) }
            return MacTab(pages: pages, peek: peek, isPinned: stored.isPinned)
        }
        guard !tabs.isEmpty else {
            self.init(shell: shell)
            return
        }
        self.init(
            shell: shell,
            tabs: tabs,
            active: snapshot.active,
            panel: snapshot.isSempOpen ? MacPageStack(MacPageEntry(.semp(), placement: .panel)) : nil,
            isPanelOpen: snapshot.isSempOpen
        )
    }
}
