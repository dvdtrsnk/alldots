import DesignSystem
import SwiftUI

/// The view of a destination, which follows what it shows to another tenant: the screen is exchanged for the same one
/// there once nothing typed in it waits to be sent. Until then the old screen goes on working, so that typed text is
/// never thrown away.
struct MovedDestination: View {

    // MARK: - Dependencies
    let destination: AppDestination
    let composition: AppComposition
    @ObservedObject private var moved: MovedScreens

    // MARK: - State
    /// How many moves were known when the screen opened.
    @State private var opened: Int
    /// Where the screen shown is, behind its current address while the screen is held.
    @State private var shown: AppDestination
    @StateObject private var hold = ScreenHold()

    // MARK: - Init
    init(_ destination: AppDestination, composition: AppComposition) {
        self.destination = destination
        self.composition = composition
        let moved = composition.navigation.moved
        _moved = ObservedObject(wrappedValue: moved)
        _opened = State(initialValue: moved.count)
        _shown = State(initialValue: destination)
    }

    // MARK: - Body
    var body: some View {
        AppScene.destinationContent(shown, composition: composition)
            .id(shown.screen)
            .environment(\.screenHold, hold)
            // Outside the identity of the screen: a screen remembers the depth of its stack when it appeared, and one
            // made anew under later screens would take their depth and count as uncovered.
            .sempSheetBubble(composition, enabled: destination.presentsAsSheet)
            .coveredByLaterScreens(waitsForSheets: shown.space != nil)
            .onChange(of: address, initial: true) { follow() }
            .onChange(of: hold.changes) { follow() }
    }

    // MARK: - Private
    private var address: AppDestination {
        moved.address(of: destination, openedAt: opened)
    }

    private func follow() {
        guard !hold.isHeld, shown != address else { return }
        shown = address
    }
}
