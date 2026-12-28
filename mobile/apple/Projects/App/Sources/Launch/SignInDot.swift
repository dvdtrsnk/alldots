import DesignSystem
import SwiftUI

/// When someone signs in, turns the gold dot of the sign-in screen's wordmark into the dot of Semp's button in the tab
/// bar: it stays where the wordmark had it while the screens change, and goes to the button once the tab bar is there.
/// Under the launch cover the logo's own dot does that (`LaunchCover`). With reduced motion, and on a window whose tab
/// bar has no such button, the screens only change.
struct SignInDot: ViewModifier {

    // MARK: - Dependencies
    let dock: SempDock
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion
    @Environment(\.colorScheme)
    private var colorScheme
    /// Whether the launch cover, which is around this view, still stands for the app.
    @Environment(\.isLaunchDotOnItsWay)
    private var isCoverOnItsWay

    // MARK: - State
    @State private var shown = Shown()
    /// The dot of the wordmark from when the wordmark shows until its dot is in the button.
    @State private var wordmarkDot: CGRect?
    /// Where the dot is while it is drawn here.
    @State private var flight: Flight?
    @State private var bubbleSource = UUID()

    /// What the content shows of the two ends of the way.
    private struct Shown: Equatable {

        /// The dot of the wordmark, in global coordinates.
        var wordmarkDot: CGRect?
        var button = false
    }

    private struct Flight {

        var place: CGRect
        var isInButton = false
        /// Whether the button shows its own dot, over which this one fades out.
        var hasLanded = false
    }

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .transformEnvironment(\.isLaunchDotOnItsWay) { $0 = $0 || isDotAwaited }
            .onPreferenceChange(AppWordmarkDotKey.self) { dot in
                MainActor.assumeIsolated { shown.wordmarkDot = dot }
            }
            .onPreferenceChange(LandsLaunchDotKey.self) { shows in
                MainActor.assumeIsolated { shown.button = shows }
            }
            .overlay {
                if let flight {
                    LaunchDot(scale: 1, place: flight.place, isInButton: flight.isInButton)
                        .opacity(flight.hasLanded ? 0 : 1)
                        .animation(.easeInOut(duration: LaunchTimeline.landing), value: flight.hasLanded)
                        .environment(\.launchContentColorScheme, colorScheme)
                        .ignoresSafeArea()
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .onChange(of: isDotAwaited) { _, isAwaited in dock.setStepsAside(isAwaited, by: bubbleSource) }
            .onDisappear { dock.setStepsAside(false, by: bubbleSource) }
            .onChange(of: shown) { _, shown in
                // Signed in, the wordmark is on its way out and its dot is the one that was there before.
                if !shown.button { wordmarkDot = shown.wordmarkDot }
            }
            .task(id: shown.button) { await land() }
    }
}

// MARK: - Private
private extension SignInDot {

    /// Whether Semp's button, once it shows, waits for the dot.
    var isDotAwaited: Bool {
        wordmarkDot != nil && !reduceMotion && flight?.hasLanded != true
    }

    func land() async {
        guard shown.button, let start = wordmarkDot else { return }
        if !reduceMotion, !isCoverOnItsWay {
            flight = Flight(place: start)
            // The wait also lets the dot show over the wordmark's before it sets out.
            if let slot = await dock.settledSlot(), !Task.isCancelled {
                flight?.place = SempButtonIcon.dot(in: slot)
                flight?.isInButton = true
                // The app is being built meanwhile, which can delay the first frames of the way.
                try? await Task.sleep(for: .seconds(LaunchTimeline.flight + 0.05))
            }
            flight?.hasLanded = true
            try? await Task.sleep(for: .seconds(LaunchTimeline.landing))
        }
        flight = nil
        // Signed out again on the way, the dot is that of the wordmark that has come back.
        if !Task.isCancelled { wordmarkDot = nil }
    }
}
