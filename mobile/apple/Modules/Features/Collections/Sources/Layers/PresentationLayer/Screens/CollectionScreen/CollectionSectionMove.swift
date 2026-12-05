import CoreKit
import DesignSystem
import SwiftUI

// MARK: - View
extension View {

    /// Lets `row` of `section` be dragged to another section; the drag shows the row as it is drawn.
    func sectionDraggable(_ row: CollectionRow, in section: CollectionSection) -> some View {
        draggable(CollectionItemTransfer(row, in: section)) { self }
    }

    /// Takes the rows dropped on this section into it, tinted while a drag is over it.
    func sectionDropDestination(_ section: CollectionSection, send: @escaping (CollectionAction) -> Void) -> some View {
        modifier(CollectionSectionDrop(section: section, send: send))
    }
}

/// A section that takes the rows of other sections dropped on it.
private struct CollectionSectionDrop: ViewModifier {

    // MARK: - Dependencies
    let section: CollectionSection
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var isTargeted = false
    @Environment(\.scenePhase)
    private var scenePhase

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            // A drag that ends while the app is not in front (sent home mid-drag) never exits the section, so the
            // tint is dropped whenever the app leaves the foreground.
            .onChange(of: scenePhase) { _, phase in
                if phase != .active { isTargeted = false }
            }
            .onDrop(
                of: [CollectionItemTransfer.contentType],
                delegate: CollectionSectionDropDelegate(section: section, isTargeted: $isTargeted, send: send)
            )
            .background {
                if isTargeted {
                    RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
                        .fill(Theme.Colors.accent.opacity(Theme.Opacity.selectedFill))
                        .padding(-Theme.Spacing.small)
                }
            }
    }
}

/// Proposes a move, not a copy, so the system draws no plus badge on the dragged row: the row leaves its section. What
/// a drag carries can be read only at its drop.
private struct CollectionSectionDropDelegate: DropDelegate {

    // MARK: - Dependencies
    let section: CollectionSection
    @Binding var isTargeted: Bool
    let send: (CollectionAction) -> Void

    // MARK: - DropDelegate
    func validateDrop(info: DropInfo) -> Bool {
        info.hasItemsConforming(to: [CollectionItemTransfer.contentType])
    }

    func dropEntered(info: DropInfo) {
        isTargeted = true
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .move)
    }

    func dropExited(info: DropInfo) {
        isTargeted = false
    }

    func performDrop(info: DropInfo) -> Bool {
        isTargeted = false
        let providers = info.itemProviders(for: [CollectionItemTransfer.contentType])
        Task { @MainActor in
            for provider in providers {
                guard let item = await Self.item(of: provider) else { continue }
                CollectionItemTransfer.moves([item], to: section).forEach(send)
            }
        }
        return !providers.isEmpty
    }

    /// The row a provider carries; nil when it carries none, which leaves the row where it is.
    private static func item(of provider: NSItemProvider) async -> CollectionItemTransfer? {
        await withCheckedContinuation { continuation in
            _ = provider.loadTransferable(type: CollectionItemTransfer.self) { result in
                continuation.resume(returning: try? result.get())
            }
        }
    }
}
