import AppKit
import CoreKit
import MacKit
import SwiftUI

/// A panel over a scrim in the upper half of the window, for the search and for making something new. A click outside
/// closes it and Escape does too; the keyboard goes back to where it was.
struct MacFloatingPanel<Content: View>: View {

    // MARK: - Dependencies
    let width: CGFloat
    let close: () -> Void
    @ViewBuilder let content: Content
    @State private var isShown = false
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    private var isSmaller: Bool { !isShown && !reduceMotion }

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .top) {
                Color.black.opacity(0.16)
                    .contentShape(.rect)
                    .onTapGesture(perform: close)
                    .accessibilityHidden(true)
                content
                    .frame(width: min(width, proxy.size.width - 48))
                    .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.large))
                    .clipShape(.rect(cornerRadius: MacMetrics.Radius.large))
                    .overlay {
                        RoundedRectangle(cornerRadius: MacMetrics.Radius.large)
                            .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
                            .allowsHitTesting(false)
                    }
                    .shadow(color: .black.opacity(0.28), radius: 30, y: 12)
                    .scaleEffect(isSmaller ? 0.985 : 1, anchor: .top)
                    .padding(.top, max(44, proxy.size.height * 0.12))
                    .frame(maxHeight: .infinity, alignment: .top)
            }
        }
        // A field in a view that cannot be seen takes no keyboard.
        .opacity(isShown ? 1 : 0.01)
        .background { MacFocusKeeper() }
        .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.12)) { isShown = true } }
        .accessibilityAddTraits(.isModal)
    }
}

/// Gives the keyboard back to what had it once this view goes away.
private struct MacFocusKeeper: NSViewRepresentable {

    func makeNSView(context: Context) -> NSView { KeeperView() }

    func updateNSView(_ view: NSView, context: Context) {}

    static func dismantleNSView(_ view: NSView, coordinator: ()) { (view as? KeeperView)?.giveBack() }

    private final class KeeperView: NSView {

        private weak var kept: NSResponder?
        private weak var home: NSWindow?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard let window, home == nil else { return }
            home = window
            kept = window.firstResponder === window ? nil : window.firstResponder
        }

        func giveBack() {
            guard let home, let view = kept as? NSView, view.window === home, !view.isHiddenOrHasHiddenAncestor
            else { return }
            DispatchQueue.main.async { home.makeFirstResponder(view) }
        }
    }
}

/// The content of the quick create panel, which the area that owns the thing gives.
struct MacQuickCreateView: View {

    let what: MacQuickCreate
    let pages: MacPageFactory

    var body: some View {
        if let content = pages.quickCreate(what) {
            content
        } else {
            MacStatusView(.empty(title: Text("create.pending", bundle: .module), symbol: "plus")).frame(height: 160)
        }
    }
}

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
