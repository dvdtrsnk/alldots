import CoreKit
import MacKit
import SwiftUI

/// Items that wait for the person to say that they go to the trash.
struct PendingDeletion: Equatable {

    let ids: [String]
}

/// The refusals of the collection, the question before several items are deleted and the one whether to close the
/// subprojects of a closed project too.
struct CollectionAlerts: ViewModifier {

    // MARK: - Dependencies
    let state: CollectionState
    @Binding var deletion: PendingDeletion?
    @ObservedObject var uploads: UploadQueue
    let send: (CollectionAction) -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .modifier(CloseOfferAlert(
                offer: state.closeOffer,
                accept: { send(.table(.subprojects(.close))) },
                dismiss: { send(.table(.subprojects(.leave))) }
            ))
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
                isPresented: isShown(
                    !uploads.failures.isEmpty && uploads.progress == nil,
                    dismiss: uploads.dismissFailures
                ),
                presenting: uploads.failures
            ) { _ in dismissButton(uploads.dismissFailures) } message: { failures in
                Text(verbatim: failures.joined(separator: "\n"))
            }
            .alert(
                Text("collection.delete.title \(deletion?.ids.count ?? 0)", bundle: .module),
                isPresented: isShown(deletion != nil) { deletion = nil },
                presenting: deletion
            ) { deletion in
                Button(role: .destructive) { send(.table(.delete(itemIds: deletion.ids))) } label: {
                    Text("delete.confirm", bundle: .module)
                }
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
