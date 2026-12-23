import MacKit
import SwiftUI

/// The edge between two parts of the window: a hairline that a drag moves and a double click puts back.
struct MacResizeHandle: View {

    // MARK: - Dependencies
    /// What VoiceOver calls it.
    let title: LocalizedStringKey
    @Binding var width: Double
    let range: ClosedRange<Double>
    let standard: Double
    /// Whether the part it sizes is at its trailing side, so that a drag to the left widens it.
    var sizesTrailing = false
    let identifier: String
    @State private var start: Double?
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Rectangle()
            .fill(isHovering || start != nil ? Color.primary.opacity(0.22) : MacColors.separator)
            .frame(width: 1)
            .frame(maxHeight: .infinity)
            .overlay {
                Color.clear
                    .frame(width: 9)
                    .contentShape(.rect)
                    .pointerStyle(.columnResize)
                    .onHover { isHovering = $0 }
                    .gesture(drag)
                    .onTapGesture(count: 2) { width = standard }
                    .accessibilityRepresentation {
                        Slider(value: $width, in: range, step: 20) { Text(title, bundle: .module) }
                            .accessibilityIdentifier(identifier)
                    }
            }
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .onChanged { value in
                let start = start ?? width
                self.start = start
                let moved = sizesTrailing ? -value.translation.width : value.translation.width
                width = (start + moved).clamped(to: range)
            }
            .onEnded { _ in start = nil }
    }
}
