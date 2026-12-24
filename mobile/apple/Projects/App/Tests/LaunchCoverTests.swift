import CoreKit
import DesignSystem
import SwiftUI
import XCTest

@testable import Alldots

/// How long the launch cover stays over a window, read from Semp's bubble, which steps aside for as long as it does.
/// The modifier is applied directly, because `launchCover(over:)` covers nothing on macOS.
final class LaunchCoverTests: XCTestCase {

    // MARK: - Tests
    /// The finished logo waits while the stored session is checked, and the app is uncovered once that is settled.
    @MainActor
    func testTheCoverWaitsForTheSessionAndThenGoes() async throws {
        let dock = SempDock()
        let session = ScriptedSessionScreenModel(state: .restoring)
        let window = try SceneWindow()
        defer { window.close() }
        try await window.show(gate(session).modifier(LaunchCover(dock: dock)))
        XCTAssertTrue(dock.stepsAside, "The bubble must step aside for the cover")

        // Longer than the logo takes and the cover needs to go.
        try await Task.sleep(for: .seconds(LaunchTimeline.rest + 1.5))
        XCTAssertTrue(dock.stepsAside, "The cover must stay while the session is being restored")

        session.publish(.signedOut)
        try await eventually { !dock.stepsAside }
        XCTAssertFalse(dock.stepsAside, "The cover must go once the session is settled")
    }

    /// With a session that is settled at once, the cover stays for the logo and goes by itself.
    @MainActor
    func testTheCoverGoesAfterTheLogoWhenNothingHoldsIt() async throws {
        let dock = SempDock()
        let session = ScriptedSessionScreenModel(state: .signedOut)
        let window = try SceneWindow()
        defer { window.close() }
        try await window.show(gate(session).modifier(LaunchCover(dock: dock)))
        XCTAssertTrue(dock.stepsAside, "The logo must be shown before the cover goes")

        try await eventually { !dock.stepsAside }
        XCTAssertFalse(dock.stepsAside, "The cover must go after the logo")
    }

    /// The logo turns into a screen's own wordmark, which stays invisible until the logo has reached it and shows
    /// before the cover is gone.
    @MainActor
    func testTheWordmarkOfTheScreenShowsOnceTheLogoHasReachedIt() async throws {
        let dock = SempDock()
        let content = WordmarkProbe()
        let window = try SceneWindow()
        defer { window.close() }
        let start = ContinuousClock.now
        try await window.show(content.modifier(LaunchCover(dock: dock)))
        XCTAssertEqual(content.seen.awaited, [true], "The wordmark must wait for the logo")

        try await eventually { !dock.stepsAside }
        XCTAssertEqual(content.seen.awaited, [true, false], "The wordmark must show once the logo is there")
        // A logo that only fades out, or a wordmark that shows as the logo sets out, is earlier than this. A slow
        // machine is only ever later.
        let way = LaunchTimeline.rest + LaunchTimeline.flight + LaunchTimeline.reading + LaunchTimeline.flight
        let shownAt = try XCTUnwrap(content.seen.shownAt)
        XCTAssertGreaterThanOrEqual(shownAt - start, .seconds(way), "The logo must go all its way to the wordmark")
    }

    /// Semp's button is empty until the gold dot of the logo has reached it, also when the tab bar is there only after
    /// the logo is finished.
    @MainActor
    func testTheDotOfSempsButtonShowsOnceTheGoldDotHasReachedIt() async throws {
        for delay in [0, LaunchTimeline.rest + 0.2] {
            let dock = SempDock()
            let content = SempButtonProbe()
            let window = try SceneWindow()
            defer { window.close() }
            let start = ContinuousClock.now
            let layout = Task {
                try await Task.sleep(for: .seconds(delay))
                Self.layOutTabBar(of: dock)
            }
            try await window.show(content.landsLaunchDot(true).modifier(LaunchCover(dock: dock)))
            XCTAssertEqual(content.seen.awaited, [true], "The button must wait for the dot")

            try await eventually { !dock.stepsAside }
            try await layout.value
            XCTAssertEqual(content.seen.awaited, [true, false], "The dot must show once the gold one is there")
            // A dot that shows as the gold one sets out is earlier than this. A slow machine is only ever later.
            let way = max(LaunchTimeline.rest, delay) + LaunchTimeline.flight
            let shownAt = try XCTUnwrap(content.seen.shownAt)
            XCTAssertGreaterThanOrEqual(shownAt - start, .seconds(way), "The dot must go all its way to the button")
        }
    }

