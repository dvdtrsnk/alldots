import CoreKit
import DesignSystem
import QuickLook
import SwiftUI

/// The line under the title of a health record another member shares: whose it is, and that only they change it.
struct SharedRecordLine: View {

    // MARK: - Dependencies
    let record: SharedRecord

    // MARK: - Body
    var body: some View {
        Label { Text(verbatim: Self.text(record)) } icon: { Image(systemName: "person.2") }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
            .background(.bar)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(CollectionsIdentifiers.sharedRecordLine)
    }

    static func text(_ record: SharedRecord) -> String {
        String(
            format: String(localized: "record.sharedBy %@", bundle: .module),
            locale: .current,
            record.displayName ?? ""
        )
    }
}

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

/// The documents and photos of a shared health record open in the system's preview, from a temporary file that goes
/// when the preview closes.
struct SharedRecordPreview: ViewModifier {

    // MARK: - Dependencies
    let preview: PreviewView?
    let isShared: Bool
    let close: () -> Void

    // MARK: - State
    @State private var url: URL?

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .task(id: isShared ? preview?.status : nil) {
                remove()
                guard isShared, let preview, preview.status == .ready,
                    let data = preview.base64.flatMap({ Data(base64Encoded: $0) }) else { return }
                let name = (preview.filename ?? preview.blobId).replacingOccurrences(of: "/", with: "-")
                url = FilePreviewSheet.writeTemporaryFile(data, named: name)
            }
            .quickLookPreview(
                Binding(get: { url }, set: { if $0 == nil { remove(); close() } })
            )
            .onDisappear { remove() }
    }

    private func remove() {
        guard let shown = url else { return }
        FilePreviewSheet.removeTemporaryFile(shown)
        url = nil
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
