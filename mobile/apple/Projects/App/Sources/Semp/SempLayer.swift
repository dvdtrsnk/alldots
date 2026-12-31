#if os(iOS)
import CoreGraphics
import SempFeature
import SwiftUI

/// Where the layer of the bubble takes touches: the bubble's circle while it can be touched, everything while the
/// chat is open over it, nothing else. The window that holds the layer lets every other touch through to the scene.
@MainActor
final class SempLayerHitRegion {

    // MARK: - Properties
    /// The bubble's frame in global coordinates.
    var bubble = CGRect.null
    /// Whether the bubble can be touched, which it cannot while it steps aside.
    var bubbleShown = false
    var chatShown = false
    /// The frame of the bar over a page with a reply's changes, in global coordinates; null while there is none.
    var changesBar = CGRect.null

    // MARK: - Methods
    func takes(_ point: CGPoint) -> Bool {
        chatShown || (bubbleShown && bubble.contains(point)) || changesBar.contains(point)
    }
}

/// The bubble of a scene over all of its presentations on iOS, docked in Semp's button of the tab bar or floating, as
/// `dock` says, and the chat it opens, zooming out of the bubble and back into it.
struct SempLayer: View {

    // MARK: - Dependencies
    let composition: AppComposition
    @ObservedObject var presenter: SempChatPresenter
    @ObservedObject var dock: SempDock
    let hitRegion: SempLayerHitRegion

    // MARK: - Properties
    @Namespace private var zoom
    @State private var isKeyboardShown = false
    /// The bubble's frame in global coordinates, where the chat zooms out of and back into.
    @State private var bubbleFrame = CGRect.zero
    /// Set from the chat's opening until its closing animation ended.
    @State private var isChatOnScreen = false
    /// The frame of the bar of changes in global coordinates, empty while no page shows changes.
    @State private var changesBarFrame = CGRect.zero
    /// The item whose page is in front.
    @State private var frontItem: String?

    // MARK: - Body
    var body: some View {
        // Set in the same update that presents the chat, so that the zoom finds its source drawn.
        let chatOnScreen = presenter.isPresented || isChatOnScreen
        // While the chat is on screen, `zoomSource` stands in for the bubble.
        let away = dock.stepsAside || dock.isGuarded || isKeyboardShown || dock.state == .hidden
            || chatOnScreen
        SempScreenFactory.bubble(
            makeModel: { composition.models.makeSempBubble() },
            router: composition.sempRouter,
            registry: composition.dropTargets,
            dock: dock.state.dock,
            isInFront: dock.isSceneActive && !presenter.isPresented,
            open: { presenter.present(.latest) },
            reportFrame: { frame in
                hitRegion.bubble = frame
                bubbleFrame = frame
            }
        )
        .opacity(away ? 0 : 1)
        .allowsHitTesting(!away)
        .animation(.snappy(duration: 0.2), value: away)
        .background { zoomSource(drawn: chatOnScreen) }
        .overlay(alignment: .bottom) { changesBar(hidden: chatOnScreen || dock.isGuarded || isKeyboardShown) }
        .onChange(of: away, initial: true) { _, isAway in hitRegion.bubbleShown = !isAway }
        .onChange(of: presenter.isPresented, initial: true) { _, shown in
            hitRegion.chatShown = shown
            if shown { isChatOnScreen = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            isKeyboardShown = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            isKeyboardShown = false
        }
        .fullScreenCover(
            isPresented: $presenter.isPresented,
            onDismiss: { isChatOnScreen = presenter.isPresented },
            content: {
                SempChatHost(presenter: presenter, composition: composition)
                    .sempChatCard()
                    .navigationTransition(.zoom(sourceID: Self.zoomID, in: zoom))
            }
        )
    }
}

// MARK: - Subviews
private extension SempLayer {

    static let zoomID = "semp.chat"
    /// The room the tab bar takes under the bar of changes.
    static let tabBarRoom: CGFloat = 64

    func changesBar(hidden: Bool) -> some View {
        SempScreenFactory.changesBar(itemId: frontItem, makeModel: { composition.models.makeSempReview() })
            .onReceive(composition.navigation.frontItem) { frontItem = $0 }
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }, action: { changesBarFrame = $0 })
            .padding(.bottom, Self.tabBarRoom)
            .opacity(hidden ? 0 : 1)
            .onChange(of: hidden || changesBarFrame.height == 0 ? .null : changesBarFrame, initial: true) { _, frame in
                hitRegion.changesBar = frame
            }
    }

    /// The source of the chat's zoom: the bubble's face, exactly where the bubble is, drawn while the chat is on
    /// screen. The bubble itself cannot be the source: the system zooms out of the middle of the screen when the source
    /// is in the bubble's glass container or draws nothing, as the docked bubble does over the tab bar's button.
    func zoomSource(drawn: Bool) -> some View {
        GeometryReader { proxy in
            let origin = proxy.frame(in: .global).origin
            Image(systemName: SempScreenFactory.buttonSymbol)
                .font(.title2.weight(.semibold))
                .foregroundStyle(.primary)
                .frame(width: bubbleFrame.width, height: bubbleFrame.height)
                .glassEffect(.regular, in: Circle())
                .matchedTransitionSource(id: Self.zoomID, in: zoom) { source in
                    source.clipShape(RoundedRectangle(cornerRadius: bubbleFrame.width / 2))
                }
                .position(x: bubbleFrame.midX - origin.x, y: bubbleFrame.midY - origin.y)
        }
        .opacity(drawn ? 1 : 0)
        .animation(drawn ? nil : .easeOut(duration: 0.2), value: drawn)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
#endif
