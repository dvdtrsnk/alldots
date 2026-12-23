import MacKit
import SwiftUI

/// A small button on a soft fill of `tint`, for the one thing to do with a line.
struct TintedButtonStyle: ButtonStyle {

    let tint: Color
    @Environment(\.isEnabled)
    private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.bodyStrong)
            .foregroundStyle(tint)
            .padding(.horizontal, 9)
            .frame(minHeight: 24)
            .background(
                tint.opacity(configuration.isPressed ? 0.24 : 0.12), in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .opacity(isEnabled ? 1 : 0.45)
            .contentShape(.rect)
            .fixedSize()
    }
}
