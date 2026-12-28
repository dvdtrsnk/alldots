import CoreKit
import DesignSystem
import SwiftUI

/// "Remove from the project", one row for each project the shared record is shown in here.
struct RecordTakeOutSection: View {

    // MARK: - Dependencies
    let state: ItemState
    let send: (ItemAction) -> Void

    // MARK: - Body
    var body: some View {
        let targets = Self.projects(state)
        if state.sharedRecord?.canRemove == true && !targets.isEmpty {
            Section {
                ForEach(targets, id: \.id) { target in
                    Button(role: .destructive) {
                        send(.edit(.removeTarget(propertyKey: DatabaseKey.projects, targetId: target.id)))
                    } label: {
                        Text("record.takeOut", bundle: .module)
                    }
                    .listRowButton()
                    .foregroundStyle(Theme.Colors.destructive)
                    .accessibilityIdentifier(CollectionsIdentifiers.recordTakeOutPrefix + target.id)
                }
            }
        }
    }

    static func projects(_ state: ItemState) -> [FieldTarget] {
        guard let field = state.fields.first(where: { $0.propertyKey == DatabaseKey.projects }),
            case .targets(let targets) = field.content
        else { return [] }
        return targets
    }
}

// MARK: - Take out question
extension View {

    /// Asks before a health record is taken out of a project for everybody.
    func recordTakeOutAlert(_ question: RecordTakeOut?, send: @escaping (ItemAction) -> Void) -> some View {
        alert(
            Text(verbatim: question.map(RecordTakeOutText.title) ?? ""),
            isPresented: Binding(get: { question != nil }, set: { _ in }),
            presenting: question
        ) { _ in
            Button(role: .destructive) { send(.confirmTakeOut) } label: { Text("record.takeOut", bundle: .module) }
            Button(role: .cancel) { send(.dismissTakeOut) } label: { Text("common.cancel", bundle: .module) }
        } message: { _ in
            Text("record.takeOut.message", bundle: .module)
        }
    }
}

enum RecordTakeOutText {

    static func title(_ question: RecordTakeOut) -> String {
        String(
            format: String(localized: "record.takeOut.title %@", bundle: .module),
            locale: .current,
            question.projectName
        )
    }
}