    /// A tab bar that never shows the button does not keep the cover over the app.
    @MainActor
    func testTheCoverGoesWithoutSempsButton() async throws {
        let dock = SempDock()
        let content = SempButtonProbe()
        let window = try SceneWindow()
        defer { window.close() }
        try await window.show(content.landsLaunchDot(true).modifier(LaunchCover(dock: dock)))
        XCTAssertTrue(dock.stepsAside)

        try await eventually { !dock.stepsAside }
        XCTAssertFalse(dock.stepsAside, "The cover must go")
        XCTAssertEqual(content.seen.awaited, [true, false], "The button must not stay empty")
    }

    // MARK: - Signing in
    /// When someone signs in, Semp's button waits for the dot of the sign-in screen's wordmark, and the bubble over it
    /// steps aside as long; also when the sign-in screen came after the app, as on signing out.
    @MainActor
    func testTheDotOfTheWordmarkGoesToSempsButtonOnSigningIn() async throws {
        for wasSignedIn in [false, true] {
            let dock = SempDock()
            let session = ScriptedSessionScreenModel(state: wasSignedIn ? .signedIn(Self.user) : .signedOut)
            let button = SempButtonProbe()
            let window = try SceneWindow()
            defer { window.close() }
            try await window.show(signIn(session, button: button).modifier(SignInDot(dock: dock)))
            session.publish(.signedOut)
            try await eventually { dock.stepsAside }
            XCTAssertTrue(dock.stepsAside, "The bubble must not show before the dot")
            button.seen.awaited = []
            button.seen.shownAt = nil

            let start = ContinuousClock.now
            Self.layOutTabBar(of: dock)
            session.publish(.signedIn(Self.user))
            try await eventually { button.seen.shownAt != nil }

            XCTAssertEqual(button.seen.awaited, [true, false], "The button must be empty until the dot is there")
            let shownAt = try XCTUnwrap(button.seen.shownAt)
            XCTAssertGreaterThanOrEqual(shownAt - start, .seconds(LaunchTimeline.flight), "The dot must go all its way")
            try await eventually { !dock.stepsAside }
            XCTAssertFalse(dock.stepsAside)
        }
    }

    /// Signing out while the dot is on its way leaves the wordmark's dot ready for the next sign-in.
    @MainActor
    func testTheDotGoesAgainAfterSigningOutOnItsWay() async throws {
        let dock = SempDock()
        let session = ScriptedSessionScreenModel(state: .signedOut)
        let button = SempButtonProbe()
        let window = try SceneWindow()
        defer { window.close() }
        try await window.show(signIn(session, button: button).modifier(SignInDot(dock: dock)))
        Self.layOutTabBar(of: dock)
        session.publish(.signedIn(Self.user))
        try await eventually { !button.seen.awaited.isEmpty }
        session.publish(.signedOut)
        // Longer than the way the dot would have had left.
        try await Task.sleep(for: .seconds(LaunchTimeline.flight + LaunchTimeline.landing))
        XCTAssertTrue(dock.stepsAside, "The bubble must wait for the dot of the next sign-in")
        button.seen.awaited = []

        session.publish(.signedIn(Self.user))
        try await eventually { !dock.stepsAside }
        XCTAssertEqual(button.seen.awaited, [true, false], "The button must be empty until the dot is there")
    }

