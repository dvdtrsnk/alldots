import Combine
import Foundation

/// The navigation of one scene: the stack of each tab, registered when the tab's stack appears. There is no
/// process-wide navigator, so scenes never navigate each other.
@MainActor
final class NavigationContext {

    // MARK: - Properties
    private var stacks: [AppTab: any StackNavigating] = [:]
    /// The stacks a sheet's own stack covers, per tab, the one right under the sheet last.
    private var covered: [AppTab: [(any StackNavigating)?]] = [:]
    /// The route waiting for each tab's stack to register; it receives the context, so it holds none.
    private var waitingRoutes: [AppTab: @MainActor (NavigationContext) -> Void] = [:]
    /// The tabs a router asked to show; the scene selects each one. A subject rather than a stored closure, so that the
    /// scene's selection, which the scene's state holds, is never held by the context the composition keeps.
    let tabRequests = PassthroughSubject<AppTab, Never>()
    /// Whether something covers the whole window, as the wake guard does: no route opens anything under it, so that a
    /// tapped notification or any other route cannot put a screen above it.
    var isBlocked = false
    /// The window's "Set a new password" sheet, which `openPasswordReset(_:)` opens.
    let passwordReset = PasswordResetPresentation()
    /// The window's debug menu sheet, which `openDebugMenu()` opens.
    let serverEnvironment = ServerEnvironmentPresentation()
    /// The window's notice that the space it showed is gone, which `closeSpace(_:)` raises.
    let lostSpace = LostSpacePresentation()
}

// MARK: - Stack registration
extension NavigationContext {

    /// Makes `stack` the stack of `tab`, replacing a stack registered before, and runs the route that waited for it.
    func register(_ stack: any StackNavigating, for tab: AppTab) {
        stacks[tab] = stack
        waitingRoutes.removeValue(forKey: tab)?(self)
    }

    /// Forgets every registered stack and waiting route, once the tabs that owned the stacks are gone. A tab shown
    /// again registers its new stack, and a route for a tab not shown yet waits for it.
    func reset() {
        stacks = [:]
        covered = [:]
        waitingRoutes = [:]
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
    }

    /// The sheet whose stack `stack` is no longer covers `tab`: the stack under it is the tab's again.
    func uncover(_ tab: AppTab, from stack: any StackNavigating) {
        guard let current = stacks[tab], current === stack, var below = covered[tab], let under = below.popLast()
        else { return }
        stacks[tab] = under
        covered[tab] = below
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
        stack.push(destination)
    }

    /// Presents `destination` as a sheet over the stack of `tab`; does nothing before that stack is registered.
    func presentSheet(_ destination: AppDestination, from tab: AppTab) {
        guard !isBlocked else { return }
        stacks[tab]?.presentSheet(destination)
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

    /// Closes every screen and sheet of the shared space `id` the person lost, on every stack that holds one, shows
    /// the Overview tab and raises the notice that the space is gone. Screens of another space and the person's own
    /// stay open; when no stack held a screen of the space, nothing changes.
    func closeSpace(_ id: String) {
        // The stacks under a sheet's own stack too: a screen of the space may sit under the sheet.
        var closed = false
        for stack in covered.values.flatMap({ $0 }).compactMap({ $0 }) + Array(stacks.values) {
            closed = stack.closeSpace(id) || closed
        }
        guard closed else { return }
        select(.overview)
        lostSpace.isShown = true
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
