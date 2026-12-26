import NavigatorUI

/// A NavigatorUI stack as a `StackNavigating`. NavigatorUI tells how many entries the stack's path holds, not
/// which, so the adapter remembers what it pushed, with the number of moves known then, and answers where each
/// screen is now. The system removes entries only from the path's end (Back, a back swipe, a pop), so while the
/// adapter is the only code that appends to the path, as it is in the app, the path holds the first
/// `navigator.count` destinations the adapter remembers. An entry other code appended leaves the top unknown until
/// it is popped.
@MainActor
final class NavigatorStackAdapter {

    // MARK: - Dependencies
    let navigator: Navigator
    private let moved: MovedScreens

    // MARK: - Properties
    /// Set by a sheet that shows another page over the stack (`NavigationContext.showPages(_:of:in:)`).
    var showsPages = true
    /// The destinations the adapter pushed, bottom first; nil marks an entry that was on the path when the adapter
    /// pushed, but that the adapter did not push. After a pop it holds more entries than the path.
    private var pushed: [Entry?] = []
    /// The sheet the adapter presented last.
    private var sheet: Entry?

    // MARK: - Init
    init(_ navigator: Navigator, moved: MovedScreens = MovedScreens()) {
        self.navigator = navigator
        self.moved = moved
    }

    // MARK: - Private
    private struct Entry {
        let destination: AppDestination
        let openedAt: Int
    }

    private func address(_ entry: Entry) -> AppDestination {
        moved.address(of: entry.destination, openedAt: entry.openedAt)
    }
}

// MARK: - Protocol conformance
extension NavigatorStackAdapter: StackNavigating {

    var top: AppDestination? {
        let depth = navigator.count
        guard depth > 0, depth <= pushed.count else { return nil }
        return pushed[depth - 1].map(address)
    }

    func push(_ destination: AppDestination) {
        let depth = navigator.count
        pushed = Array(pushed.prefix(depth)) + Array(repeating: nil, count: max(0, depth - pushed.count))
        pushed.append(Entry(destination: destination, openedAt: moved.opened()))
        navigator.push(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheet = Entry(destination: destination, openedAt: moved.opened())
        navigator.navigate(to: destination, method: .sheet)
    }

    func dismissPresented() {
        navigator.dismissPresentedViews()
    }

    var presented: AppDestination? {
        guard let presented = navigator.presentingSheetOrCover as? AppDestination else { return nil }
        guard let sheet, sheet.destination == presented else { return presented }
        return address(sheet)
    }

    func holds(space spaceId: String) -> Bool {
        presented?.space == spaceId
            || pushed.prefix(navigator.count).contains { $0.map(address)?.space == spaceId }
    }

    func showRoot() {
        navigator.dismissPresentedViews()
        navigator.popAll()
        pushed = []
    }
}

// MARK: - Registration
extension NavigationContext {

    /// Registers the stack `navigator` manages for `tab`. A stack's root registers its stack each time it appears, and
    /// SwiftUI does not promise that no entry is on top of it then, nor that a sheet whose own stack covers it is gone;
    /// so the adapter already registered for the same navigator stays, also a covered one, and with it what the adapter
    /// remembers about the stack's entries.
    func register(_ navigator: Navigator, for tab: AppTab) {
        guard adapter(of: navigator, in: tab) == nil else { return }
        register(NavigatorStackAdapter(navigator, moved: moved), for: tab)
    }

    /// Makes the stack `navigator` manages inside a sheet the stack of `tab` while the sheet shows it; again for the
    /// same navigator, nothing changes, also when another sheet covers it.
    func cover(_ tab: AppTab, with navigator: Navigator) {
        guard adapter(of: navigator, in: tab) == nil else { return }
        cover(tab, with: NavigatorStackAdapter(navigator, moved: moved))
    }

    /// The sheet whose stack `navigator` manages no longer covers `tab`.
    func uncover(_ tab: AppTab, from navigator: Navigator) {
        guard let adapter = adapter(of: navigator, in: tab) else { return }
        uncover(tab, from: adapter)
    }

    /// The sheet whose stack `navigator` manages shows the stack's pages, or hides them behind another page of its own:
    /// hidden ones are not what `tab` shows in front.
    func showPages(_ shown: Bool, of navigator: Navigator, in tab: AppTab) {
        adapter(of: navigator, in: tab)?.showsPages = shown
        closeLostSpaces()
    }

    /// The adapter of the stack `navigator` manages, among the stacks of `tab` and of the sheets that cover it.
    private func adapter(of navigator: Navigator, in tab: AppTab) -> NavigatorStackAdapter? {
        layers(of: tab).lazy.compactMap { $0 as? NavigatorStackAdapter }.first { $0.navigator.id == navigator.id }
    }
}
