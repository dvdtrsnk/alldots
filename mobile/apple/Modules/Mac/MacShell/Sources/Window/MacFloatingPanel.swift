import AppKit
import MacKit
import SwiftUI

/// A panel over a scrim in the upper half of the window, for the search and for making something new. A click outside
/// closes it and Escape does too; the keyboard goes back to where it was.
struct MacFloatingPanel<Content: View>: View {

    // MARK: - Dependencies
    let width: CGFloat
    let close: () -> Void
    @ViewBuilder let content: Content
    @State private var isShown = false
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    private var isSmaller: Bool { !isShown && !reduceMotion }

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .top) {
                Color.black.opacity(0.16)
                    .contentShape(.rect)
                    .onTapGesture(perform: close)
                    .accessibilityHidden(true)
                content
                    .frame(width: min(width, proxy.size.width - 48))
                    .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.large))
                    .clipShape(.rect(cornerRadius: MacMetrics.Radius.large))
                    .overlay {
                        RoundedRectangle(cornerRadius: MacMetrics.Radius.large)
                            .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
                            .allowsHitTesting(false)
                    }
                    .shadow(color: .black.opacity(0.28), radius: 30, y: 12)
                    .scaleEffect(isSmaller ? 0.985 : 1, anchor: .top)
                    .padding(.top, max(44, proxy.size.height * 0.12))
                    .frame(maxHeight: .infinity, alignment: .top)
            }
        }
        // A field in a view that cannot be seen takes no keyboard.
        .opacity(isShown ? 1 : 0.01)
        .background { MacFocusKeeper() }
        .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.12)) { isShown = true } }
        .accessibilityAddTraits(.isModal)
    }
}

/// Gives the keyboard back to what had it once this view goes away.
private struct MacFocusKeeper: NSViewRepresentable {

    func makeNSView(context: Context) -> NSView { KeeperView() }

    func updateNSView(_ view: NSView, context: Context) {}

    static func dismantleNSView(_ view: NSView, coordinator: ()) { (view as? KeeperView)?.giveBack() }

    private final class KeeperView: NSView {

        private weak var kept: NSResponder?
        private weak var home: NSWindow?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard let window, home == nil else { return }
            home = window
            kept = window.firstResponder === window ? nil : window.firstResponder
        }

        func giveBack() {
            guard let home, let view = kept as? NSView, view.window === home, !view.isHiddenOrHasHiddenAncestor
            else { return }
            DispatchQueue.main.async { home.makeFirstResponder(view) }
        }
    }
}
