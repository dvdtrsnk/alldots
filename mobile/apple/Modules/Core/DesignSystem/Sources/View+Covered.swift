import SwiftUI

// MARK: - Environment
extension EnvironmentValues {

    /// Whether another screen of its navigation stack covers the screen. The app sets it for the screens of its
    /// stacks, and for the Podrobnosti of an event while something is shown over the other page of the event's sheet; a
    /// screen shown anywhere else is never covered.
    @Entry public var isCovered = false

    /// Whether a sheet is over the navigation stack of the screen, which stays visible behind it and goes on
    /// observing, but must not leave before the sheet does. The app sets it for the screens of a shared space.
    @Entry public var isUnderSheet = false
}

// MARK: - Observation
extension View {

    /// Runs `observe` while no other screen covers this one, and dismisses the screen once `leaves` holds, nothing
    /// covers it and it is not under a sheet it has to wait for (`isUnderSheet`), so a screen asked to leave while it
    /// is covered leaves when it is revealed. A covered screen is not told that it is gone on every platform (macOS
    /// keeps it on screen), and one that went on observing would act on what it takes while the screen above it is the
    /// one the person sees.
    public func observing(leavingWhen leaves: Bool, _ observe: @escaping @MainActor () async -> Void) -> some View {
        modifier(CoverAwareObservation(leaves: leaves, observe: observe))
    }
}

private struct CoverAwareObservation: ViewModifier {

    // MARK: - Dependencies
    let leaves: Bool
    let observe: @MainActor () async -> Void
    @Environment(\.isCovered)
    private var isCovered
    @Environment(\.isUnderSheet)
    private var isUnderSheet
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .task(id: isCovered) { if !isCovered { await observe() } }
            .onChange(of: leaves && !isCovered && !isUnderSheet, initial: true) { _, leaving in
                if leaving { dismiss() }
            }
    }
}
