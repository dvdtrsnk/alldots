import CoreKit
import MacKit
import SwiftUI

/// The pages ended sharings left at a person or company, which only the person sees.
struct ReturnedPagesSection: View {

    // MARK: - Dependencies
    let pages: [ReturnedPage]
    let open: (ReturnedPage) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ItemSectionTitle(title: Text("people.returned", bundle: .module))
            ForEach(pages) { page in
                Button { open(page) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "doc.text").foregroundStyle(.secondary).accessibilityHidden(true)
                        Text(verbatim: page.title).lineLimit(1)
                        Spacer(minLength: 8)
                        Text(verbatim: FieldFormat().day(String(page.createdAt.prefix(10))))
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(height: MacMetrics.rowHeight)
                    .macRow()
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(MacCollectionsIdentifiers.returnedPagePrefix + page.id)
            }
            Text("people.returned.note", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
