import CoreKit
import MacKit
import SwiftUI

typealias SyncStatusStore = ScreenStore<SyncStatusState, SyncStatusAction, Never>

/// Tells that the server refused a change the device had shown as made. Only the window in front tells it: a change
/// made in a main window is told there. A window is not in front under its sheet, so a sheet that makes changes has
/// its own.
struct RefusalAlert: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var sync: SyncStatusStore
    @Environment(\.controlActiveState)
    private var activeState
    @State private var refused: Failed?

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .onChange(of: sync.state.refused) { old, new in
                guard activeState == .key, let change = Self.newRefusal(in: new, after: old) else { return }
                refused = Failed(kind: change.reason)
            }
            .settingsFailure("notifications.failed", refused) { refused = nil }
    }

    /// The change that was refused since the list was `old`; nil when the person only retried or discarded some.
    static func newRefusal(in new: [RefusedChange], after old: [RefusedChange]) -> RefusedChange? {
        new.last { change in !old.contains { $0.id == change.id } }
    }
}
