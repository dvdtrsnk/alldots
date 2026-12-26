import CoreKit
import ItemMoves
import MacKit
import SwiftUI

/// What a window tells about shared projects: the question before a move to another tenant, and the projects it showed
/// that the person lost.
struct MacSharedProjectAlerts: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject var projects: ScreenStore<CollectionState, CollectionAction, CollectionEffect>

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            // Of two alerts on one view SwiftUI shows one, so this one hangs on a view of its own. An alert over a
            // sheet is dropped, so it waits for the sharing sheet to close.
            .background { MacFocusKeeper(isCovered: window.isCovered).modifier(lost) }
            .itemMoveQuestion(
                projects.state.move,
                isReady: shell.movingWindow === window && window.lostNotice == nil && window.sharing == nil,
                confirm: { projects.send(.confirmMove) },
                dismiss: { projects.send(.dismissMove) }
            )
    }

    private var lost: MacLostAlert {
        MacLostAlert(notice: window.lostNotice, isReady: window.sharing == nil, dismiss: { window.lostNotice = nil })
    }
}

/// The sentence about the projects the window showed that the person lost.
private struct MacLostAlert: ViewModifier {

    // MARK: - Dependencies
    let notice: MacLostNotice?
    let isReady: Bool
    let dismiss: @MainActor () -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(
            Text(verbatim: notice?.title ?? ""),
            // SwiftUI sets this to `false` also when it takes the alert down itself, so only the button dismisses.
            isPresented: Binding(get: { isReady && notice != nil }, set: { _ in }),
            presenting: notice
        ) { _ in
            Button(action: dismiss) { Text("common.ok", bundle: .module) }
                .accessibilityIdentifier(MacShellIdentifiers.lostOk)
        } message: { notice in
            Text(verbatim: notice.message)
        }
    }
}
