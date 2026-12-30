import CoreKit
import DesignSystem
import SwiftUI

/// The item's own page: its Markdown drawn without syntax, and an editor for it. A page saves against the version it
/// was read at, so a page changed elsewhere meanwhile is refused instead of overwritten.
struct PagePanel: View {

    // MARK: - Dependencies
    let page: PageView
    let placeholder: LocalizedStringKey
    @Binding var isEditing: Bool
    let send: (ItemAction) -> Void

    // MARK: - State
    @Environment(\.spaceControls)
    private var controls
    @Environment(\.markedPage)
    private var markedPage

    // MARK: - Body
    var body: some View {
        if let markedPage {
            markedPage.editor()
        } else {
            preview
        }
    }
}

// MARK: - Marked page
/// The editor of a page that shows what a reply changed in it; the preview draws no marks.
struct MarkedPage {

    let editor: @MainActor () -> AnyView
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry var markedPage: MarkedPage?
}

// MARK: - Subviews
private extension PagePanel {

    var preview: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            content
            if (page.status == .ready || page.status == .saving) && controls.canEdit {
                Button { isEditing = true } label: {
                    Label { Text("page.edit", bundle: .module) } icon: { Image(systemName: "square.and.pencil") }
                }
                .buttonStyle(.borderless)
                .accessibilityIdentifier(CollectionsIdentifiers.pageEditor)
            }
        }
        .sheet(isPresented: $isEditing) {
            PageEditorSheet(markdown: page.markdown) { send(.page(.save($0))) }
        }
    }

    @ViewBuilder var content: some View {
        switch page.status {
        case .loading:
            EmptyView()
        case .error, .conflict:
            VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                Text(FailureKind.message(for: page.failure)).foregroundStyle(Theme.Colors.secondaryText)
                Button { send(.page(.reload)) } label: { Text("page.retry", bundle: .module) }
            }
        case .ready, .saving:
            if page.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(placeholder, bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            } else {
                MarkdownView(markdown: page.markdown)
            }
        }
    }
}
