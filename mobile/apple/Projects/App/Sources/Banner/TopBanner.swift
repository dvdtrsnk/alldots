import DesignSystem
import SwiftUI

/// A banner above the tabs of a signed-in scene, the same in every state: the glass of the diary's and the calendar's
/// header with the divider that ends it, over the paper of the pages. It comes down from the top of the screen and goes
/// back up into it in one ease-in-out animation, and the screen below takes its place as it leaves and gives it back as
/// it comes. A swipe up drags it with the finger, one to one; released before half of its height it goes back, released
/// past half it goes the rest of the way and is dismissed, with the tap the folds of the diary give. Crossing the half
/// is marked by a soft tap, so the person feels where the line is.
///
/// `content` is kept while the banner leaves, so what the person sees go is what was there. `onGone` tells the owner
/// that nothing is shown any more; `onDismiss` that the person sent the banner away, once it is out of sight.
struct TopBanner<Content: View>: View {

    // MARK: - Dependencies
    let isPresented: Bool
    /// Whether a swipe up sends the banner away.
    let isSwipeable: Bool
    /// What the banner lies on where there is no paper under it: a page pushed onto a tab.
    let plain: AnyShapeStyle
    let onDismiss: () -> Void
    let onGone: () -> Void
    @ViewBuilder let content: (_ dismiss: @escaping () -> Void) -> Content

    // MARK: - State
    @State private var isActive = false
    /// How far the banner is lifted off the screen, from 0 (shown) to 1 (gone).
    @State private var lift = 1.0
    @State private var height = 0.0
    @State private var entersWhenMeasured = false
    @State private var pastHalf = false
    @State private var dismissals = 0
    /// Whether the owner wants the banner shown now. The completion of an animation holds the struct as it was when
    /// the animation began, so it reads this state, which is shared, instead of `isPresented`.
    @State private var wantsPresented = false
    /// Counts the departures; the completion of one that a later change replaced does nothing.
    @State private var departure = 0
    @Environment(\.bannerStyle)
    private var style

    /// The animation the banners of the scene come and go in.
    static var slide: Animation { .easeInOut(duration: 0.35) }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            if isActive { banner }
        }
        .onChange(of: isPresented, initial: true) { _, presented in
            wantsPresented = presented
            departure += 1
            if presented { present() } else { retire() }
        }
    }
}

// MARK: - Subviews
private extension TopBanner {

    var showsPaper: Bool { style?.showsPaper ?? true }

    @ViewBuilder var surface: some View {
        if showsPaper {
            BannerGlass()
        } else {
            Rectangle().fill(plain)
        }
    }

    var reach: Double { Lift.reach(height: height) }

    var banner: some View {
        content(dismiss)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: Double.self) { $0.size.height } action: { measured($0) }
            .background { surface.ignoresSafeArea(edges: .top) }
            .overlay(alignment: .bottom) {
                if showsPaper { Rectangle().fill(.separator).frame(height: 0.5).accessibilityHidden(true) }
            }
            .modifier(Lift(lift: lift, height: height))
            .gesture(swipe, isEnabled: isSwipeable)
            .foldFeedback(dismissals)
            .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.4), trigger: pastHalf)
    }

    var swipe: some Gesture {
        DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .onChanged { drag in
                let dragged = travelled(drag)
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { lift = dragged / reach }
                pastHalf = dragged >= height / 2
            }
            .onEnded { drag in
                if travelled(drag) >= height / 2 {
                    dismiss()
                } else {
                    pastHalf = false
                    withAnimation(.linear(duration: 0.2)) { lift = 0 }
                }
            }
    }

    func travelled(_ drag: DragGesture.Value) -> Double {
        max(0, min(-drag.translation.height, reach))
    }
}

// MARK: - Motion
private extension TopBanner {

    func measured(_ new: Double) {
        let first = height == 0
        if first || !isActive {
            height = new
        } else {
            withAnimation(Self.slide) { height = new }
        }
        if entersWhenMeasured, new > 0 {
            entersWhenMeasured = false
            withAnimation(Self.slide) { lift = 0 }
        }
    }

