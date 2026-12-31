import AppKit
import Combine
import MacKit

/// The search for text on the page in front of one window: what is searched for, how much of it was found and where the
/// person is among it. It reads the views of the page, so it finds what the page has laid out, and it scrolls on for
/// what a long list has not laid out yet.
@MainActor
public final class MacFindModel: ObservableObject {

    // MARK: - Published Properties
    @Published var query = "" { didSet { if query != oldValue { search() } } }
    /// Where the current match is among the found ones, counted from 1; 0 when nothing was found.
    @Published private(set) var current = 0
    @Published private(set) var count = 0
    /// Changes whenever the field is to take the keyboard again.
    @Published private(set) var focusRequest = 0

    // MARK: - Properties
    /// The view of the pages to search.
    private let root: @MainActor () -> NSView?
    private let accessibility: MacAccessibilityDemand
    /// The next look further down the page, while it waits for the page to lay out.
    private var continuation: Task<Void, Never>?
    private var matches: [MacFindMatch] = []
    private let highlights = MacFindHighlights()
    /// Takes back what made SwiftUI tell its texts; nil while nothing was asked of it.
    private var stopListening: (() -> Void)?

    // MARK: - Init
    init(root: @escaping @MainActor () -> NSView?, accessibility: MacAccessibilityDemand = .shared) {
        self.root = root
        self.accessibility = accessibility
    }

    // MARK: - Methods
    func focus() { focusRequest += 1 }

    /// Looks again from the top of what is on screen.
    func search() {
        continuation?.cancel()
        if stopListening == nil, !query.isEmpty { stopListening = accessibility.use() }
        matches = MacFindScanner.matches(of: query, in: root())
        let shown = matches.firstIndex { $0.isShown } ?? 0
        show(matches.isEmpty ? nil : shown)
    }

    func next() { step(1) }

    func previous() { step(-1) }

    /// Takes the highlights off the screen.
    func end() {
        continuation?.cancel()
        highlights.remove()
        stopListening?()
        stopListening = nil
    }

    // MARK: - Private
    private func step(_ steps: Int) {
        guard !query.isEmpty else { return }
        guard current > 0 else { return search() }
        continuation?.cancel()
        let place = matches.indices.contains(current - 1) ? matches[current - 1].place : nil
        // The page may have changed or scrolled since, so the matches are read again and the one after the current
        // place is taken.
        matches = MacFindScanner.matches(of: query, in: root())
        guard !matches.isEmpty else { return show(nil) }
        let found = place.flatMap { place in
            steps > 0
                ? matches.firstIndex { $0.place.isAfter(place) }
                : matches.lastIndex { place.isAfter($0.place) }
        }
        if let found { return show(found) }
        // Past the last one that is laid out: a long list may have more further down.
        if steps > 0, let place, let scroll = place.scrollView, MacFindScanner.pageDown(scroll) {
            afterLayout { $0.continueBelow(place) }
            return
        }
        show(steps > 0 ? 0 : matches.count - 1)
    }

    private func continueBelow(_ place: MacFindPlace) {
        matches = MacFindScanner.matches(of: query, in: root())
        if let found = matches.firstIndex(where: { $0.place.isAfter(place) }) { return show(found) }
        if let scroll = place.scrollView, MacFindScanner.pageDown(scroll) {
            afterLayout { $0.continueBelow(place) }
            return
        }
        // The end of the page: start over from its top.
        if let scroll = place.scrollView { MacFindScanner.scrollToTop(scroll) }
        afterLayout { $0.search() }
    }

    /// Goes on once a page that has scrolled has laid out what came into sight, unless something newer was asked.
    private func afterLayout(_ goOn: @escaping @MainActor (MacFindModel) -> Void) {
        continuation = Task { [weak self] in
            guard (try? await Task.sleep(for: .milliseconds(120))) != nil, let self else { return }
            goOn(self)
        }
    }

    private func show(_ index: Int?) {
        count = matches.count
        guard let index, matches.indices.contains(index) else {
            current = 0
            highlights.remove()
            return
        }
        current = index + 1
        matches[index].reveal()
        highlights.show(matches, current: index, over: root())
    }
}
