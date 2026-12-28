import CoreKit
import Foundation
import ItemMoves
import MacKit
import SwiftUI

// MARK: - Alerts
extension View {

    /// The questions and refusals of an item, wherever it is changed from: what deleting it reaches, whether to close
    /// the subprojects of a closed project too, and why a change was not saved.
    func itemAlerts(_ store: ItemStore) -> some View {
        modifier(DeletionAlert(store: store))
            .modifier(CloseOfferAlert(
                offer: store.state.project.flatMap { $0.closing ? nil : $0.closeOffer },
                accept: { store.write(.project(.closeSubprojects)) },
                dismiss: { store.send(.project(.dismissCloseOffer)) }
            ))
            .modifier(WriteFailureAlert(store: store))
            .modifier(MoveQuestion(store: store))
            .modifier(BringAlert(store: store))
            .recordTakeOutAlert(store)
    }
}

/// Asks before the item is moved to a project of another tenant, once nothing else of it is asked.
private struct MoveQuestion: ViewModifier {

    @ObservedObject var store: ItemStore

    func body(content: Content) -> some View {
        let state = store.state
        content.itemMoveQuestion(
            state.move,
            isReady: state.deletion == nil && state.writeFailure == nil && state.project?.closeOffer == nil,
            confirm: { store.write(.confirmMove) },
            dismiss: { store.send(.dismissMove) }
        )
    }
}

/// Asks before something of the person's own is shown in a shared project, once nothing else of the item is said.
private struct BringAlert: ViewModifier {

    @ObservedObject var store: ItemStore

    func body(content: Content) -> some View {
        let state = store.state
        content.bringQuestion(
            state.bring,
            isReady: state.deletion == nil && state.writeFailure == nil,
            confirm: { store.write(.confirmBring) },
            onlyMe: { store.write(.linkOnlyForMe) },
            cancel: { store.send(.dismissBring) }
        )
    }
}

/// The confirmation of a deletion. It appears once the impact is read; a failed read or deletion is shown instead.
private struct DeletionAlert: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var store: ItemStore

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(
            Text("delete.title", bundle: .module),
            isPresented: Binding(get: { isShown }, set: { if !$0 { store.send(.deletion(.cancel)) } }),
            presenting: store.state.deletion
        ) { deletion in
            if deletion.failure == nil, deletion.impact != nil {
                Button(role: .destructive) { store.write(.deletion(.confirm)) } label: {
                    Text("delete.confirm", bundle: .module)
                }
                .accessibilityIdentifier(MacCollectionsIdentifiers.deleteConfirm)
            }
            Button(role: .cancel) { store.send(.deletion(.cancel)) } label: { Text("delete.cancel", bundle: .module) }
        } message: { deletion in
            if let failure = deletion.failure {
                Text(verbatim: failure.kind.macMessage)
            } else if let impact = deletion.impact {
                Text(verbatim: summary(of: impact))
            }
        }
    }

    private var isShown: Bool {
        guard let deletion = store.state.deletion else { return false }
        return !deletion.loading && !deletion.deleting && (deletion.impact != nil || deletion.failure != nil)
    }

    /// The names of the related collections word the impact by their canonical keys.
    private func summary(of impact: ImpactView) -> String {
        let named = store.state.related.compactMap { related in related.databaseKey.map { ($0, related.name) } }
        return DeletionSummary(
            title: store.state.header?.title ?? "",
            impact: impact,
            names: Dictionary(named) { first, _ in first }
        ).message
    }
}

/// Asks, once a project was set to done or archived while projects below it are still active, whether to close those
/// too.
struct CloseOfferAlert: ViewModifier {

    // MARK: - Dependencies
    /// Nil while there is none and while it is being carried out.
    let offer: CloseOffer?
    let accept: () -> Void
    let dismiss: () -> Void

    // MARK: - State
    /// A button answered the alert; it stays set until the shared state has taken the offer back, so that a render
    /// before that does not bring the alert up again.
    @State private var isAnswered = false

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .alert(
                Text("project.closeOffer.title", bundle: .module),
                isPresented: Binding(get: { offer != nil && !isAnswered }, set: { if !$0 { isAnswered = true } }),
                presenting: offer
            ) { _ in
                Button(action: accept) {
                    Text("project.closeOffer.confirm", bundle: .module)
                }
                .accessibilityIdentifier(MacCollectionsIdentifiers.closeOfferConfirm)
                Button(role: .cancel, action: dismiss) {
                    Text("project.closeOffer.dismiss", bundle: .module)
                }
            } message: { offer in
                Text("project.closeOffer.message \(offer.count)", bundle: .module)
            }
            .onChange(of: offer) { _, offer in if offer == nil { isAnswered = false } }
    }
}

/// Why the last change of the item was not saved.
private struct WriteFailureAlert: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var store: ItemStore

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(
            Text("item.writeFailed", bundle: .module),
            isPresented: Binding(
                get: { store.state.writeFailure != nil },
                set: { if !$0 { store.send(.dismissWriteFailure) } }
            ),
            presenting: store.state.writeFailure
        ) { _ in
            Button { store.send(.dismissWriteFailure) } label: {
                Text("collection.writeFailed.ok", bundle: .module)
            }
        } message: { failure in
            Text(verbatim: failure.kind.macMessage)
        }
    }
}