    func present() {
        if !isActive {
            lift = 1
            entersWhenMeasured = true
            isActive = true
            // The view may be kept from the banner that just left, and then it measures nothing new.
            if height > 0 { enterOnceShown() }
        } else if height > 0 {
            withAnimation(Self.slide) { lift = 0 }
        } else {
            entersWhenMeasured = true
        }
    }

    func enterOnceShown() {
        Task { @MainActor in
            await Task.yield()
            guard wantsPresented, entersWhenMeasured else { return }
            entersWhenMeasured = false
            withAnimation(Self.slide) { lift = 0 }
        }
    }

    func retire() {
        guard isActive else { return }
        entersWhenMeasured = false
        guard lift < 1 else { return finish() }
        let token = departure
        withAnimation(Self.slide, completionCriteria: .removed) {
            lift = 1
        } completion: {
            // The system may deliver the completion late, after the banner was asked for again.
            if token == departure, !wantsPresented { finish() }
        }
    }

    func finish() {
        isActive = false
        onGone()
    }

    /// Sends the banner away the way a swipe past half of it does, and tells the owner once it is out of sight.
    func dismiss() {
        dismissals += 1
        withAnimation(Self.slide, completionCriteria: .removed) {
            lift = 1
        } completion: {
            onDismiss()
        }
    }
}

// MARK: - Lift
/// How far a banner is lifted off the screen, from 0 (shown) to 1 (gone), as the layout and the picture. The layout
/// gives the screen below the space the banner leaves, and the banner, aligned to the bottom of that space, rises with
/// it, so its bottom edge is the top of the screen below for as long as it is in the layout; the rest of the way, the
/// height of the status bar its glass reaches under, it rises on its own. The banner fades as it rises and is gone
/// when it has left the space it took. Both are worked out from the animated `lift`, so that the animation moves them
/// together, which animating the offset and the height each would not.
private struct Lift: ViewModifier, @preconcurrency Animatable {

    var lift: Double
    var height: Double

    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(lift, height) }
        set {
            lift = newValue.first
            height = newValue.second
        }
    }

    static func reach(height: Double) -> Double { height + 120 }

    func body(content: Content) -> some View {
        let offset = lift * Self.reach(height: height)
        return content
            .offset(y: -max(0, offset - height))
            .frame(height: max(0, height - min(offset, height)), alignment: .bottom)
            // Gone by the time it has left the space it took, so that it never ends by vanishing from the status bar.
            .opacity(1 - min(1, offset / max(height, 1)))
    }
}

// MARK: - Glass
/// The slice of the header glass of the diary and the calendar at the banner's place on the screen. The paper hangs
/// from the top of the screen at its full height, as under those headers, and is cut to the banner; the thin material
/// lies over the paper itself (not over the window behind the banner, which would darken it in the light appearance)
/// and the blurred, more vivid, a little veiled paper over that.
private struct BannerGlass: View {

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .top) {
                paper(proxy.size)
                Rectangle().fill(.ultraThinMaterial)
                paper(proxy.size)
                    .blur(radius: 24, opaque: true)
                    .saturation(1.8)
                    .overlay(.background.opacity(0.12))
                    .opacity(0.85)
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .top)
            .clipped()
        }
        .accessibilityHidden(true)
    }

    /// The paper from the top of the screen, cut to the glass. Its offset is read from the live place of the glass on
    /// every frame, so the paper stays where the pages' own is while the banner is on its way in or out; read from the
    /// layout it would lag behind the motion and show the plain colour of the page, a white band.
    private func paper(_ size: CGSize) -> some View {
        PaperPattern(scrolled: 0)
            .containerRelativeFrame(.vertical)
            .visualEffect { content, proxy in content.offset(y: -proxy.frame(in: .global).minY) }
            .frame(height: size.height, alignment: .top)
            .clipped()
    }
}
