import CoreKit
import MacKit
import SwiftUI

/// The initials of a person on their color.
struct InboxAvatar: View {

    // MARK: - Dependencies
    let choice: InboxChoice
    let size: CGFloat

    // MARK: - Body
    var body: some View {
        Text(verbatim: choice.avatarInitials)
            .font(.system(size: size * 0.4, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color(macHex: choice.color) ?? .gray, in: .circle)
            .accessibilityHidden(true)
    }
}
