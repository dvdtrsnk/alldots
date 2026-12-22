import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Items that wait for the person to say that they go to the trash.
struct PendingDeletion: Equatable {

    let ids: [String]
}

/// The refusals of the collection and the question before several items are deleted.
struct CollectionAlerts: ViewModifier {

    // MARK: - Dependencies
    let state: CollectionState
    @Binding var deletion: PendingDeletion?
    @ObservedObject var uploads: UploadQueue
    let send: (CollectionAction) -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .alert(
                Text("collection.writeFailed", bundle: .module),
                isPresented: isShown(state.writeFailure != nil) { send(.dismissWriteFailure) },
                presenting: state.writeFailure
            ) { _ in dismissButton { send(.dismissWriteFailure) } } message: { failure in
                Text(verbatim: failure.kind.macMessage)
            }
            .alert(
                Text("collection.tree.refusal.title", bundle: .module),
                isPresented: isShown(state.tree?.refusal != nil) { send(.dismissWriteFailure) },
                presenting: state.tree?.refusal
            ) { _ in dismissButton { send(.dismissWriteFailure) } } message: { refusal in
                Text(refusal.messageKey, bundle: .module)
            }
            .alert(
                Text("collection.writeFailed", bundle: .module),
                isPresented: isShown(uploads.unreadable != nil) { uploads.unreadable = nil },
                presenting: uploads.unreadable
            ) { _ in dismissButton { uploads.unreadable = nil } } message: { name in
                Text(verbatim: String(
                    format: String(localized: "collection.upload.unreadable", bundle: .module),
                    locale: .current,
                    name
                ))
            }
            .alert(
                Text("collection.delete.title \(deletion?.ids.count ?? 0)", bundle: .module),
                isPresented: isShown(deletion != nil) { deletion = nil },
                presenting: deletion
            ) { deletion in
                Button(role: .destructive) { send(.table(.delete(itemIds: deletion.ids))) } label: {
                    Text("delete.confirm", bundle: .module)
                }
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier(MacCollectionsIdentifiers.deleteConfirm)
                Button(role: .cancel) {} label: { Text("delete.cancel", bundle: .module) }
            } message: { _ in
                Text("collection.delete.message", bundle: .module)
            }
    }

    private func isShown(_ value: Bool, dismiss: @escaping () -> Void) -> Binding<Bool> {
        Binding(get: { value }, set: { if !$0 { dismiss() } })
    }

    private func dismissButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text("collection.writeFailed.ok", bundle: .module) }
    }
}

// MARK: - Refusals
private extension ProjectTreeRefusal {

    var messageKey: LocalizedStringKey {
        switch self {
        case .ownParent: "collection.tree.refusal.ownParent"
        case .systemNotNestable: "collection.tree.refusal.systemNotNestable"
        case .cycle: "collection.tree.refusal.cycle"
        case .depthExceeded: "collection.tree.refusal.depthExceeded"
        }
    }
}

/// Takes files from the Finder into a collection that is made of files.
struct FileDrop: ViewModifier {

    let isEnabled: Bool
    @Binding var isTargeted: Bool
    let add: ([URL]) -> Void

    func body(content: Content) -> some View {
        content
            .dropDestination(for: URL.self) { urls, _ in
                let files = urls.filter(\.isFileURL)
                guard isEnabled, !files.isEmpty else { return false }
                add(files)
                return true
            } isTargeted: { isTargeted = $0 && isEnabled }
            .overlay {
                if isTargeted {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.large)
                        .fill(Theme.Colors.appAccent.opacity(0.08))
                        .strokeBorder(Theme.Colors.appAccent, style: StrokeStyle(lineWidth: 2, dash: [8, 5]))
                        .overlay {
                            Label {
                                Text("collection.dropFiles", bundle: .module)
                            } icon: { Image(systemName: "arrow.down.doc") }
                                .font(MacTypography.sectionTitle)
                                .foregroundStyle(Theme.Colors.appAccent)
                        }
                        .padding(8)
                        .allowsHitTesting(false)
                }
            }
    }
}
