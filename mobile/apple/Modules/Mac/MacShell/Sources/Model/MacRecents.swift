import Combine
import Foundation
import MacKit

/// The pages visited lately, the last one first, for the search and the start page. Each page is listed once, with the
/// title it told last.
@MainActor
public final class MacRecents: ObservableObject {

    // MARK: - Page
    struct Page: Codable, Equatable, Identifiable {

        let destination: MacDestination
        var title: String?
        var icon: MacPageIcon?

        var id: MacDestination { destination }
        var displayTitle: String { title ?? destination.kindTitle }
        @MainActor var displayIcon: MacPageIcon {
            MacProjectColors.shared.icon(for: destination) ?? icon ?? destination.kindIcon
        }
    }

    // MARK: - Published Properties
    @Published private(set) var pages: [Page]

    // MARK: - Properties
    private static let key = "macRecents"
    private static let limit = 40
    private let defaults: UserDefaults
    /// The titles of the pages in front, which arrive after their visit.
    private var titles: [MacDestination: AnyCancellable] = [:]

    // MARK: - Init
    init(defaults: UserDefaults) {
        self.defaults = defaults
        let stored = defaults.data(forKey: Self.key)
        pages = stored.flatMap { try? JSONDecoder().decode(MacLossyList<Page>.self, from: $0).values } ?? []
        // Names of the pages above a shared note, which an earlier build stored.
        change(\.changeWithoutSharedTrail)
    }

    // MARK: - Methods
    func visit(_ context: MacPageContext) {
        guard context.destination.isWorthReturning else { return }
        let page = Page(destination: context.destination, title: context.title, icon: context.icon)
        pages = Array(([page] + pages.filter { $0.destination != page.destination }).prefix(Self.limit))
        save()
        titles[context.destination] = context.$title.combineLatest(context.$icon)
            .dropFirst()
            .sink { [weak self] title, icon in self?.name(page.destination, title: title, icon: icon) }
        if titles.count > Self.limit { titles = titles.filter { key, _ in pages.contains { $0.destination == key } } }
    }

    func page(_ destination: MacDestination) -> Page? { pages.first { $0.destination == destination } }

    /// Replaces and takes out the pages as `change` says; of two that then show the same, the first one stays.
    func change(_ change: (MacDestination) -> MacPageChange) {
        var isChanged = false
        let changed = pages.compactMap { page -> Page? in
            switch change(page.destination) {
            case .stays: return page
            case .becomes(let destination):
                isChanged = true
                titles[page.destination] = nil
                return Page(destination: destination, title: page.title, icon: page.icon)
            case .goes:
                isChanged = true
                titles[page.destination] = nil
                return nil
            }
        }
        guard isChanged else { return }
        var listed: Set<MacDestination> = []
        pages = changed.filter { listed.insert($0.destination).inserted }
        save()
    }

    func clear() {
        titles = [:]
        pages = []
        defaults.removeObject(forKey: Self.key)
    }

    /// Forgets what was kept of a person nobody is signed in as any more.
    public static func forget(in defaults: UserDefaults) { defaults.removeObject(forKey: key) }

    // MARK: - Private
    private func name(_ destination: MacDestination, title: String?, icon: MacPageIcon?) {
        guard let index = pages.firstIndex(where: { $0.destination == destination }) else { return }
        guard pages[index].title != title || pages[index].icon != icon else { return }
        pages[index].title = title
        pages[index].icon = icon
        save()
    }

    private func save() {
        defaults.set(try? JSONEncoder().encode(MacLossyList(values: pages)), forKey: Self.key)
    }
}

// MARK: - Returning
private extension MacDestination {

    /// Whether the page is one to come back to, not a passing one.
    var isWorthReturning: Bool {
        switch self {
        case .start, .settings, .mailCompose, .pending, .semp: false
        case .inbox, .journal, .calendar, .invitations, .tasks, .item, .meeting, .collection, .collectionItem, .note,
             .mail, .mailThread, .projectMailSignals, .projectMail, .projectAgent, .habits, .habit,
             .sleep, .recordings, .transcript, .trash: true
        }
    }
}
