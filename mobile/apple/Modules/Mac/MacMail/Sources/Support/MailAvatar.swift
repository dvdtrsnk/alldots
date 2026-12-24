import SwiftUI

/// The round avatar of a sender: initials on a color that stays the same for the same address.
struct MailAvatar: View {

    // MARK: - Dependencies
    let name: String
    let address: String
    var size: CGFloat = 30

    // MARK: - Body
    var body: some View {
        Text(verbatim: MailFormatting.initials(name: name, address: address))
            .font(.system(size: size * 0.37, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(MailFormatting.avatarColor(address).gradient, in: .circle)
            .accessibilityHidden(true)
    }
}
