import CoreKit
import SwiftUI
import XCTest

@testable import Alldots

/// What the session gate shows as the session changes.
final class SessionGateTests: XCTestCase {

    // MARK: - Tests
    /// The sign-in screen clears up after the session that ended as it appears, so each sign-out needs a new one, also
    /// while the one before it still fades out.
    @MainActor
    func testEverySignOutGetsASignInScreenOfItsOwn() async throws {
        for signedInFor in [Duration.milliseconds(150), .milliseconds(800)] {
            let session = ScriptedSessionScreenModel(state: .signedOut)
            let seen = Seen()
            let window = try SceneWindow(closedAfter: self)
            defer { window.close() }
            try await window.show(gate(session, seen: seen))
            XCTAssertEqual(seen.signInScreens, 1)

            session.publish(.signedIn(SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example")))
            try await eventually { seen.apps == 1 }
            try await Task.sleep(for: signedInFor)
            session.publish(.signedOut)

            try await eventually { seen.signInScreens == 2 }
            XCTAssertEqual(seen.signInScreens, 2, "Signed in for \(signedInFor)")
        }
    }

    // MARK: - Helpers
    @MainActor
    private final class Seen {

        /// How many sign-in screens ran the task of their appearance.
        var signInScreens = 0
        var apps = 0
    }

    @MainActor
    private func gate(_ session: ScriptedSessionScreenModel, seen: Seen) -> some View {
        SessionGate(viewModel: SessionViewModel(model: session)) { _ in
            Text(verbatim: "Signed in").task { seen.apps += 1 }
        } signedOut: {
            Text(verbatim: "Signed out").task { seen.signInScreens += 1 }
        }
    }
}
