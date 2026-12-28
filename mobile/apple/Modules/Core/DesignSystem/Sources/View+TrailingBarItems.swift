import SwiftUI

extension View {

    /// The trailing items of the screen's navigation bar. Pushed screens put their items here rather than in
    /// `.toolbar`: on iOS the items are in the bar of the push from its first frame and move with the screen, where
    /// a SwiftUI toolbar is handed to the bar only after the screen has been laid out and its buttons fill in once
    /// the push has ended. On macOS they become a toolbar. The title stays with SwiftUI (`navigationTitle`), and
    /// sheets keep `.toolbar`.
    @ViewBuilder
    public func trailingBarItems(_ items: [BarItem]) -> some View {
        #if os(iOS)
            background(TrailingBarItemsBridge(items: items))
        #else
            toolbar {
                PlainToolbarItemGroup(placement: .primaryAction) {
                    ForEach(items, id: \.id) { item in BarItemView(item: item) }
                }
            }
        #endif
    }
}

#if os(macOS)
    // MARK: - macOS rendering
    private struct BarItemView: View {

        let item: BarItem

        var body: some View {
            switch item.kind {
            case .action(let run):
                Button(action: run) { Label(item.label, systemImage: item.systemImage) }
                    .labelStyle(.iconOnly)
                    .tint(item.tint)
                    .disabled(!item.isEnabled)
                    .accessibilityIdentifier(item.id)
            case .menu(let entries):
                Menu {
                    ForEach(entries, id: \.id) { entry in BarMenuEntryView(entry: entry) }
                } label: {
                    Label(item.label, systemImage: item.systemImage)
                }
                .labelStyle(.iconOnly)
                .tint(item.tint)
                .disabled(!item.isEnabled)
                .accessibilityIdentifier(item.id)
            }
        }
    }

    private struct BarMenuEntryView: View {

        let entry: BarMenuEntry

        var body: some View {
            switch entry.kind {
            case .action(let run):
                Button(role: entry.isDestructive ? .destructive : nil, action: run) {
                    if entry.isSelected == true {
                        Label(entry.title, systemImage: "checkmark")
                    } else if let symbol = entry.systemImage {
                        Label(entry.title, systemImage: symbol)
                    } else {
                        Text(verbatim: entry.title)
                    }
                }
                .accessibilityLabel(Text(verbatim: entry.accessibilityLabel ?? entry.title))
            case .group(let inline, let children):
                if inline {
                    Section(entry.title) {
                        ForEach(children, id: \.id) { child in BarMenuEntryView(entry: child) }
                    }
                } else {
                    Menu {
                        ForEach(children, id: \.id) { child in BarMenuEntryView(entry: child) }
                    } label: {
                        if let symbol = entry.systemImage {
                            Label(entry.title, systemImage: symbol)
                        } else {
                            Text(verbatim: entry.title)
                        }
                    }
                }
            }
        }
    }
#endif
