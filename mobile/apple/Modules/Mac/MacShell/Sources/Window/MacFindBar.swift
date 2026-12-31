import MacKit
import SwiftUI

/// The search field of a page: what is looked for, where the person is among the matches and the steps between them.
struct MacFindBar: View {

    // MARK: - Dependencies
    @ObservedObject var find: MacFindModel
    let close: () -> Void

    // MARK: - State
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        HStack(spacing: 2) {
            TextField(text: $find.query) { Text("find.placeholder", bundle: .module) }
                .textFieldStyle(.plain)
                .font(MacTypography.body)
                .focused($isFocused)
                // A narrow pane takes from the field, so that the buttons beside it stay in.
                .frame(minWidth: 40, maxWidth: 180)
                .padding(.leading, 10)
                .onSubmit {
                    if NSApp.currentEvent?.modifierFlags.contains(.shift) == true { find.previous() } else {
                        find.next()
                    }
                    isFocused = true
                }
                .onExitCommand(perform: close)
                .accessibilityIdentifier(MacShellIdentifiers.findField)
            Text(verbatim: find.query.isEmpty ? "" : "\(find.current)/\(find.count)")
                .font(MacTypography.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(minWidth: 36, alignment: .trailing)
            button("chevron.up", "find.previous", MacShellIdentifiers.findPrevious, find.previous)
                .disabled(find.current == 0)
            button("chevron.down", "find.next", MacShellIdentifiers.findNext, find.next)
                .disabled(find.current == 0)
            button("xmark", "find.close", MacShellIdentifiers.findClose, close)
        }
        .macButton(.icon)
        .padding(.horizontal, 2)
        .frame(height: MacMetrics.Glass.strip)
        .macGlass(.control)
        .task(id: find.focusRequest) {
            await Task.yield()
            isFocused = true
        }
    }

    private func button(
        _ symbol: String, _ title: LocalizedStringKey, _ identifier: String, _ action: @escaping () -> Void
    ) -> some View {
        Button(action: action) { Image(systemName: symbol) }
            .macHelp(Text(title, bundle: .module))
            .accessibilityIdentifier(identifier)
    }
}
