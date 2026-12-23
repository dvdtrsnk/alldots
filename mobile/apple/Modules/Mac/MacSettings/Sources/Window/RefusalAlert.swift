import CoreKit
import MacKit
import SwiftUI

typealias SyncStatusStore = ScreenStore<SyncStatusState, SyncStatusAction, Never>

/// The refusals the Settings window has told, shared by its alerts so that a sheet and the page under it do not tell
/// the same one.
@MainActor
final class ToldRefusals: ObservableObject {

    private var told: Set<String>?

    /// The refusal of `status` to tell now, the newest one not told yet, with which the others count as told too.
    /// What the first status that was read holds was refused before the window opened.
    func next(in status: SyncStatusState) -> RefusedChange? {
        guard status.isKnown else { return nil }
        let refused = status.refused
        let ids = Set(refused.map(\.id))
        defer { told = ids }
        guard let told else { return nil }
        return refused.last { !told.contains($0.id) }
    }

    /// Whether a change was refused since the list was `old`; not when the person only retried or discarded some.
    static func hasNew(in new: [RefusedChange], after old: [RefusedChange]) -> Bool {
        new.contains { change in !old.contains { $0.id == change.id } }
    }
}

/// Tells that the server refused a change the device had shown as made. Only a window in front tells it; a refusal that
/// comes while another one is in front waits until this one is, and is not told when the person has retried or
/// discarded the change by then. A window is not in front under its sheet, so a sheet that makes changes has its own.
struct RefusalAlert: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var sync: SyncStatusStore
    let told: ToldRefusals
    @Environment(\.controlActiveState)
    private var activeState
    @State private var refused: Failed?

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .onChange(of: sync.state.refused) { tell() }
            .onChange(of: sync.state.isKnown) { tell() }
            .onChange(of: activeState, initial: true) { tell() }
            .settingsFailure("notifications.failed", refused) { refused = nil }
    }

    private func tell() {
        guard activeState == .key, let change = told.next(in: sync.state) else { return }
        refused = Failed(kind: change.reason)
    }
}
