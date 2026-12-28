import AppKit
import MacKit
import SwiftUI

/// A glass panel over a scrim in the upper half of the window, for the search and for making something new. A click
/// outside closes it and Escape does too; `MacFocusKeeper` then gives the keyboard back to where it was.
struct MacFloatingPanel<Content: View>: View {

    // MARK: - Dependencies
    let width: CGFloat
    let close: () -> Void
    @ViewBuilder let content: Content
    @State private var isShown = false

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .top) {
                Color.black.opacity(0.05)
                    .contentShape(.rect)
                    .onTapGesture(perform: close)
                    .accessibilityHidden(true)
                content
                    .frame(width: min(width, proxy.size.width - 2 * MacMetrics.Spacing.large))
                    // Glass lets the clicks beside the controls through, to the scrim that closes the panel.
                    .contentShape(shape)
                    .onTapGesture {}
                    .macGlass(.panel, in: shape)
                    .scaleEffect(isShown ? 1 : 0.96, anchor: .top)
                    .padding(.top, max(44, proxy.size.height * 0.12))
                    .padding(.bottom, 16)
                    .frame(maxHeight: .infinity, alignment: .top)
            }
        }
        // A field in a view that cannot be seen takes no keyboard.
        .opacity(isShown ? 1 : 0.01)
        .onAppear { withAnimation(MacMetrics.panelAnimation) { isShown = true } }
        .accessibilityAddTraits(.isModal)
    }

    private var shape: some Shape { .rect(cornerRadius: MacMetrics.Radius.palette) }
}

/// The measures that the lists in the floating panels share.
enum MacPanelMetrics {

    static let fieldHeight: CGFloat = 60
    static let iconSize: CGFloat = 26
    /// Between the edge of the panel and the fill of a selected row.
    static let rowInset: CGFloat = 8
    /// Inside a row, before its icon.
    static let rowPadding: CGFloat = 12
    static let rowRadius: CGFloat = 12
    /// The height in which the rows of a list fade out under the field.
    static let topFade: CGFloat = 8
    /// The same at the end of the list.
    static let endFade: CGFloat = 20
    /// From the panel's edge to the icons of the rows, which the field and the headings line up with.
    static var margin: CGFloat { rowInset + rowPadding }
}

// MARK: - Icon
/// The icon of a row: a tile, a quiet one for an icon without a colour, so that the icons stand in one column.
struct MacPanelIcon: View {

    let icon: MacPageIcon

    var body: some View {
        if icon.hex == nil {
            MacPageIconView(icon, size: 17)
                .frame(width: MacPanelMetrics.iconSize, height: MacPanelMetrics.iconSize)
                .background(
                    Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.small)
                )
        } else {
            MacPageIconView(icon, size: MacPanelMetrics.iconSize)
        }
    }
}

// MARK: - List
extension View {

    /// Makes this scroll view the list of a panel: as high as what it shows, up to `maximum` and to the room the window
    /// has. The rows fade out at its top and within the last `endRoom`, and a row the arrows reach stops clear of both.
    /// It does not get lower while `isWaiting`, so that the panel does not jump between two answers.
    func macPanelList(maximum: CGFloat, endRoom: CGFloat, isWaiting: Bool = false) -> some View {
        modifier(MacPanelListModifier(maximum: maximum, endRoom: endRoom, isWaiting: isWaiting))
    }
}

private struct MacPanelListModifier: ViewModifier {

    /// What decides the height.
    private struct Need: Equatable {

        var height: CGFloat?
        var isWaiting: Bool
    }

    // MARK: - Dependencies
    let maximum: CGFloat
    let endRoom: CGFloat
    let isWaiting: Bool

    // MARK: - State
    @State private var needed: CGFloat?
    @State private var height: CGFloat?

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .scrollIndicators(.never)
            .safeAreaPadding(.top, MacPanelMetrics.topFade)
            .safeAreaPadding(.bottom, endRoom)
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentSize.height + geometry.contentInsets.top + geometry.contentInsets.bottom
            } action: { _, height in
                needed = height
            }
            .onChange(of: Need(height: needed, isWaiting: isWaiting)) { _, need in fit(need) }
            .frame(maxHeight: min(height ?? maximum, maximum))
            .mask { fades }
    }

    private var fades: some View {
        let endFade = min(MacPanelMetrics.endFade, endRoom)
        return VStack(spacing: 0) {
            LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                .frame(height: MacPanelMetrics.topFade)
            Color.black
            LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: endFade)
            Color.clear.frame(height: endRoom - endFade)
        }
    }

    // MARK: - Height
    private func fit(_ need: Need) {
        guard let needed = need.height else { return }
        // The first height is the one the panel opens with.
        guard let height else { return self.height = needed }
        guard !need.isWaiting || needed > height else { return }
        withAnimation(MacMetrics.animation) { self.height = needed }
    }
}
