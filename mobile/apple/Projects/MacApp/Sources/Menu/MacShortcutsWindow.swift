import AppKit
import MacKit
import SwiftUI

/// The keyboard shortcuts of the app and of the page in front, read from the menu bar, which has them all.
@MainActor
final class MacShortcutsWindow {

    // MARK: - Section
    struct Section: Identifiable {

        struct Row: Identifiable {

            let id: Int
            let title: String
            let keys: String
        }

        let id: Int
        let title: String
        let rows: [Row]
    }

    // MARK: - Properties
    private let panel = NSPanel(
        contentRect: NSRect(x: 0, y: 0, width: 420, height: 560),
        styleMask: [.titled, .closable, .resizable, .utilityWindow], backing: .buffered, defer: true
    )

    // MARK: - Methods
    func show(_ menu: NSMenu) {
        panel.isReleasedWhenClosed = false
        panel.title = String(localized: "menu.help.shortcuts")
        panel.contentView = NSHostingView(rootView: MacShortcutsView(sections: Self.sections(of: menu)))
        if !panel.isVisible { panel.center() }
        panel.makeKeyAndOrderFront(nil)
    }

    /// The items of the menu bar that have keys, menu by menu.
    static func sections(of menu: NSMenu) -> [Section] {
        menu.items.enumerated().compactMap { index, item in
            let items = item.submenu?.items.filter { !$0.keyEquivalent.isEmpty && !$0.isHidden } ?? []
            guard !items.isEmpty else { return nil }
            return Section(id: index, title: item.title, rows: items.enumerated().map { row, item in
                let shortcut = MacShortcut(item.keyEquivalent, item.keyEquivalentModifierMask)
                return .init(id: row, title: item.title, keys: shortcut.display)
            })
        }
    }
}

private struct MacShortcutsView: View {

    let sections: [MacShortcutsWindow.Section]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                ForEach(sections) { section in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: section.title).font(MacTypography.groupHeader).foregroundStyle(.secondary)
                        ForEach(section.rows) { row in
                            HStack {
                                Text(verbatim: row.title)
                                Spacer(minLength: 12)
                                Text(verbatim: row.keys).foregroundStyle(.secondary)
                            }
                            .font(MacTypography.body)
                            .frame(minHeight: 22)
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(MacColors.page)
        .accessibilityIdentifier(MacAppIdentifiers.shortcuts)
    }
}
