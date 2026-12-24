import MacKit
import SwiftUI

/// The hover fill of a row that can be clicked.
struct SempRowFill: ViewModifier {

    let isEnabled: Bool

    func body(content: Content) -> some View {
        if isEnabled { content.macRow() } else { content }
    }
}
