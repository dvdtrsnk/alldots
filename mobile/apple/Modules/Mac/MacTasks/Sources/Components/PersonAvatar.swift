import MacKit
import SwiftUI

/// The initials of a person in a circle of their colour.
struct PersonAvatar: View {

    // MARK: - Dependencies
    let name: String
    var color: String?
    let size: CGFloat

    // MARK: - Body
    var body: some View {
        Text(verbatim: AttendanceFormatting.initials(name: name, address: nil))
            .font(.system(size: size * 0.42, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color(macHex: color) ?? Color.gray, in: .circle)
            .accessibilityHidden(true)
    }
}
