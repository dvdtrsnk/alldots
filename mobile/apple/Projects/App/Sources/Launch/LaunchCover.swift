import DesignSystem
import SwiftUI

/// Takes the launch screen of the system over in a new window: it covers the window with the same picture
/// (`LaunchScreen.storyboard`, with the same paper, grain and gold dot at the same places), plays the launch animation
/// on it and uncovers the app. The app is built underneath meanwhile. The finished logo waits while the content asks
/// for it with `holdsLaunchCover(_:)`. When the uncovered screen shows an `AppWordmark`, the logo turns into it: the
/// letters come out of it, and then it takes its place; otherwise, and with reduced motion, it fades out in the
/// middle. The picture is light or dark as the device is, not as the app was set to be on this device: the system
/// draws the launch screen in the device's appearance, and the cover must not change it.
///
/// While it covers the window, the content takes no touch and is hidden from accessibility, and Semp's bubble, which is
/// in a window of its own above this one, steps aside.
struct LaunchCover: ViewModifier {

    // MARK: - Phase
    private enum Phase {

        case covering
        /// The letters come out of the logo, for a screen with a wordmark.
        case spelling
        case leaving
        /// The logo is where the screen's own wordmark is, which shows from now on, and fades out over it.
        case landed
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
    /// Whether the content shows a wordmark of its own for the logo to turn into.
    @State private var showsWordmark = false
    @State private var bubbleSource = UUID()
    @Namespace private var logoSpace

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .environment(\.launchLogoLink, LaunchLogoLink(namespace: logoSpace, isLogoOnItsWay: isLogoOnItsWay))
            .onPreferenceChange(ShowsAppWordmarkKey.self) { shows in
                MainActor.assumeIsolated { showsWordmark = shows }
            }
            .onPreferenceChange(LaunchCoverHoldKey.self) { held in
                MainActor.assumeIsolated { isHeld = held }
            }
            .allowsHitTesting(!coversApp)
            .accessibilityHidden(coversApp)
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
                .opacity(coversApp ? 1 : 0)
                .animation(paperFade, value: phase)
            Color.clear
                .frame(width: LaunchDotGrid.logoSide, height: LaunchDotGrid.logoSide)
                .matchedGeometryEffect(id: LaunchLogoLink.Place.alone, in: logoSpace)
            AppWordmarkSpace(place: .spelled, width: Self.spelledWidth, namespace: logoSpace)
            logo
                .scaleEffect(fadesInPlace ? 1 : 0.96)
                .offset(y: fadesInPlace ? 0 : -6)
                .opacity(showsLogo ? 1 : 0)
                .animation(.easeInOut(duration: turnsIntoWordmark ? Self.landing : 0.26), value: phase)
        }
        .ignoresSafeArea()
        .environment(\.colorScheme, launchColorScheme)
        .contentShape(Rectangle())
        .allowsHitTesting(coversApp)
        .accessibilityHidden(true)
    }

    /// The logo in the square it is matched to (`logoPlace`). Its dots and its letters reach far out of that square.
    var logo: some View {
        Color.clear
            .overlay {
                GeometryReader { proxy in
                    if turnsIntoWordmark {
                        AppWordmarkLetters(iconSide: proxy.size.width, progress: phase == .covering ? 0 : 1)
                    }
                    TimelineView(.animation(paused: startedAt == nil)) { timeline in
                        LaunchLogo(time: time(at: timeline.date), reducesMotion: reduceMotion)
                    }
                    .frame(width: Self.logoFrame, height: Self.logoFrame)
                    .scaleEffect(proxy.size.width / LaunchDotGrid.logoSide)
                    .position(x: proxy.size.width / 2, y: proxy.size.height / 2)
                }
            }
            .matchedGeometryEffect(
                id: logoPlace,
                in: logoSpace,
                isSource: false
            )
            .animation(.timingCurve(0.45, 0, 0.1, 1, duration: Self.flight), value: phase)
    }

    /// The square the logo is matched to.
    var logoPlace: LaunchLogoLink.Place {
        guard turnsIntoWordmark else { return .alone }
        switch phase {
        case .covering: return .alone
        case .spelling: return .spelled
        case .leaving, .landed, .gone: return .wordmark
        }
    }

    /// Whether the logo shows: until the app is uncovered, or until it has reached the wordmark it turns into.
    var showsLogo: Bool {
        coversApp || (phase == .leaving && turnsIntoWordmark)
    }

    /// The screen comes out later under a logo on its way to the wordmark, which is then nearly there.
    var paperFade: Animation {
        turnsIntoWordmark ? .easeInOut(duration: 0.3).delay(0.25) : .easeInOut(duration: 0.42).delay(0.12)
    }

    /// The width of the wordmark in the middle of the window.
    static let spelledWidth: CGFloat = 300
    /// Room for the logo with all the dots around it.
    static let logoFrame: CGFloat = 480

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

    /// Whether the logo keeps its place and size as it fades: a logo without a wordmark to turn into draws back a
    /// little, except with reduced motion.
    var fadesInPlace: Bool {
        phase == .covering || reduceMotion || turnsIntoWordmark
    }
}

// MARK: - Private
private extension LaunchCover {

    /// Whether nothing of the app shows yet.
    var coversApp: Bool {
        phase == .covering || phase == .spelling
    }

    /// Whether the app may be uncovered. Once it is being uncovered, nothing holds the cover any more.
    var canLeave: Bool {
        phase != .covering || (isLogoFinished && !isHeld)
    }

    /// Whether the logo turns into the wordmark of the screen, which reduced motion does without.
    var turnsIntoWordmark: Bool {
        showsWordmark && !reduceMotion
    }

    /// Whether the logo stands for the wordmark, which stays invisible meanwhile.
    var isLogoOnItsWay: Bool {
        !reduceMotion && (coversApp || phase == .leaving)
    }

    /// How long the logo is on its way from one place to the next, how long the finished wordmark stands in the middle
    /// of the window, and how long the logo takes to fade out over the screen's wordmark.
    static let flight = 0.55
    static let reading = 0.15
    static let landing = 0.15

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
        if phase == .covering, turnsIntoWordmark {
            phase = .spelling
            try? await Task.sleep(for: .seconds(Self.flight + Self.reading))
        }
        if coversApp {
            phase = .leaving
            try? await Task.sleep(for: .seconds(Self.flight))
        }
        phase = .landed
        try? await Task.sleep(for: .seconds(Self.landing))
        phase = .gone
    }
}

// MARK: - Paper
/// The paper of the launch storyboard, laid out as there, under the grain that the sign-in screen has too. The
/// storyboard shows the same grain from images: `LaunchGrain` in tiles, and over it `LaunchPaperVeil`, the paper once
/// more, which covers the grain up towards the bottom.
struct LaunchPaper: View {

    var body: some View {
        Image(decorative: "LaunchPaper")
            .resizable()
            .overlay { PaperGrain() }
    }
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
