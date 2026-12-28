import CoreKit
import DesignSystem
import SwiftUI

/// The pages ended sharings left at a person or company, below the notes; without any there is no section.
struct ReturnedPagesSection: View {

    // MARK: - Dependencies
    let pages: [ReturnedPage]
    let send: (ItemAction) -> Void

    // MARK: - Body
    var body: some View {
        if !pages.isEmpty {
            Section {
                ForEach(pages) { page in
                    Button { send(.navigate(.openReturnedPage(id: page.id))) } label: {
                        HStack {
                            Text(verbatim: page.title)
                            Spacer()
                            Text(verbatim: Self.day(page)).foregroundStyle(Theme.Colors.secondaryText)
                            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .listRowButton()
                    .foregroundStyle(.primary)
                    .accessibilityIdentifier(CollectionsIdentifiers.returnedPagePrefix + page.id)
                }
            } header: {
                Text("people.returned", bundle: .module)
            } footer: {
                Text("people.returned.note", bundle: .module)
            }
        }
    }

    static func day(_ page: ReturnedPage) -> String {
        FieldFormat().day(String(page.createdAt.prefix(10)))
    }
}
