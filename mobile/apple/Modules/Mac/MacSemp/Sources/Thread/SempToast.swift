import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Says for a moment what happened to an object given to Semp.
struct SempToast: View {

    // MARK: - Dependencies
    let toast: SempBubbleToast?
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    // MARK: - Body
    var body: some View {
        ZStack {
            if let toast {
                MacFloatingBar {
                    Image(systemName: toast == .cannotAdd ? "exclamationmark.circle" : "checkmark.circle.fill")
                        .foregroundStyle(toast == .cannotAdd ? Theme.Colors.sempWaiting : Theme.Colors.sempSuccess)
                    text(toast)
                }
                .fixedSize()
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 8)))
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(MacSempIdentifiers.toast)
            }
        }
        .animation(MacMetrics.animation, value: toast)
        .allowsHitTesting(false)
    }

    private func text(_ toast: SempBubbleToast) -> Text {
        switch toast {
        case .added: Text("semp.bubble.toast.added", bundle: .module)
        case .alreadyAdded: Text("semp.bubble.toast.already", bundle: .module)
        case .cannotAdd: Text("semp.bubble.toast.cannot", bundle: .module)
        case .newThread: Text("semp.bubble.toast.newThread", bundle: .module)
        case .continueThread: Text("semp.bubble.toast.continueThread", bundle: .module)
        }
    }
}
