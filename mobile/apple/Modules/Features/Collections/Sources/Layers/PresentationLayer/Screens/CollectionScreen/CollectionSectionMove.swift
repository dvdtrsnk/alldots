import CoreKit
import DesignSystem
import SwiftUI

/// Moving rows between the sections of a sectioned collection by drag and drop: a row can be dragged, and a row or a
/// heading takes the rows dropped on it into its section, tinted while a drag is over it. Does nothing while the
/// collection's sections are not movable.
struct CollectionSectionMove: ViewModifier {

    // MARK: - Dependencies
    let section: CollectionSection
    /// The row that can be dragged; nil for a heading, which only takes drops.
    let row: CollectionRow?
    let isEnabled: Bool
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var isTargeted = false

    // MARK: - Body
    func body(content: Content) -> some View {
        if isEnabled {
            dragged(content)
                .dropDestination(for: CollectionItemTransfer.self) { items, _ in
                    let moves = CollectionItemTransfer.moves(items, to: section)
                    moves.forEach(send)
                    return !moves.isEmpty
                } isTargeted: { isTargeted = $0 }
                .background {
                    if isTargeted {
                        RoundedRectangle(cornerRadius: Theme.Spacing.small)
                            .fill(Theme.Colors.accent.opacity(Theme.Opacity.selectedFill))
                    }
                }
        } else {
            content
        }
    }
}

// MARK: - Subviews
private extension CollectionSectionMove {

    @ViewBuilder
    func dragged(_ content: Content) -> some View {
        if let row {
            content.draggable(CollectionItemTransfer(row, in: section))
        } else {
            content
        }
    }
}

// MARK: - View
extension View {

    /// Lets `row` of `section` be dragged to another section, or, with no row, a heading take the rows dropped on it.
    func sectionMove(
        _ section: CollectionSection,
        row: CollectionRow? = nil,
        isEnabled: Bool,
        send: @escaping (CollectionAction) -> Void
    ) -> some View {
        modifier(CollectionSectionMove(section: section, row: row, isEnabled: isEnabled, send: send))
    }
}
