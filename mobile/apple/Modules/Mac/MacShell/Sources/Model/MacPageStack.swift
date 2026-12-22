import CoreKit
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

    mutating func goBack() {
        if canGoBack { index -= 1 }
    }

    mutating func goForward() {
        if canGoForward { index += 1 }
    }

    /// Goes back from a page that has nothing to show any more, which leaves the history.
    mutating func leave() {
        guard canGoBack else { return }
        entries.remove(at: index)
        index -= 1
    }

    /// Takes the page of `context` out of the history. False when it is the one that shows and none is before it.
    mutating func leave(_ context: MacPageContext) -> Bool {
        guard let position = entries.firstIndex(where: { $0.context === context }) else { return true }
        guard position != index || canGoBack else { return false }
        entries.remove(at: position)
        if position <= index { index -= 1 }
        return true
    }
}

/// One tab: its history, the peek beside its page and whether it is pinned.
@MainActor
struct MacTab: Identifiable {

    let id: UUID
    var pages: MacPageStack
    var peek: MacPageStack?
    var isPinned: Bool
    /// The tab this one was opened from, which comes to the front when this one is closed right away.
    var opener: UUID?

    init(id: UUID = UUID(), pages: MacPageStack, peek: MacPageStack? = nil, isPinned: Bool = false) {
        self.id = id
        self.pages = pages
        self.peek = peek
        self.isPinned = isPinned
    }

    var entries: [MacPageEntry] { pages.entries + (peek?.entries ?? []) }
}
