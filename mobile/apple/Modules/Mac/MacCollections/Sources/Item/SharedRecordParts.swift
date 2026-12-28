import CoreKit
import MacKit
import SwiftUI

// MARK: - Header
extension ItemHeader {

    /// The header with its title read-only also when `isLocked`.
    func locked(_ isLocked: Bool) -> ItemHeader {
        guard isLocked else { return self }
        return ItemHeader(
            itemId: itemId, databaseId: databaseId, databaseKey: databaseKey, databaseName: databaseName,
            icon: icon, color: color, title: title, readOnly: true, isShared: isShared
        )
    }
}

/// Under the title of a health record another member shares: whose it is, and that only they change it.
struct SharedRecordLine: View {

    let record: SharedRecord

    var body: some View {
        Label {
            Text(verbatim: sentence)
                .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "person.2")
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacCollectionsIdentifiers.sharedRecordLine)
    }

    private var sentence: String {
        guard let name = record.displayName else {
            return String(localized: "record.sharedBy.unnamed", bundle: .module)
        }
        return String(
            format: String(localized: "record.sharedBy %@", bundle: .module), locale: .current, name
        )
    }
}

// MARK: - Take out
extension View {

    /// Asks before a health record is taken out of a project for everybody.
    func recordTakeOutAlert(_ store: ItemStore) -> some View {
        alert(
            Text(verbatim: store.state.question.map {
                String(
                    format: String(localized: "record.takeOut.title %@", bundle: .module), locale: .current,
                    $0.projectName
                )
            } ?? ""),
            // Only the buttons answer.
            isPresented: Binding(get: { store.state.question != nil }, set: { _ in }),
            presenting: store.state.question
        ) { _ in
            Button(role: .destructive) { store.write(.confirmTakeOut) } label: {
                Text("record.takeOut.confirm", bundle: .module)
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.recordTakeOutConfirm)
            Button(role: .cancel) { store.send(.dismissTakeOut) } label: {
                Text("delete.cancel", bundle: .module)
            }
        } message: { _ in
            Text("record.takeOut.message", bundle: .module)
        }
    }
}
