import DesignSystem
import SwiftUI

/// Takes the launch screen of the system over in a new window: it covers the window with the same picture
/// (`LaunchScreen.storyboard`, drawn from the same images at the same places), plays the launch animation on it and
/// uncovers the app. The app is built underneath meanwhile. The finished logo waits while the content asks for it with
/// `holdsLaunchCover(_:)`. The picture is light or dark as the device is, not as the app was set to be on this device:
/// the system draws the launch screen in the device's appearance, and the cover must not change it.
///
/// While it covers the window, the content takes no touch and is hidden from accessibility, and Semp's bubble, which is
/// in a window of its own above this one, steps aside.
struct LaunchCover: ViewModifier {

    // MARK: - Phase
    private enum Phase {

        case covering
        case leaving
        case gone
    }

    // MARK: - Dependencies
    let dock: SempDock
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion
    @Environment(\.colorScheme)
    private var contentColorScheme

    // MARK: - State
    @State private var phase = Phase.covering
    /// When the window appeared; until then the animation stands at its beginning, which is the launch screen.
    @State private var startedAt: Date?
    @State private var isLogoFinished = false
    @State private var isHeld = false
    @State private var bubbleSource = UUID()

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .onPreferenceChange(LaunchCoverHoldKey.self) { held in
                MainActor.assumeIsolated { isHeld = held }
            }
            .allowsHitTesting(phase != .covering)
            .accessibilityHidden(phase == .covering)
            .overlay {
                if phase != .gone { cover }
            }
            .onChange(of: phase, initial: true) { _, phase in
                dock.setStepsAside(phase != .gone, by: bubbleSource)
            }
            .onDisappear { dock.setStepsAside(false, by: bubbleSource) }
            .task { await playLogo() }
            .task(id: canLeave) { await leave() }
    }
}

// MARK: - Subviews
private extension LaunchCover {

    var cover: some View {
        ZStack {
            LaunchPaper()
                .opacity(phase == .covering ? 1 : 0)
                .animation(.easeInOut(duration: 0.42).delay(0.12), value: phase)
            TimelineView(.animation(paused: startedAt == nil)) { timeline in
                LaunchLogo(time: time(at: timeline.date), reducesMotion: reduceMotion)
            }
            .scaleEffect(leavesInPlace ? 1 : 0.96)
            .offset(y: leavesInPlace ? 0 : -6)
            .opacity(phase == .covering ? 1 : 0)
            .animation(.easeInOut(duration: 0.26), value: phase)
        }
        .ignoresSafeArea()
        .environment(\.colorScheme, launchColorScheme)
        .contentShape(Rectangle())
        .allowsHitTesting(phase == .covering)
        .accessibilityHidden(true)
    }

    /// The appearance of the device, which the launch screen was drawn in. The content's own one differs from it when
    /// the person chose light or dark in the app. macOS has no launch screen, so there it is the content's.
    var launchColorScheme: ColorScheme {
        #if os(iOS)
        let scene = UIApplication.shared.connectedScenes.lazy.compactMap { $0 as? UIWindowScene }.first
        // The scene itself takes over the appearance chosen in the app; its screen keeps the device's.
        return scene.flatMap { ColorScheme($0.screen.traitCollection.userInterfaceStyle) } ?? contentColorScheme
        #else
        return contentColorScheme
        #endif
    }

    /// Whether the logo is at its place and size: it draws back a little as it fades, except with reduced motion.
    var leavesInPlace: Bool {
        phase == .covering || reduceMotion
    }
}

// MARK: - Private
private extension LaunchCover {

    /// Whether the app may be uncovered. Once it is being uncovered, nothing holds the cover any more.
    var canLeave: Bool {
        phase != .covering || (isLogoFinished && !isHeld)
    }

    func time(at date: Date) -> Double {
        guard let startedAt else { return 0 }
        return max(date.timeIntervalSince(startedAt), 0)
    }

    func playLogo() async {
        guard startedAt == nil else { return }
        startedAt = .now
        let rest = reduceMotion ? LaunchTimeline.calmRest : LaunchTimeline.rest
        // A cancelled wait counts as finished too: content that goes away and comes back must not stay covered.
        try? await Task.sleep(for: .seconds(rest))
        isLogoFinished = true
    }

    func leave() async {
        guard canLeave, phase != .gone else { return }
        phase = .leaving
        try? await Task.sleep(for: .seconds(0.6))
        phase = .gone
    }
}

// MARK: - Paper
/// The paper of the launch storyboard: its two images, laid out as there.
private struct LaunchPaper: View {

    var body: some View {
        Image(decorative: "LaunchPaper")
            .resizable()
            .overlay {
                Image(decorative: "LaunchGrain")
                    .resizable(resizingMode: .tile)
                    .frame(width: Self.grainSide, height: Self.grainSide)
            }
    }

    /// Three tiles of the grain each way, centred, which is more than the longest side of an iPad's screen.
    private static let grainSide: CGFloat = 1_536
}

// MARK: - Hold
/// Whether anything in the content still has nothing to show.
private struct LaunchCoverHoldKey: PreferenceKey {

    static let defaultValue = false

    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = value || nextValue()
    }
}

// MARK: - View
extension View {

    /// Covers a new window with the launch animation on iOS. macOS has no launch screen to continue, so its windows
    /// open on their content.
    @ViewBuilder
    func launchCover(over dock: SempDock) -> some View {
        #if os(iOS)
        modifier(LaunchCover(dock: dock))
        #else
        self
        #endif
    }

    /// Keeps the finished launch animation over the window while `isHeld`, because this view has nothing to show yet.
    func holdsLaunchCover(_ isHeld: Bool) -> some View {
        preference(key: LaunchCoverHoldKey.self, value: isHeld)
    }
}
