import CoreKit
import MacKit
import SwiftUI

/// The choice of the project another one goes under.
struct MacMoveProjectView: View {

    // MARK: - Dependencies
    let picker: MovePicker
    let send: (CollectionAction.Tree) -> Void
    let close: () -> Void
    @State private var search = ""
    @State private var cursor = 0
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            TextField(text: $search) {
                let format = String(localized: "project.moveUnder.title", bundle: .module)
                Text(verbatim: String(format: format, locale: .current, picker.title))
            }
            .textFieldStyle(.plain)
            .font(.system(size: 16))
            .focused($isFocused)
            .macInitialFocus($isFocused)
            .padding(16)
            .accessibilityIdentifier(MacShellIdentifiers.moveField)
            Divider()
            ScrollViewReader { reader in
                ScrollView {
                    VStack(spacing: 1) {
                        ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                            button(row, isSelected: index == cursor).id(index).onHover { if $0 { cursor = index } }
                        }
                    }
                    .padding(8)
                }
                .onChange(of: cursor) { _, cursor in reader.scrollTo(cursor) }
            }
            .frame(height: 320)
        }
        .onChange(of: search) { _, text in
            cursor = 0
            send(.searchMovePicker(text))
        }
        .background {
            MacPanelKeys { key, _ in
                switch key {
                case .previous: cursor = max(cursor - 1, 0)
                case .next: cursor = min(cursor + 1, max(rows.count - 1, 0))
                case .submit: if rows.indices.contains(cursor) { choose(rows[cursor]) }
                case .tab: break
                case .escape: close()
                }
            }
        }
    }

    // MARK: - Rows
    private struct Row: Identifiable {

        let id: String
        let title: String
        let path: String
        /// Nil is the top level.
        let projectId: String?
    }

    private var rows: [Row] {
        let title = String(localized: "project.topLevel", bundle: .module)
        let offersTop = picker.canClearParent && search.isEmpty
        return (offersTop ? [Row(id: "top", title: title, path: "", projectId: nil)] : []) + picker.candidates.map {
            Row(id: $0.id, title: $0.title, path: $0.path.dropLast().joined(separator: " / "), projectId: $0.id)
        }
    }

    private func button(_ row: Row, isSelected: Bool) -> some View {
        Button { choose(row) } label: {
            HStack(spacing: 8) {
                MacPageIconView(MacPageIcon(symbol: row.projectId == nil ? "arrow.up.to.line" : "folder"), size: 18)
                Text(verbatim: row.title).lineLimit(1)
                Text(verbatim: row.path).foregroundStyle(.tertiary).lineLimit(1)
                Spacer(minLength: 0)
            }
            .font(MacTypography.body)
            .padding(.horizontal, 8)
            .frame(height: 32)
            .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
    }

    private func choose(_ row: Row) {
        if let parent = row.projectId {
            send(.move(projectId: picker.projectId, parentId: parent))
        } else {
            send(.clearParent(projectId: picker.projectId))
        }
        close()
    }
}
