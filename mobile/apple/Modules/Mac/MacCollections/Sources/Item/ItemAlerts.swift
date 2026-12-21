import CoreKit
import Foundation
import MacKit
import SwiftUI

// MARK: - Alerts
extension View {

    /// The questions and refusals of an item, wherever it is changed from: what deleting it reaches, whether to close
    /// the subprojects of a closed project too, and why a change was not saved.
    func itemAlerts(_ store: ItemStore) -> some View {
        modifier(DeletionAlert(store: store))
            .modifier(CloseOfferAlert(store: store))
            .modifier(WriteFailureAlert(store: store))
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
                Button(role: .destructive) { store.send(.deletion(.confirm)) } label: {
                    Text("delete.confirm", bundle: .module)
                }
                .keyboardShortcut(.defaultAction)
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

/// What deleting an item reaches, worded for the confirmation: the item goes to the trash for 30 days, and every
/// collection, nested item, page and taken-over value the deletion touches is named with its number. The subprojects
/// of a project are not deleted with it: it says how many of them become standalone projects.
struct DeletionSummary {

    // MARK: - Dependencies
    let title: String
    let impact: ImpactView
    /// The names of the databases the item is connected to, by their canonical key.
    let names: [String: String]

    // MARK: - Methods
    var message: String {
        var reached = impact.related.map { "\(names[$0.databaseKey ?? ""] ?? $0.databaseKey ?? ""): \($0.count)" }
        reached += counted("delete.nestedItems", impact.nestedItems)
        reached += counted("delete.nestedPages", impact.nestedPages)
        reached += counted("delete.takenOver", impact.takenOverValues)
        reached += counted("delete.series", impact.seriesInstances)
        reached += counted("delete.attachments", impact.attachments)
        reached += counted("delete.hostEvents", impact.hostEvents)
        if impact.subprojects > 0 {
            reached.append(String(localized: "delete.subprojects \(impact.subprojects)", bundle: .module))
        }
        let intro = String(
            format: String(localized: reached.isEmpty ? "delete.introAlone" : "delete.intro", bundle: .module),
            locale: .current,
            title
        )
        return ([intro] + reached).joined(separator: "\n")
    }

    private func counted(_ key: String, _ count: Int) -> [String] {
        guard count > 0 else { return [] }
        let format = Bundle.module.localizedString(forKey: key, value: nil, table: nil)
        return [String(format: format, locale: .current, count)]
    }
}

/// Asks, once a project was set to done or archived while projects below it are still active, whether to close those
/// too.
private struct CloseOfferAlert: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var store: ItemStore
    /// A button answered the alert; it stays set until the shared state has taken the offer back, so that a render
    /// before that does not bring the alert up again.
    @State private var isAnswered = false

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .alert(
                Text("project.closeOffer.title", bundle: .module),
                isPresented: Binding(get: { isOffered && !isAnswered }, set: { if !$0 { isAnswered = true } }),
                presenting: store.state.project?.closeOffer
            ) { _ in
                Button { store.send(.project(.closeSubprojects)) } label: {
                    Text("project.closeOffer.confirm", bundle: .module)
                }
                .accessibilityIdentifier(MacCollectionsIdentifiers.closeOfferConfirm)
                Button(role: .cancel) { store.send(.project(.dismissCloseOffer)) } label: {
                    Text("project.closeOffer.dismiss", bundle: .module)
                }
            } message: { offer in
                Text("project.closeOffer.message \(offer.count)", bundle: .module)
            }
            .onChange(of: isOffered) { _, isOffered in if !isOffered { isAnswered = false } }
    }

    private var isOffered: Bool {
        store.state.project?.closeOffer != nil && store.state.project?.closing == false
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
