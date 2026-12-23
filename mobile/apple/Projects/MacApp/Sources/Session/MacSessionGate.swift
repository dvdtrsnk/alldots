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
    @ObservedObject private var composition: MacAppComposition
    @ObservedObject private var content: MacWindowContent

    // MARK: - Init
    init(composition: MacAppComposition, content: MacWindowContent) {
        session = composition.session
        self.composition = composition
        self.content = content
    }

    // MARK: - Body
    var body: some View {
        page
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(MacColors.page)
            .modifier(PreviewFallbackNotice(support: composition.preview))
            .sheet(item: $content.passwordReset) { link in
                MacPasswordResetView(
                    models: composition.models, serverUrl: MacAppComposition.resetServer(of: link), token: link.token
                )
                .id(link.id)
            }
            .tint(Theme.Colors.appAccent)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacAppIdentifiers.sessionGate)
    }
}

// MARK: - Subviews
private extension MacSessionGate {

    @ViewBuilder var page: some View {
        if let shell = composition.shell, let window = content.model {
            MacShellView(window: window, shell: shell).id(ObjectIdentifier(window))
        } else {
            switch session.state {
            case .restoring, .signedIn:
                MacStatusView(.loading)
            case .unreachable:
                MacStatusView(.failure(.unavailable) { session.send(.retry) })
            case .signedOut:
                MacLoginView(models: composition.models)
                    .environment(\.screenModels, composition.models)
                    .task { [composition] in await composition.preview.watch(models: composition.models) }
            }
        }
    }
}
