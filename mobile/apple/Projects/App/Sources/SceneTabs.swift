import CoreKit
import DesignSystem
import NavigatorUI
import SwiftUI

/// The tabs of one signed-in session, each with its own navigation stack, under the root navigator they share.
///
/// The root navigator is this view's state, so it lives as long as the tabs of one session and has exactly one
/// destination provider registered with it. NavigatorUI registers the provider once, with the root navigator the tabs
/// appeared under: under a navigator that replaced it, the pages have no provider. And a second provider cannot be
/// registered with the same navigator: freeing the first one writes to the dictionary that is being written, which
/// crashes.
struct SceneTabs: View {

    // MARK: - Dependencies
    let composition: AppComposition
    @Binding var selectedTab: AppTab
    @Binding var selection: SceneTab
    let showsSempTab: Bool

    // MARK: - State
    @State private var rootNavigator = Navigator(configuration: .init())

    // MARK: - Body
    var body: some View {
        // NavigatorUI keeps the destination provider below in the root navigation state for as long as that state
        // lives. So the tabs are built by a static function, whose closures cannot capture `self`: the root navigation
        // state would keep itself, the composition and its Kotlin SDK alive after the window closes. The provider
        // captures only the composition, which holds no root navigation state, and captures it weakly, because the
        // environment holding the root navigator can outlive the window: AppKit kept a closed macOS window's tab bar
        // environment, root navigator included, alive in SceneLifetimeTests.
        Self.tabs(
            composition,
            rootNavigator: rootNavigator,
            selectedTab: $selectedTab,
            selection: $selection,
            showsSempTab: showsSempTab
        )
    }
}

// MARK: - Subviews
extension SceneTabs {

    /// A link to an item, in the text of a page, opens in the tab in front; any other link stays the system's.
    static func itemLinks(_ composition: AppComposition) -> OpenURLAction {
        OpenURLAction { [weak composition] url in
            guard let composition, let itemId = ItemLink.itemId(of: url) else { return .systemAction }
            let tab = composition.currentTab
            // A page pushed under a sheet left open over the tab would not be seen.
            composition.navigation.leaveSheets(in: tab)
            composition.navigation.showItem(itemId: itemId, databaseKey: nil, from: tab)
            return .handled
        }
    }

    private static func tabs(
        _ composition: AppComposition,
        rootNavigator: Navigator,
        selectedTab: Binding<AppTab>,
        selection: Binding<SceneTab>,
        showsSempTab: Bool
    ) -> some View {
        // The banner sits above the tab view rather than in a top safe-area inset of it: iOS lays the tabs' navigation
        // bars out under such an inset, so the banner covered their buttons.
        VStack(spacing: 0) {
            SyncStatusBanner(viewModel: SyncStatusViewModel(model: composition.models.makeSyncStatus()))
            PauseChipHost(presenter: composition.pause, composition: composition)
            TabView(selection: selection) {
                Tab(value: SceneTab.area(.overview)) {
                    Self.stack(.overview, composition) { OverviewTab.root(composition) }
                } label: {
                    Label("tab.overview", systemImage: "list.bullet.rectangle.fill")
                }
                .accessibilityIdentifier(AppIdentifiers.overviewTab)
                Tab(value: SceneTab.area(.calendar)) {
                    Self.stack(.calendar, composition) { CalendarTab.root(composition) }
                } label: {
                    // SF Symbols has no filled `calendar`, so the app brings its own.
                    Label("tab.calendar", image: "calendar.fill")
                }
                .accessibilityIdentifier(AppIdentifiers.calendarTab)
                Tab(value: SceneTab.area(.journal)) {
                    Self.stack(.journal, composition) { JournalTab.root(composition) }
                } label: {
                    Label("tab.journal", systemImage: "book.fill")
                }
                .accessibilityIdentifier(AppIdentifiers.journalTab)
                // Semp's button, which the system draws apart from the tabs at the trailing end of an iPhone's tab
                // bar. It opens no page: the Semp bubble docks over it (`SempDock`) and takes its touches. Where the
                // tab bar is a sidebar or a top bar (iPad, macOS) the bubble floats and the button is not shown.
                Tab(value: SceneTab.semp, role: SceneTab.sempRole) {
                    Color.clear
                } label: {
                    Label { Text("tab.semp") } icon: { SempButtonIcon() }
                }
                .hidden(!showsSempTab)
                .accessibilityIdentifier(AppIdentifiers.sempTab)
            }
            .adaptiveTabNavigation()
            // A closure, not a method reference: Swift 6.2.1 crashed reabstracting the actor-isolated opaque view
            // method.
            .onNavigationProvidedView(AppDestination.self) { [weak composition] destination in
                if let composition {
                    // Erased: the nested opaque type of the destinations crashed the Swift 6.2.1 compiler here.
                    AnyView(AppScene.destinationView(destination, composition: composition))
                }
            }
            .navigationRoot(rootNavigator)
        }
        .environment(\.openURL, Self.itemLinks(composition))
        .sempOverlay(composition)
        .landsLaunchDot(showsSempTab)
        .onAppear { composition.currentTab = selectedTab.wrappedValue }
        .onChange(of: selectedTab.wrappedValue, initial: true) { _, tab in composition.bannerStyle.select(tab) }
        .onChange(of: selectedTab.wrappedValue) { _, tab in composition.currentTab = tab }
        .environment(\.bannerStyle, composition.bannerStyle)
        .onReceive(composition.navigation.tabRequests) { tab in selectedTab.wrappedValue = tab }
        // The screens of a space the person loses close, for as long as the tabs are on screen.
        .task { await composition.watchLostSpaces() }
        .modifier(LostSpaceNotice(presentation: composition.navigation.lostSpace))
        // Once the first tab is on screen, the other tabs read their content ahead of being opened.
        .task { await prepareOtherTabs(composition) }
        // Signed in: a tapped notification opens.
        .onReceive(composition.notificationArrivals) { composition.openTappedNotification() }
    }

    /// Cancelled when the tabs go away, as on signing out: nothing is made ahead for a session that ended.
    static func prepareOtherTabs(_ composition: AppComposition) async {
        guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
        composition.preparedTabs.prepare(today: IsoDay.today())
    }

    /// One tab's navigation stack around `root`; the stack registers itself with the scene's navigation each time its
    /// root appears.
    static func stack<Root: View>(
        _ tab: AppTab,
        _ composition: AppComposition,
        @ViewBuilder root: @escaping () -> Root
    ) -> some View {
        TabStack(tab: tab, composition: composition, root: root)
    }
}
