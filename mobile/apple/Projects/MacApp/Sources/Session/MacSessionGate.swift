import CoreKit
import DesignSystem
import MacKit
import MacSettings
import MacShell
import SwiftUI

/// What a window shows for the session of this device: a wait while it is checked, the sign-in form when there is none,
/// a retry when the server cannot be reached, and the shell once someone is signed in.
struct MacSessionGate: View {

    // MARK: - Dependencies
    @ObservedObject private var session: ScreenStore<SessionState, SessionAction, Never>
    private let composition: MacAppComposition
    private let window: MacWindowModel

    // MARK: - Init
    init(composition: MacAppComposition, window: MacWindowModel) {
        session = composition.session
        self.composition = composition
        self.window = window
    }

    // MARK: - Body
    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(nsColor: .windowBackgroundColor))
            .modifier(PreviewFallbackNotice(support: composition.preview))
            .appAppearance()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacAppIdentifiers.sessionGate)
    }
}

// MARK: - Subviews
private extension MacSessionGate {

    @ViewBuilder var content: some View {
        switch session.state {
        case .restoring:
            MacStatusView(.loading)
        case .unreachable:
            MacStatusView(.failure(.unavailable) { session.send(.retry) })
        case .signedOut:
            MacLoginView(models: composition.models)
                .task { [composition] in await composition.preview.watch(models: composition.models) }
        case .signedIn(let user):
            MacShellView(window: window, pages: composition.pages).id(user.serverUrl + user.email)
        }
    }
}
