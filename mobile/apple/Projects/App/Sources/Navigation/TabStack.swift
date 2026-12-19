import DesignSystem
import NavigatorUI
import SwiftUI

// MARK: - Depth
/// How many screens a stack holds, which the screens it shows read to learn that the stack changed.
struct StackDepth: Equatable {

    let stack: UUID
    let count: Int
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry var stackDepth: StackDepth?
}

// MARK: - Stack
/// The navigation stack of a tab around its `root`. The stack registers itself with the scene's navigation each time
/// its root appears, and tells its screens how deep it is.
struct TabStack<Root: View>: View {

    // MARK: - Dependencies
    let tab: AppTab
    let composition: AppComposition
    @ViewBuilder let root: () -> Root

    // MARK: - State
    @State private var depth: StackDepth?

    // MARK: - Body
    var body: some View {
        ManagedNavigationStack { navigator in
            // The root is evaluated again whenever a screen is pushed or popped.
            root()
                .onAppear { composition.navigation.register(navigator, for: tab) }
                .onChange(of: navigator.count, initial: true) { _, count in
                    depth = StackDepth(stack: navigator.id, count: count)
                    composition.bannerStyle.setDepth(count, for: tab)
                }
        }
        .environment(\.stackDepth, depth)
    }
}

// MARK: - Screens
extension View {

    /// Marks the screen as covered while its stack holds more screens than it held when the screen appeared. The
    /// stack's depth says so on every platform, where a screen's disappearance does not: macOS reports none for a
    /// screen that another one covers.
    func coveredByLaterScreens() -> some View {
        modifier(CoveredByLaterScreens())
    }
}

private struct CoveredByLaterScreens: ViewModifier {

    // MARK: - Dependencies
    @Environment(\.navigator)
    private var navigator
    @Environment(\.stackDepth)
    private var stackDepth

    // MARK: - State
    /// The stack's depth when the screen appeared, which is the screen's own.
    @State private var depth: Int?

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .environment(\.isCovered, isCovered)
            .onAppear { depth = navigator.count }
    }

    private var isCovered: Bool {
        guard stackDepth?.stack == navigator.id, let depth else { return false }
        return navigator.count > depth
    }
}
