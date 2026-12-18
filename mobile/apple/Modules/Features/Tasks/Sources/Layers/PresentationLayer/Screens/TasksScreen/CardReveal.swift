import CoreGraphics

/// Where the open card stands against the keyboard.
enum CardReveal {

    /// Whether the bottom edge of the card is under the keyboard, which covers the lowest `keyboardLift` points of a
    /// list `listHeight` points tall. A card that is in view is never covered.
    static func isCovered(cardBottom: CGFloat, listHeight: CGFloat, keyboardLift: CGFloat) -> Bool {
        keyboardLift > 0 && listHeight > 0 && cardBottom > listHeight - keyboardLift + 1
    }
}
