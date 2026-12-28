import DesignSystem
import NavigatorUI
import SwiftUI

// MARK: - Depth
/// How many screens a stack holds and whether a sheet is over it, which the screens it shows read to learn that the
/// stack changed.
struct StackDepth: Equatable {

    let stack: UUID
    let count: Int
    let hasSheet: Bool
}

extension StackDepth {

    @MainActor
    init(_ navigator: Navigator) {
        stack = navigator.id
        count = navigator.count
        hasSheet = navigator.presentingSheetOrCover != nil
    }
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
                    depth = StackDepth(navigator)
                    composition.bannerStyle.setDepth(count, for: tab)
                }
                .onStackChange(of: navigator) {
                    depth = StackDepth(navigator)
                    composition.navigation.closeLostSpaces()
                }
        }
        .environment(\.stackDepth, depth)
    }
}

// MARK: - Screens
extension View {

    /// Marks the screen as covered while its stack holds more screens than it held when the screen appeared. The
    /// stack's depth says so on every platform, where a screen's disappearance does not: macOS reports none for a
    /// screen that another one covers. With `waitsForSheets` the screen also does not leave while a sheet is over its
    /// stack.
    func coveredByLaterScreens(waitsForSheets: Bool) -> some View {
        modifier(CoveredByLaterScreens(waitsForSheets: waitsForSheets))
    }

    /// Runs `changed` each time the depth of the stack `navigator` manages or the sheet over it changed; never while
    /// there is no navigator.
    func onStackChange(of navigator: Navigator?, _ changed: @escaping @MainActor () -> Void) -> some View {
        modifier(StackChanges(navigator: navigator, changed: changed))
    }
}

private struct StackChanges: ViewModifier {

    // MARK: - Dependencies
    let navigator: Navigator?
    let changed: @MainActor () -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .onChange(of: navigator?.count) { changed() }
            .onChange(of: navigator?.presentingSheetOrCover as? AppDestination) { changed() }
    }
}

private struct CoveredByLaterScreens: ViewModifier {

    // MARK: - Dependencies
    let waitsForSheets: Bool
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
            .environment(\.isUnderSheet, isUnderSheet)
            .onAppear { depth = navigator.count }
    }

    /// The navigator tells a push at once. After a pop the screen counts as covered until the stack told its depth too:
    /// a screen that leaves once nothing covers it, because its item is gone, then does so only after the stack's
    /// change closed the screens of a lost space.
    private var isCovered: Bool {
        guard let stackDepth, stackDepth.stack == navigator.id, let depth else { return false }
        return max(stackDepth.count, navigator.count) > depth
    }

    /// As `isCovered`: a sheet counts from the moment it opens until the stack told that it is gone.
    private var isUnderSheet: Bool {
        guard waitsForSheets, let stackDepth, stackDepth.stack == navigator.id else { return false }
        return stackDepth.hasSheet || navigator.presentingSheetOrCover != nil
    }
}
