import CoreKit
import DesignSystem
import SwiftUI

/// Decides what a scene shows from the session of this device: a wait while the stored session is checked, the
/// sign-in form when there is none, a retry when the server cannot be reached, and the app once someone is signed in,
/// which it hands to the app's content.
///
/// The app's content belongs to one sign-in. When the state goes from one to another, also of the same person and
/// without a signed-out state between them, the content of the first is gone and `clearUp` has begun before that of the
/// next is made.
struct SessionGate<SignedIn: View, SignedOut: View>: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SessionViewModel
    private let signedIn: (SessionUser) -> SignedIn
    private let signedOut: () -> SignedOut
    private let clearUp: @MainActor (_ ended: String?) async -> Void

    // MARK: - State
    /// The sign-in whose content was shown last, until what it left is cleared up.
    @State private var shown: String?
    /// How many times someone signed in, which gives each sign-out a sign-in screen of its own: SwiftUI would bring
    /// back the one still fading out, without the tasks that clear up after the session that ended.
    @State private var signIns = 0

    // MARK: - Init
    /// `viewModel` runs once per gate, when SwiftUI creates the state object. `clearUp` removes what the content of an
    /// ended session leaves behind and is given the name of its sign-in. It runs once that content is gone, and with
    /// nil when the gate shows the sign-in form without having shown any. The next content waits for it only up to its
    /// first suspension.
    init(
        viewModel: @autoclosure @escaping () -> SessionViewModel,
        @ViewBuilder signedIn: @escaping (SessionUser) -> SignedIn,
        @ViewBuilder signedOut: @escaping () -> SignedOut,
        clearUp: @escaping @MainActor (_ ended: String?) async -> Void
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.signedIn = signedIn
        self.signedOut = signedOut
        self.clearUp = clearUp
    }

    // MARK: - Body
    var body: some View {
        // A stack keeps the screen that goes and the one that comes in place while they fade into each other.
        ZStack { content }
            // Only into the app: signing out clears up after the tabs, which must be gone by then.
            .animation(showsApp ? .easeInOut(duration: 0.35) : nil, value: showsApp)
            .onChange(of: showsApp) { _, showsApp in
                if showsApp { signIns += 1 }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(AppIdentifiers.sessionGate)
            .holdsLaunchCover(viewModel.state == .restoring)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension SessionGate {

    var showsApp: Bool {
        if case .signedIn(let user) = viewModel.state { return !waits(user) }
        return false
    }

    /// Whether the content of another sign-in than `user`'s was shown last and is not cleared up yet.
    func waits(_ user: SessionUser) -> Bool {
        shown != nil && shown != user.signIn
    }

    /// The wait goes on once this suspends or ends: the next content is made in a later update of the view.
    func endShown() async {
        let ended = shown
        shown = nil
        await clearUp(ended)
    }

    @ViewBuilder var content: some View {
        switch viewModel.state {
        case .restoring:
            StatusView(.loading)
        case .unreachable:
            StatusView(.failure(message: Text("session.unreachable"), retry: { viewModel.retry() }))
        case .signedOut:
            signedOut()
                .task {
                    // A screen that is gone already leaves it to the wait before the next content.
                    if !Task.isCancelled { await endShown() }
                }
                .id(signIns)
        case .signedIn(let user):
            if waits(user) {
                StatusView(.loading)
                    .task { if waits(user) { await endShown() } }
            } else {
                signedIn(user)
                    .onAppear { shown = user.signIn }
                    .id(user.signIn)
            }
        }
    }
}

// MARK: - Preview
#Preview("Restoring") {
    SessionGate(viewModel: SessionViewModel(model: ScriptedSessionScreenModel(state: .restoring))) { _ in
        Text(verbatim: "Signed in")
    } signedOut: {
        Text(verbatim: "Signed out")
    } clearUp: { _ in }
}
