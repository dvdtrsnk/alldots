import CoreKit
import DesignSystem
import SwiftUI

/// The mark of how a step went.
struct SempStepSymbol: View {

    // MARK: - Dependencies
    let state: SempLineState

    // MARK: - Body
    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(color)
            .frame(width: 14)
    }

    private var symbol: String {
        switch state {
        case .ok: "checkmark.circle.fill"
        case .running: "ellipsis.circle"
        case .error: "exclamationmark.circle.fill"
        case .waitingApproval: "clock.fill"
        }
    }

    private var color: Color {
        switch state {
        case .ok: Theme.Colors.sempSuccess
        case .running: Theme.Colors.secondaryText
        case .error: Theme.Colors.destructive
        case .waitingApproval: Theme.Colors.sempWaiting
        }
    }
}
