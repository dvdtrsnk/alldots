import DesignSystem
import SwiftUI

/// The buttons of the Mac app: the system's styles in the app's sizes. macOS draws their shapes, hover, press, focus
/// and the disabled state.
public enum MacButtonKind: Sendable {

    /// One symbol, in the capsule of a header or on a page. Give it a `macHelp(_:)`, which names it.
    case icon
    /// One symbol on a row, smaller than `icon`.
    case rowIcon
    /// Text without a shape until the pointer is over it. A `Toggle` with `.toggleStyle(.button)` keeps the shape while
    /// it is on, as a scope of a search does.
    case quiet
    /// The one main button of a form or a popover, in the app's accent.
    case primary
    /// A second action beside the primary one, or a button on a card. `tint` colours its label and its fill. A `Toggle`
    /// with `.toggleStyle(.button)` has the app's accent while it is on, which needs no `tint`: with one it is faint.
    case second(tint: Color? = nil)
    /// A small capsule for a `Menu` that changes a value, or for a `Toggle` with `.toggleStyle(.button)`.
    case chip(tint: Color? = nil)
    /// Text on glass of its own, beside the capsule of a header (`macApart()`).
    case glass
    /// One symbol on a circle of glass of its own.
    case glassIcon
}

// MARK: - Button
extension View {

    /// Draws the buttons, menus and button toggles in this view as `kind`. It is no `ButtonStyle`: a `Menu` ignores one
    /// that is built on the system's.
    public func macButton(_ kind: MacButtonKind) -> some View { modifier(MacButtonModifier(kind: kind)) }
}

private struct MacButtonModifier: ViewModifier {

    let kind: MacButtonKind
    @Environment(\.macIsOnGlass)
    private var isOnGlass

    @ViewBuilder
    func body(content: Content) -> some View {
        switch kind {
        case .icon:
            levels(content).buttonStyle(.accessoryBar).buttonBorderShape(.circle).controlSize(.large).tint(nil)
        case .rowIcon:
            levels(content).buttonStyle(.accessoryBar).buttonBorderShape(.circle).controlSize(.regular).tint(nil)
        case .quiet:
            // The system keeps 12 beside the text. In a layout the button takes 8, as beside the text of a row, and the
            // shape under the pointer reaches over that.
            levels(content).buttonStyle(.accessoryBar).buttonBorderShape(.capsule).controlSize(.regular).tint(nil)
                .padding(.horizontal, -4)
        case .primary:
            content.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
                .tint(Theme.Colors.appAccent)
        case .second(let tint):
            levels(content).buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large).tint(tint)
                .accentColor(Theme.Colors.appAccent)
        case .chip(let tint):
            levels(content).buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small).tint(tint)
                .accentColor(Theme.Colors.appAccent)
        case .glass:
            content.buttonStyle(.glass).buttonBorderShape(.capsule).controlSize(.large).tint(nil)
        case .glassIcon:
            content.buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large).tint(nil)
        }
    }

    /// The system fills a button with the last of the foreground levels, and `macGlass` sets that one for text.
    @ViewBuilder
    private func levels(_ content: Content) -> some View {
        if isOnGlass {
            content.foregroundStyle(Color.primary, MacColors.secondaryOnGlass, MacColors.fillOnGlass)
        } else {
            content
        }
    }
}
