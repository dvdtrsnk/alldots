import DesignSystem
import Foundation
import MacKit

/// One page in a history or a panel: what it shows and its context, which keeps its title. Each visit is a page of its
/// own, also when it shows what an earlier one did.
@MainActor
public final class MacPageEntry: Identifiable {

    // MARK: - Properties
    public let id = UUID()
    public let context: MacPageContext
    public var destination: MacDestination { context.destination }
    /// The pages in the peek that was opened from this page. It goes behind with its page and comes back with it.
    var peek: MacPageStack?
    /// The shell of the page, kept here because the page itself holds it weakly.
    var navigation: MacPlaceNavigation?

    /// Which fields of the page are being typed in; a page that is held is not replaced.
    let hold = ScreenHold()

    // MARK: - Init
    init(context: MacPageContext) {
        self.context = context
    }

    /// A page called what it was called when it was last seen, until it tells its title itself.
    convenience init(_ destination: MacDestination, placement: MacPagePlacement, hint: MacPageHint? = nil) {
        self.init(context: MacPageContext(
            destination: destination, placement: placement, title: hint?.title, icon: hint?.icon
        ))
    }
}

// MARK: - Moving
extension MacPageEntry {

    /// A new page on `destination` in the place of this one, called as this one is, with its peek.
    fileprivate func moved(to destination: MacDestination) -> MacPageEntry {
        let page = MacPageEntry(
            destination, placement: context.placement,
            hint: MacPageHint(title: context.title, icon: context.icon)
        )
        page.peek = peek
        return page
    }
}

/// What a page is called before it is loaded.
struct MacPageHint: Equatable {

    var title: String?
    var icon: MacPageIcon?
}

/// The pages of one place, with the one that shows: the history of a tab, of its peek or of the Semp panel. It always
/// holds a page.
@MainActor
struct MacPageStack {

    // MARK: - Properties
    /// How many pages back a place remembers.
    private static let limit = 40
    private(set) var entries: [MacPageEntry]
    private(set) var index: Int
    var current: MacPageEntry { entries[index] }
    var canGoBack: Bool { index > 0 }
    var canGoForward: Bool { index + 1 < entries.count }

    // MARK: - Init
    init(_ entry: MacPageEntry) {
        entries = [entry]
        index = 0
    }

    init?(entries: [MacPageEntry], index: Int) {
        guard entries.indices.contains(index) else { return nil }
        self.entries = entries
        self.index = index
    }

    // MARK: - Methods
    /// Shows `entry` after the current page; what was ahead is gone.
    mutating func push(_ entry: MacPageEntry) {
        entries = Array(entries[...index].suffix(Self.limit - 1)) + [entry]
        index = entries.count - 1
    }

    /// Shows `entry` in the place of the current page.
    mutating func replace(with entry: MacPageEntry) { entries[index] = entry }

    mutating func goBack() {
        if canGoBack { index -= 1 }
    }

    mutating func goForward() {
        if canGoForward { index += 1 }
    }

    func contains(_ entry: MacPageEntry) -> Bool { entries.contains { $0 === entry } }

    /// Asks `change` about every page of the history and of their peeks, and replaces or takes out what it says. The
    /// current page that goes leaves the one before it, the first one the next. False when no page is left, and the
    /// place is then as it was.
    mutating func change(_ change: (MacPageEntry) -> MacPageChange) -> Bool {
        var kept: [MacPageEntry] = []
        var before = 0
        var keepsCurrent = false
        for (place, entry) in entries.enumerated() {
            let page: MacPageEntry
            switch change(entry) {
            case .stays: page = entry
            case .becomes(let destination): page = entry.moved(to: destination)
            case .goes: continue
            }
            if var peek = page.peek { page.peek = peek.change(change) ? peek : nil }
            if place < index { before += 1 }
            if place == index { keepsCurrent = true }
            kept.append(page)
        }
        guard !kept.isEmpty else { return false }
        entries = kept
        index = keepsCurrent ? before : max(before - 1, 0)
        return true
    }

    /// Takes `entry`, which has nothing to show any more, out of the history, going back when it is the current page.
    /// False when there is nothing before it to go back to.
    mutating func remove(_ entry: MacPageEntry) -> Bool {
        guard let place = entries.firstIndex(where: { $0 === entry }) else { return true }
        guard place != index || canGoBack else { return false }
        entries.remove(at: place)
        if place <= index { index -= 1 }
        return true
    }
}

/// One tab: its history, the peek beside its page and whether it is pinned.
@MainActor
struct MacTab: Identifiable {

    let id: UUID
    var pages: MacPageStack
    /// The peek beside the page the tab shows.
    var peek: MacPageStack? {
        get { pages.current.peek }
        set { pages.current.peek = newValue }
    }
    var isPinned: Bool
    /// The tab this one was opened from, which comes to the front when this one is closed right away.
    var opener: UUID?

    init(id: UUID = UUID(), pages: MacPageStack, peek: MacPageStack? = nil, isPinned: Bool = false) {
        self.id = id
        self.pages = pages
        self.isPinned = isPinned
        if let peek { pages.current.peek = peek }
    }

    /// The pages of the history, each with those of its peek.
    var entries: [MacPageEntry] { pages.entries.flatMap { [$0] + ($0.peek?.entries ?? []) } }
}
