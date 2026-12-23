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
