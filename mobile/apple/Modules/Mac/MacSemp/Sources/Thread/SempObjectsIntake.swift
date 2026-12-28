import CoreKit
import MacKit
import SwiftUI

/// Hands the objects that wait for the panel (`MacNavigator.showSemp(_:about:)`, a drop on the panel) to `take` while
/// this conversation is the page in front of it.
struct SempObjectsIntake: ViewModifier {

    // MARK: - Dependencies
    let isEnabled: Bool
    let take: (SempTarget) -> Void
    @Environment(\.macSempObjects)
    private var objects

    // MARK: - Body
    func body(content: Content) -> some View {
        content.background {
            if isEnabled, let objects {
                SempWaitingObjects(objects: objects) { objects.take().forEach(take) }
            }
        }
    }
}

/// Goes to the latest chat when objects arrive while the panel shows another page of Semp; the chat then takes them.
struct SempObjectsForwarding: ViewModifier {

    // MARK: - Dependencies
    @Environment(\.macSempObjects)
    private var objects
    @Environment(\.macPagePlacement)
    private var placement
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    func body(content: Content) -> some View {
        content.background {
            if placement == .panel, isActive, let objects {
                SempWaitingObjects(objects: objects) { navigator.open(.semp(.latest)) }
            }
        }
    }
}

/// Calls `arrived` whenever objects wait.
private struct SempWaitingObjects: View {

    @ObservedObject var objects: MacSempObjects
    let arrived: () -> Void

    var body: some View {
        Color.clear.onChange(of: objects.waiting, initial: true) { _, waiting in
            if !waiting.isEmpty { arrived() }
        }
    }
}
