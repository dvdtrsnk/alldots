import CoreKit
import DesignSystem
import SwiftUI

/// Decides what a scene shows from the session of this device: a wait while the stored session is checked, the
/// sign-in form when there is none, a retry when the server cannot be reached, and the app once someone is signed in,
/// which it hands to the app's content.
struct SessionGate<SignedIn: View, SignedOut: View>: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SessionViewModel
    private let signedIn: (SessionUser) -> SignedIn
    private let signedOut: () -> SignedOut

    // MARK: - State
    /// How many times someone signed in, which gives each sign-out a sign-in screen of its own: SwiftUI would bring
    /// back the one still fading out, without the tasks that clear up after the session that ended.
    @State private var signIns = 0

    // MARK: - Init
    /// `viewModel` runs once per gate, when SwiftUI creates the state object.
    init(
        viewModel: @autoclosure @escaping () -> SessionViewModel,
        @ViewBuilder signedIn: @escaping (SessionUser) -> SignedIn,
        @ViewBuilder signedOut: @escaping () -> SignedOut
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.signedIn = signedIn
        self.signedOut = signedOut
    }

    // MARK: - Body
    var body: some View {
        // A stack keeps the screen that goes and the one that comes in place while they fade into each other.
        ZStack { content }
            // Only into the app: signing out clears up after the tabs, which must be gone by then.
            .animation(isSignedIn ? .easeInOut(duration: 0.35) : nil, value: isSignedIn)
            .onChange(of: isSignedIn) { _, isSignedIn in
                if isSignedIn { signIns += 1 }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(AppIdentifiers.sessionGate)
            .holdsLaunchCover(viewModel.state == .restoring)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension SessionGate {

    var isSignedIn: Bool {
        if case .signedIn = viewModel.state { return true }
        return false
    }

    @ViewBuilder var content: some View {
        switch viewModel.state {
        case .restoring:
            StatusView(.loading)
        case .unreachable:
            StatusView(.failure(message: Text("session.unreachable"), retry: { viewModel.retry() }))
        case .signedOut:
            signedOut().id(signIns)
        case .signedIn(let user):
            signedIn(user)
        }
    }
}

// MARK: - Preview
#Preview("Restoring") {
    SessionGate(viewModel: SessionViewModel(model: ScriptedSessionScreenModel(state: .restoring))) { _ in
        Text(verbatim: "Signed in")
    } signedOut: {
        Text(verbatim: "Signed out")
    }
}
