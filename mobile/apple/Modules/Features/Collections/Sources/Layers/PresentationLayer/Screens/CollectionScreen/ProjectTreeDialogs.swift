import CoreKit
import SwiftUI

// MARK: - View
extension View {

    /// The sheet and the alert of the project tree: the "Move under..." choice once a project asked for it, and why the
    /// last move was refused. There is neither while `tree` is nil, which is for every collection but the projects.
    func projectTreeDialogs(_ tree: ProjectTreeView?, send: @escaping (CollectionAction) -> Void) -> some View {
        modifier(ProjectTreeDialogs(tree: tree, send: send))
    }
}

/// Presents what the project tree asks the person.
private struct ProjectTreeDialogs: ViewModifier {

    // MARK: - Dependencies
    let tree: ProjectTreeView?
    let send: (CollectionAction) -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .sheet(isPresented: pickerBinding) { picker }
            .alert(
                Text("collection.tree.refusal.title", bundle: .module),
                isPresented: refusalBinding,
                presenting: tree?.refusal
            ) { _ in
                Button { send(.dismissWriteFailure) } label: { Text("collection.writeFailed.ok", bundle: .module) }
                    .accessibilityIdentifier(CollectionsIdentifiers.treeRefusalDismiss)
            } message: { refusal in
                Text(refusal.message)
            }
    }
}

// MARK: - Subviews
private extension ProjectTreeDialogs {

    @ViewBuilder var picker: some View {
        if let picker = tree?.picker {
            MoveUnderSheet(picker: picker, send: send)
            .presentationDetents([.medium, .large])
        }
    }

    var pickerBinding: Binding<Bool> {
        Binding(
            get: { tree?.picker != nil },
            set: { if !$0 { send(.tree(.closeMovePicker)) } }
        )
    }

    var refusalBinding: Binding<Bool> {
        Binding(
            get: { tree?.refusal != nil },
            set: { if !$0 { send(.dismissWriteFailure) } }
        )
    }
}
