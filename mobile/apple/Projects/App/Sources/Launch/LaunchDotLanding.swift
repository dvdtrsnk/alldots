import SempFeature
import SwiftUI

/// The symbol of Semp's button in the tab bar: a dot, which the gold dot of the launch animation turns into. While that
/// one is on its way the button is empty, so there is one dot in the window.
struct SempButtonIcon: View {

    // MARK: - Dependencies
    @Environment(\.isLaunchDotOnItsWay)
    private var isDotOnItsWay

    // MARK: - Body
    var body: some View {
        if isDotOnItsWay {
            // A tab bar takes only the image of its item and no opacity, so the empty button has an empty image.
            Image(size: CGSize(width: 1, height: 1)) { _ in }
        } else {
            Image(systemName: SempScreenFactory.buttonSymbol)
        }
    }

    // MARK: - Measures
    /// The frame of the dot in the button that the tab bar draws in `slot`.
    static func dot(in slot: CGRect) -> CGRect {
        CGRect(x: slot.midX - diameter / 2, y: slot.midY - diameter / 2, width: diameter, height: diameter)
    }

    /// The diameter the tab bar draws the symbol with, which does not follow the text size.
    private static let diameter: CGFloat = 23.2
}

// MARK: - Preference
/// Whether the content shows Semp's button in a tab bar.
struct LandsLaunchDotKey: PreferenceKey {

    static let defaultValue = false

    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = value || nextValue()
    }
}

// MARK: - View
extension View {

    /// Lets the gold dot of the launch animation turn into the dot of Semp's button while `shows`: this view has the
    /// tab bar with that button.
    func landsLaunchDot(_ shows: Bool) -> some View {
        preference(key: LandsLaunchDotKey.self, value: shows)
    }
}

// MARK: - Environment
extension EnvironmentValues {

    /// Whether the gold dot of the launch animation has yet to arrive in Semp's button.
    @Entry var isLaunchDotOnItsWay = false
}
