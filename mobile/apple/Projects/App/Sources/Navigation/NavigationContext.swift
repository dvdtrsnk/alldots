import Combine
import CoreKit
import Foundation
import SharingFeature

/// The navigation of one scene: the stack of each tab, registered when the tab's stack appears. There is no
/// process-wide navigator, so scenes never navigate each other.
@MainActor
final class NavigationContext {

    // MARK: - Properties
    /// Reads what leads to a subpage (`ContentScreenModelFactory.pagePath`) in `space`, nil for the person's own.
    /// Nil when the way cannot be read.
    var pagePath: @MainActor (_ itemId: String, _ space: String?) async -> [NoteEditorPathStep]? = { _, _ in [] }
    /// The item of each tab whose way is still being read; the next one the tab is asked to show takes its place.
    var waitingPages: [AppTab: Task<Void, Never>] = [:]
    /// The tab on screen.
    var shownTab = AppTab.overview {
        didSet { tellFront() }
    }
    /// The item whose page is in front, nil when what is in front is of no single item.
    let frontItem = CurrentValueSubject<String?, Never>(nil)
    private var stacks: [AppTab: any StackNavigating] = [:]
    /// The stacks a sheet's own stack covers, per tab, the one right under the sheet last.
    private var covered: [AppTab: [(any StackNavigating)?]] = [:]
    /// The route waiting for each tab's stack to register; it receives the context, so it holds none.
    private var waitingRoutes: [AppTab: @MainActor (NavigationContext) -> Void] = [:]
    /// The tabs a router asked to show; the scene selects each one. A subject rather than a stored closure, so that the
    /// scene's selection, which the scene's state holds, is never held by the context the composition keeps.
    let tabRequests = PassthroughSubject<AppTab, Never>()
    /// Whether something covers the whole window, as the wake guard does: no route opens anything under it, so that a
    /// tapped notification or any other route cannot put a screen above it, and no lost space closes, so that its
    /// notice cannot either. Once nothing covers the window, the lost spaces close.
    var isBlocked = false {
        didSet { closeLostSpaces() }
    }
    /// The window's "Set a new password" sheet, which `openPasswordReset(_:)` opens.
    let passwordReset = PasswordResetPresentation()
    /// The window's debug menu sheet, which `openDebugMenu()` opens.
    let serverEnvironment = ServerEnvironmentPresentation()
    /// The window's notice that the project it showed is gone, which `closeLostSpaces()` raises.
    let lostSpace = LostSpacePresentation()
    /// The items that moved to another tenant, which the screens of every stack follow.
    let moved = MovedScreens()
    /// The shared spaces the person lost while a stack still holds a screen or a sheet of them, with the name of the
    /// project of each.
    private var lostSpaces: [String: String?] = [:]
    /// What was typed in the sharing sheet of a project that closed over an event, per project.
    var sharingDrafts: [String: SharingDraft] = [:]
    /// The deleted project each tab is still to leave.
    var abandonedProjects: [AppTab: Set<String>] = [:]
    /// The waits for deletions whose sheets were closed, which end with the session and with the window.
    var abandonedDeletions: [Task<Void, Never>] = []

    deinit {
        abandonedDeletions.forEach { $0.cancel() }
    }
}

// MARK: - Stack registration
extension NavigationContext {

    /// Makes `stack` the stack of `tab`, replacing a stack registered before, and runs the route that waited for it.
    func register(_ stack: any StackNavigating, for tab: AppTab) {
        stacks[tab] = stack
        closeLostSpaces()
        waitingRoutes.removeValue(forKey: tab)?(self)
    }

    /// Forgets every registered stack, waiting route and lost space, once the tabs that owned the stacks are gone. A
    /// tab shown again registers its new stack, and a route for a tab not shown yet waits for it.
    func reset() {
        stacks = [:]
        covered = [:]
        waitingRoutes = [:]
        lostSpaces = [:]
        abandonedProjects = [:]
        waitingPages.values.forEach { $0.cancel() }
        waitingPages = [:]
        sharingDrafts = [:]
        endAbandonedDeletions()
        moved.reset()
        tellFront()
    }

    /// The stack registered for `tab`, or nil before one is.
    func stack(for tab: AppTab) -> (any StackNavigating)? {
        stacks[tab]
    }

    /// Makes `stack`, the own stack of a sheet presented over `tab`, the stack of `tab` while the sheet shows it, so
    /// what the sheet's page opens on `tab` opens inside the sheet. `uncover(_:from:)` gives the tab its stack back.
    func cover(_ tab: AppTab, with stack: any StackNavigating) {
        if let current = stacks[tab], current === stack { return }
        covered[tab, default: []].append(stacks[tab])
        stacks[tab] = stack
        tellFront()
    }

    /// The sheet whose stack `stack` is no longer covers `tab`: the stack under it is the tab's again, or, when another
    /// sheet still covers this one, once that sheet is gone too. Sheets that close together may go in either order.
    func uncover(_ tab: AppTab, from stack: any StackNavigating) {
        guard var below = covered[tab], !below.isEmpty else { return }
        if let current = stacks[tab], current === stack {
            stacks[tab] = below.removeLast()
        } else if let index = below.firstIndex(where: { $0 === stack }) {
            below.remove(at: index)
        } else {
            return
        }
        covered[tab] = below
        closeLostSpaces()
    }
}

// MARK: - Routing
extension NavigationContext {

    /// Asks the scene to show `tab`.
    func select(_ tab: AppTab) {
        guard !isBlocked else { return }
        tabRequests.send(tab)
    }

