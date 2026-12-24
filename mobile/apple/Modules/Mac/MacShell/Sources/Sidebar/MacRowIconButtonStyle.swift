import MacKit
import SwiftUI

/// A button on a row, smaller than one of a header.
struct MacRowIconButtonStyle: ButtonStyle {

    func makeBody(configuration: Configuration) -> some View { MacRowIconButtonLabel(label: configuration.label) }
}

private struct MacRowIconButtonLabel<Label: View>: View {

    let label: Label
    @State private var isHovering = false

    var body: some View {
        label
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 22)
            .background(
                Color.primary.opacity(isHovering ? MacMetrics.Fill.selected : 0),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .contentShape(.rect)
            .onHover { isHovering = $0 }
    }
}

// MARK: - Style
extension ButtonStyle where Self == MacRowIconButtonStyle {

    static var macRowIcon: MacRowIconButtonStyle { MacRowIconButtonStyle() }
}
