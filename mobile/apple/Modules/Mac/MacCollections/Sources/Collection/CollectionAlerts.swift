import CoreKit
import ItemMoves
import MacKit
import SwiftUI

/// Items that wait for the person to say that they go to the trash, and the chosen ones that stay.
struct PendingDeletion: Equatable {

    let ids: [String]
    /// The names of the roots of shared projects, each of which is deleted on its own.
    var shared: [String] = []
    /// The names of the items the person can only read.
    var readOnly: [String] = []

    /// What the question says, and under it what stays and why.
    var message: String {
        var lines: [String] = []
        if !ids.isEmpty { lines.append(String(localized: "collection.delete.message", bundle: .module)) }
        if !shared.isEmpty {
            lines.append(Self.line("collection.delete.shared %@", shared))
        }
        if !readOnly.isEmpty {
            lines.append(Self.line("collection.delete.readOnly %@", readOnly))
        }
        return lines.joined(separator: "\n")
    }

    private static func line(_ key: String.LocalizationValue, _ names: [String]) -> String {
        String(
            format: String(localized: key, bundle: .module), locale: .current,
            names.formatted(.list(type: .and))
        )
    }
}

extension PendingDeletion {

    /// Sorts the chosen items `ids` by their `rows`; one that is not among them is an ordinary one.
    init(ids: [String], rows: [CollectionRow]) {
        var deleted: [String] = []
        var shared: [String] = []
        var readOnly: [String] = []
        for id in ids {
            guard let row = rows.first(where: { $0.id == id }) else {
                deleted.append(id)
                continue
            }
            let name = row.title.isEmpty ? String(localized: "item.untitled", bundle: .module) : row.title
            if row.isShared {
                shared.append(name)
            } else if row.readOnly {
                readOnly.append(name)
            } else {
                deleted.append(id)
            }
        }
        self.init(ids: deleted, shared: shared, readOnly: readOnly)
    }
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
                deletion?.ids.isEmpty == true
                    ? Text(noneTitle, bundle: .module)
                    : Text("collection.delete.title \(deletion?.ids.count ?? 0)", bundle: .module),
                isPresented: isShown(deletion != nil) { deletion = nil },
                presenting: deletion
            ) { deletion in
                if deletion.ids.isEmpty {
                    dismissButton {}
                } else {
                    Button(role: .destructive) { send(.table(.delete(itemIds: deletion.ids))) } label: {
                        Text("delete.confirm", bundle: .module)
                    }
                    .accessibilityIdentifier(MacCollectionsIdentifiers.deleteConfirm)
                    Button(role: .cancel) {} label: { Text("delete.cancel", bundle: .module) }
                }
            } message: { deletion in
                Text(verbatim: deletion.message)
            }
            .itemMoveQuestion(
                state.move,
                isReady: deletion == nil && state.writeFailure == nil && state.closeOffer == nil
                    && state.tree?.refusal == nil,
                confirm: { send(.confirmMove) },
                dismiss: { send(.dismissMove) }
            )
            .bringQuestion(
                state.bring,
                isReady: deletion == nil && state.writeFailure == nil,
                confirm: { send(.confirmBring) },
                onlyMe: { send(.linkOnlyForMe) },
                cancel: { send(.dismissBring) }
            )
    }

    private var noneTitle: LocalizedStringKey {
        state.header?.key == DatabaseKey.projects ? "collection.delete.none.title" : "collection.delete.none.other"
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

// MARK: - Preview
#Preview("Deleting an ordinary and a shared project") {
    PreviewDeletion(deletion: PendingDeletion(ids: ["a", "b"], shared: ["Cottage"]))
}

#Preview("Deleting an ordinary and a read-only project") {
    PreviewDeletion(deletion: PendingDeletion(ids: ["a"], readOnly: ["Roof"]))
}

#Preview("Nothing can be deleted together") {
    PreviewDeletion(deletion: PendingDeletion(ids: [], shared: ["Cottage"], readOnly: ["Roof"]))
}

private struct PreviewDeletion: View {

    @State var deletion: PendingDeletion?
    @StateObject private var uploads = UploadQueue()

    var body: some View {
        Color.clear
            .frame(width: 500, height: 300)
            .modifier(CollectionAlerts(
                state: CollectionState(phase: .content), deletion: $deletion, uploads: uploads, send: { _ in }
            ))
    }
}
