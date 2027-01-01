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

    /// A sign-in that follows another one at once gets an app of its own, after what the one before left is cleared
    /// up; news of the same sign-in keeps the app.
    @MainActor
    func testTheNextSignInGetsAnAppOfItsOwnWithoutASignedOutStateBetween() async throws {
        let session = ScriptedSessionScreenModel(state: .signedIn(Self.user(signIn: "first")))
        let seen = Seen()
        let window = try SceneWindow(closedAfter: self)
        try await window.show(gate(session, seen: seen))
        XCTAssertEqual(seen.apps, 1)

        session.publish(.signedIn(Self.user(signIn: "first", role: "admin")))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(seen.apps, 1, "The same sign-in must keep its app")
        XCTAssertEqual(seen.cleared, [])

        session.publish(.signedIn(Self.user(signIn: "second")))
        try await eventually { seen.apps == 2 }
        XCTAssertEqual(seen.apps, 2)
        XCTAssertEqual(seen.cleared, ["first"])
        XCTAssertEqual(seen.signInScreens, 0)
    }

    // MARK: - Helpers
    private static func user(signIn: String, role: String = "member") -> SessionUser {
        SessionUser(email: "a@b.cz", role: role, serverUrl: "https://s.example", signIn: signIn)
    }

    @MainActor
    private final class Seen {

        /// How many sign-in screens ran the task of their appearance.
        var signInScreens = 0
        var apps = 0
        /// The sign-ins whose content was cleared up after.
        var cleared: [String?] = []
    }

    @MainActor
    private func gate(_ session: ScriptedSessionScreenModel, seen: Seen) -> some View {
        SessionGate(viewModel: SessionViewModel(model: session)) { _ in
            Text(verbatim: "Signed in").task { seen.apps += 1 }
        } signedOut: {
            Text(verbatim: "Signed out").task { seen.signInScreens += 1 }
        } clearUp: { ended in
            seen.cleared.append(ended)
        }
    }
}
