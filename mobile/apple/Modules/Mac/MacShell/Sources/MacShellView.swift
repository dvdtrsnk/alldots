import CoreKit
import MacKit
import SwiftUI

/// The content of one window of a signed-in person: the sidebar, the page, the peek and the Semp panel.
public struct MacShellView: View {

    // MARK: - Dependencies
    @ObservedObject private var window: MacWindowModel
    private let pages: MacPageFactory

    // MARK: - Init
    public init(window: MacWindowModel, pages: MacPageFactory) {
        self.window = window
        self.pages = pages
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: 0) {
            MacSidebar(window: window)
                .frame(width: 240)
            Divider()
            MacPlaceView(entry: window.current, navigation: window.tabNavigation, window: window)
            if let peek = window.peek {
                Divider()
                MacPlaceView(entry: peek, navigation: window.peekNavigation, window: window)
                    .frame(width: 460)
            }
            if let panel = window.panel {
                Divider()
                MacPlaceView(entry: panel, navigation: window.panelNavigation, window: window)
                    .frame(width: 380)
            }
        }
        .ignoresSafeArea()
        .environment(\.macPages, pages)
        .environment(\.screenModels, pages.models)
        .environment(\.macSempObjects, window.sempObjects)
        .sheet(item: creating) { creating in
            (pages.quickCreate(creating.what) ?? AnyView(MacStatusView(.empty(
                title: Text("create.pending", bundle: .module), symbol: "plus"
            ))))
                .frame(minWidth: 420, minHeight: 160)
                .environment(\.macNavigator, MacNavigator(window.tabNavigation))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.shell)
    }

    private var creating: Binding<Creating?> {
        Binding(get: { window.creating.map(Creating.init) }, set: { window.creating = $0?.what })
    }

    private struct Creating: Identifiable {

        let what: MacQuickCreate
        var id: MacQuickCreate { what }
    }
}

/// One page in its place, with the environment a page reads.
struct MacPlaceView: View {

    // MARK: - Dependencies
    let entry: MacPageEntry
    let navigation: MacPlaceNavigation
    @ObservedObject var window: MacWindowModel
    @Environment(\.macPages)
    private var pages

    // MARK: - Body
    var body: some View {
        let destination = entry.context.destination
        (pages?.view(for: destination) ?? AnyView(MacPlaceholderPage(destination)))
            .environment(\.macPageContext, entry.context)
            .environment(\.macPagePlacement, entry.context.placement)
            .environment(\.macNavigator, MacNavigator(navigation))
            .id(entry.id)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