    /// Pushes `destination` onto the stack of `tab`; does nothing before that stack is registered. A destination that
    /// is already on top of that stack, such as the detail of the item a second tap selected again, is not pushed
    /// again; the detail of another item still stacks on top of it.
    func push(_ destination: AppDestination, in tab: AppTab) {
        guard !isBlocked, let stack = stacks[tab], stack.top != destination else { return }
        forgetLoss(of: destination.space)
        stack.push(destination)
    }

    /// Presents `destination` as a sheet over the stack of `tab`; does nothing before that stack is registered.
    func presentSheet(_ destination: AppDestination, from tab: AppTab) {
        guard !isBlocked, let stack = stacks[tab] else { return }
        forgetLoss(of: destination.space)
        stack.presentSheet(destination)
    }

    /// Shows `tab` and runs `route` on its stack: at once when the stack is registered, otherwise as soon as it
    /// registers, which a tab never shown in this scene does when it is selected. A later route for the same tab
    /// replaces one still waiting.
    func whenShown(_ tab: AppTab, route: @escaping @MainActor (NavigationContext) -> Void) {
        guard !isBlocked else { return }
        select(tab)
        if stacks[tab] != nil {
            route(self)
        } else {
            waitingRoutes[tab] = route
        }
    }

    /// Dismisses the sheets presented over the stack of `tab`.
    func dismissSheets(in tab: AppTab) {
        stacks[tab]?.dismissPresented()
    }

    /// Dismisses every sheet over the tab's own stack, also one whose own stack covers it, and makes that stack the
    /// tab's again, so that what opens next opens on the tab rather than inside a sheet that is closing.
    func leaveSheets(in tab: AppTab) {
        if let below = covered.removeValue(forKey: tab), let own = below.first {
            stacks[tab] = own
        }
        stacks[tab]?.dismissPresented()
    }

    /// Dismisses the sheets presented over every registered stack, the window's "Set a new password" sheet and its
    /// debug menu: what covers the whole window, as the wake guard does, must not have a sheet above it.
    func dismissAllPresented() {
        // The stacks under a sheet's own stack too: dismissing what they present closes the sheets that cover them.
        for stack in covered.values.flatMap({ $0 }).compactMap({ $0 }) + Array(stacks.values) {
            stack.dismissPresented()
        }
        passwordReset.link = nil
        serverEnvironment.isPresented = false
    }
}

// MARK: - Lost spaces
extension NavigationContext {

    /// The person lost the shared space `id`, whose project was called `name`. A tab with something of the space in
    /// front closes at once (`closeLostSpaces()`); one with something else in front keeps it open over what it holds of
    /// the space.
    func closeSpace(_ id: String, name: String?) {
        lostSpaces.updateValue(name, forKey: id)
        closeLostSpaces()
    }

    /// Closes the stacks that hold something of a lost space in each tab that has something of that space in front:
    /// their sheets close and they show their roots. The Overview tab is then shown and the notice raised that the
    /// project is gone, unless one is shown already. A space no stack holds anything of any more is forgotten,
    /// without a notice when its screens left otherwise. Whoever shows a stack calls this each time the stack's
    /// depth or its sheet changed, or a sheet showed or hid the stack. Nothing happens while something covers the
    /// whole window.
    func closeLostSpaces() {
        defer { tellFront() }
        leaveAbandonedProjects()
        guard !isBlocked, !lostSpaces.isEmpty else { return }
        var closed: String?
        for tab in stacks.keys {
            guard let space = front(of: tab)?.space, lostSpaces[space] != nil else { continue }
            for stack in layers(of: tab) where stack.holds(space: space) {
                stack.showRoot()
                closed = closed ?? space
            }
        }
        let name = closed.flatMap { lostSpaces[$0] ?? nil }
        let held = stacks.keys.flatMap(layers)
        lostSpaces = lostSpaces.filter { space, _ in held.contains { $0.holds(space: space) } }
        guard closed != nil else { return }
        select(.overview)
        if !lostSpace.isShown { lostSpace.show(projectName: name) }
    }

    /// Publishes the item in front, which every change of a stack may move.
    private func tellFront() {
        let item = front(of: shownTab)?.itemId
        if frontItem.value != item { frontItem.value = item }
    }

    /// Something of `space` is about to open, which a person invited to the space again does while a stack still holds
    /// a screen from before the loss. When the space is still lost, the first read of the new screen finds the loss
    /// again.
    private func forgetLoss(of space: String?) {
        if let space { lostSpaces.removeValue(forKey: space) }
    }

    /// The tab's own stack, then the own stack of each sheet that covers it, the sheet in front last.
    func layers(of tab: AppTab) -> [any StackNavigating] {
        (covered[tab, default: []] + [stacks[tab]]).compactMap { $0 }
    }

    /// What `tab` shows in front: the sheet over its stack, or without one the screen on top. In a sheet with its own
    /// stack that is what is in front inside the sheet, and the sheet itself when its stack shows its root or
    /// the sheet hides it (`showsPages`). A stack without a sheet ends the search, because a sheet's stack covers the
    /// tab until the sheet is gone from the screen.
    private func front(of tab: AppTab) -> AppDestination? {
        var sheet: AppDestination?
        for stack in layers(of: tab) {
            guard let presented = stack.presented else { return (stack.showsPages ? stack.top : nil) ?? sheet }
            sheet = presented
        }
        return sheet
    }
}
