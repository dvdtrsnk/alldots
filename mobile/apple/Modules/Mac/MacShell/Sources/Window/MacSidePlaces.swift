import MacKit
import SwiftUI

/// A place at the trailing side of the page, which hides without going away. Over the page it throws a shadow on it.
struct MacSidePlace: ViewModifier {

    let isShown: Bool
    let floats: Bool

    func body(content: Content) -> some View {
        content
            .background {
                if floats { MacColors.page.macShadow(.place) } else { MacColors.page }
            }
            .frame(width: isShown ? nil : 0, alignment: .leading)
            .opacity(isShown ? 1 : 0)
            .allowsHitTesting(isShown)
            .accessibilityHidden(!isShown)
    }
}

/// The place at the trailing edge of the window, which slides in from it and out again without going away.
struct MacSlidingPlace: ViewModifier {

    /// The room past the place's own width that its handle and shadow need to leave the window.
    static let clearance: CGFloat = 40

    let isShown: Bool
    let isOnScreen: Bool
    let floats: Bool
    let distance: CGFloat

    func body(content: Content) -> some View {
        content
            .background {
                if floats { MacColors.page.macShadow(.place) } else { MacColors.page }
            }
            .offset(x: isShown ? 0 : distance)
            .opacity(isOnScreen ? 1 : 0)
            .allowsHitTesting(isShown)
            .accessibilityHidden(!isShown)
    }
}
