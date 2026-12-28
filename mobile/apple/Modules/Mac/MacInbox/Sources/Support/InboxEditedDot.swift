import DesignSystem
import SwiftUI

/// Says that the person changed the value.
struct InboxEditedDot: View {

    // MARK: - Body
    var body: some View {
        Circle()
            .fill(Theme.Colors.appAccent)
            .frame(width: 6, height: 6)
            .help(Text("inbox.edited", bundle: .module))
            .accessibilityLabel(Text("inbox.edited", bundle: .module))
    }
}
