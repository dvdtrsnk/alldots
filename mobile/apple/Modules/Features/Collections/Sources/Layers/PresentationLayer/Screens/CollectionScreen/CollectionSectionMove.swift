import CoreKit
import DesignSystem
import SwiftUI

// MARK: - View
extension View {

    /// Lets `row` of `section` be dragged to another section; the drag shows the row as it is drawn.
    @ViewBuilder
    func sectionDraggable(_ row: CollectionRow, in section: CollectionSection, isEnabled: Bool = true) -> some View {
        if isEnabled {
            draggable(CollectionItemTransfer(row, in: section)) { self }
        } else {
            self
        }
    }

    /// Takes the rows dropped on this section into it, tinted while a drag is over it.
    @ViewBuilder
    func sectionDropDestination(
        _ section: CollectionSection,
        isEnabled: Bool = true,
        send: @escaping (CollectionAction) -> Void
    ) -> some View {
        if isEnabled {
            modifier(CollectionSectionDrop(section: section, send: send))
        } else {
            self
        }
    }
}

/// A section that takes the rows of other sections dropped on it.
private struct CollectionSectionDrop: ViewModifier {

    // MARK: - Dependencies
    let section: CollectionSection
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var isTargeted = false
    @State private var drop: CollectionDropProviders?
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
                delegate: CollectionSectionDropDelegate(isTargeted: $isTargeted, drop: $drop)
            )
            // Reading the dropped rows runs as the section's task, so it is cancelled when the section goes away and
            // a row read after that moves nothing.
            .task(id: drop) {
                guard let drop else { return }
                for provider in drop.providers {
                    let item = await CollectionItemTransfer.item(of: provider)
                    guard !Task.isCancelled else { return }
                    guard let item else { continue }
                    CollectionItemTransfer.moves([item], to: section).forEach(send)
                }
            }
            .background {
                if isTargeted {
                    RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
                        .fill(Theme.Colors.accent.opacity(Theme.Opacity.selectedFill))
                        .padding(-Theme.Spacing.small)
                }
            }
    }
}

/// The providers of one drop on a section or on a row of the project tree; each drop is new even when it carries the
/// same rows.
struct CollectionDropProviders: Equatable {

    let id = UUID()
    let providers: [NSItemProvider]
}

/// Proposes a move, not a copy, so the system draws no plus badge on the dragged row: the row leaves its section. What
/// a drag carries can be read only after the drop is accepted, so a drop of rows from this same section is accepted
/// too and moves nothing, except a project that lies under another, which leaves its parent.
private struct CollectionSectionDropDelegate: DropDelegate {

    // MARK: - Dependencies
    @Binding var isTargeted: Bool
    @Binding var drop: CollectionDropProviders?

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
        guard !providers.isEmpty else { return false }
        drop = CollectionDropProviders(providers: providers)
        return true
    }
}

// MARK: - Loading
extension CollectionItemTransfer {

    /// The row a provider carries; nil when it carries none, which leaves the row where it is.
    @MainActor
    static func item(of provider: NSItemProvider) async -> CollectionItemTransfer? {
        await withCheckedContinuation { continuation in
            _ = provider.loadTransferable(type: CollectionItemTransfer.self) { result in
                continuation.resume(returning: try? result.get())
            }
        }
    }
}