    /// A session that was there from the start has no wordmark whose dot could go anywhere.
    @MainActor
    func testSempsButtonWaitsForNothingWithoutASignInScreen() async throws {
        let dock = SempDock()
        let button = SempButtonProbe()
        let window = try SceneWindow()
        defer { window.close() }
        let session = ScriptedSessionScreenModel(state: .signedIn(Self.user))
        try await window.show(signIn(session, button: button).modifier(SignInDot(dock: dock)))

        XCTAssertEqual(button.seen.awaited, [false])
        XCTAssertFalse(dock.stepsAside)
    }

    #if os(iOS)
    /// The cover is light or dark as the device is, which the launch screen before it was, whatever the app is set to.
    @MainActor
    func testTheCoverHasTheAppearanceOfTheDeviceAndNotOfTheApp() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let isDeviceDark = scene.screen.traitCollection.userInterfaceStyle == .dark
        for appScheme in [ColorScheme.light, .dark] {
            let window = try SceneWindow()
            defer { window.close() }
            let content = SchemeProbe()
            try await window.show(content.modifier(LaunchCover(dock: SempDock())).preferredColorScheme(appScheme))
            XCTAssertEqual(content.seen.scheme, appScheme, "The app must be in the appearance it is set to")

            let isCoverDark = try window.brightness() < 0.5
            XCTAssertEqual(isCoverDark, isDeviceDark, "The cover over an app set to \(appScheme)")
        }
    }
    #endif

    // MARK: - Helpers
    private static let slot = CGRect(x: 319, y: 791, width: 62, height: 62)
    private static let user = SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example")

    /// Reads a tab bar with Semp's button until its place is settled, as the probe does.
    @MainActor
    private static func layOutTabBar(of dock: SempDock) {
        for _ in 0..<3 { dock.read(SempDockReading(slot: slot, slotOnTop: true, alertShown: false)) }
    }

    /// The gate with a sign-in screen that has the wordmark, and an app that has Semp's button.
    @MainActor
    private func signIn(_ session: ScriptedSessionScreenModel, button: SempButtonProbe) -> some View {
        SessionGate(viewModel: SessionViewModel(model: session)) { _ in
            button.landsLaunchDot(true)
        } signedOut: {
            AppWordmark()
        }
    }

    @MainActor
    private func gate(_ session: ScriptedSessionScreenModel) -> some View {
        SessionGate(viewModel: SessionViewModel(model: session)) { _ in
            Text(verbatim: "Signed in")
        } signedOut: {
            Text(verbatim: "Signed out")
        }
    }
}

/// A screen with the wordmark that tells whether it waits for the logo.
private struct WordmarkProbe: View {

    @MainActor
    final class Seen {

        var awaited: [Bool] = []
        /// When the wordmark stopped waiting.
        var shownAt: ContinuousClock.Instant?
    }

    let seen = Seen()
    @Environment(\.launchLogoLink)
    private var link

    var body: some View {
        AppWordmark().onChange(of: link?.isLogoOnItsWay, initial: true) { _, isOnItsWay in
            seen.awaited.append(isOnItsWay ?? false)
            if isOnItsWay == false { seen.shownAt = .now }
        }
    }
}

/// Content that tells whether Semp's button waits for the gold dot.
private struct SempButtonProbe: View {

    @MainActor
    final class Seen {

        var awaited: [Bool] = []
        /// When the button stopped waiting.
        var shownAt: ContinuousClock.Instant?
    }

    let seen = Seen()
    @Environment(\.isLaunchDotOnItsWay)
    private var isDotOnItsWay

    var body: some View {
        Color.clear.onChange(of: isDotOnItsWay, initial: true) { _, isOnItsWay in
            seen.awaited.append(isOnItsWay)
            if !isOnItsWay { seen.shownAt = .now }
        }
    }
}

#if os(iOS)
/// Content that tells which appearance it is shown in.
private struct SchemeProbe: View {

    @MainActor
    final class Seen {

        var scheme: ColorScheme?
    }

    let seen = Seen()
    @Environment(\.colorScheme)
    private var colorScheme

    var body: some View {
        Color.clear.onChange(of: colorScheme, initial: true) { _, scheme in seen.scheme = scheme }
    }
}
#endif
