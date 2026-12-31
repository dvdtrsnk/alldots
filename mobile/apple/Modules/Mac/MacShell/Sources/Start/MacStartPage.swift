import CoreKit
import MacKit
import SwiftUI

/// The page of a new tab: a greeting, the search, what can be made and the pages visited lately.
struct MacStartPage: View {

    // MARK: - Dependencies
    let window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject private var recents: MacRecents
    @ObservedObject private var shortcuts = MacShortcutStore.shared
    @ObservedObject private var overview: ScreenStore<OverviewState, OverviewAction, OverviewTarget>

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel) {
        self.window = window
        self.shell = shell
        recents = shell.recents
        overview = shell.overview
    }

    // MARK: - Body
    var body: some View {
        MacReadingPage(width: 680) {
            VStack(alignment: .leading, spacing: 28) {
                greeting
                search
                creations
                areas
                if !recents.pages.isEmpty { visited }
            }
            .padding(.top, 48)
        }
        .macPage(title: String(localized: "start.title", bundle: .module))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.start)
    }
}

// MARK: - Subviews
private extension MacStartPage {

    var greeting: some View {
        TimelineView(.everyMinute) { timeline in
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: MacGreeting.text(at: timeline.date, name: shell.content?.accountName))
                    .font(MacTypography.pageTitle)
                Text(timeline.date, format: .dateTime.weekday(.wide).day().month(.wide).year())
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
            }
        }
    }

    var search: some View {
        Button { window.showSearch() } label: {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                Text("search.prompt", bundle: .module)
                Spacer()
                if let keys = shortcuts.shortcut(.search)?.display {
                    Text(verbatim: keys).foregroundStyle(.tertiary)
                }
            }
            .font(.system(size: 14))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .frame(height: 42)
            .macCard(radius: 21)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacShellIdentifiers.startSearch)
    }

    var creations: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], alignment: .leading, spacing: 8) {
            ForEach(MacCreation.available(shell.content)) { creation in
                Button { window.create(creation.what) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: creation.symbol).foregroundStyle(.secondary).frame(width: 18)
                        Text(verbatim: creation.title).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .font(MacTypography.body)
                    .padding(.horizontal, 10)
                    .frame(height: 34)
                    .macRow()
                    .overlay {
                        RoundedRectangle(cornerRadius: MacMetrics.Radius.row).strokeBorder(MacColors.separator)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(MacShellIdentifiers.startCreatePrefix + creation.id)
            }
        }
    }

    /// The areas of the app, as in the sidebar.
    var areas: some View {
        VStack(alignment: .leading, spacing: 1) {
            heading("start.areas")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], alignment: .leading, spacing: 1) {
                ForEach(MacShellPlaces.areas(shell)) { place in
                    Button {
                        window.open(place.destination, MacDisposition.requested ?? .current)
                    } label: {
                        HStack(spacing: 10) {
                            MacPageIconView(place.icon, size: 20)
                            Text(verbatim: place.title).lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .font(MacTypography.body)
                        .padding(.horizontal, 8)
                        .frame(height: MacMetrics.tallRowHeight)
                        .macRow()
                    }
                    .buttonStyle(.plain)
                    .contextMenu { MacOpenActions(destination: place.destination, window: window) }
                    .accessibilityIdentifier(MacShellIdentifiers.startAreaPrefix + place.id)
                }
            }
        }
    }

    func heading(_ title: LocalizedStringKey) -> some View {
        Text(title, bundle: .module)
            .font(MacTypography.groupHeader)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 8)
            .padding(.bottom, 4)
    }

    var visited: some View {
        VStack(alignment: .leading, spacing: 1) {
            heading("search.pages")
            ForEach(recents.pages.prefix(10)) { page in
                Button {
                    window.open(page.destination, MacDisposition.requested ?? .current)
                } label: {
                    HStack(spacing: 10) {
                        MacPageIconView(page.displayIcon, size: 20)
                        Text(verbatim: page.displayTitle).lineLimit(1)
                        Spacer(minLength: 0)
                        if page.displayTitle != page.destination.kindTitle {
                            Text(verbatim: page.destination.kindTitle).foregroundStyle(.tertiary)
                        }
                    }
                    .font(MacTypography.body)
                    .padding(.horizontal, 8)
                    .frame(height: MacMetrics.tallRowHeight)
                    .macRow()
                }
                .buttonStyle(.plain)
                .contextMenu { MacOpenActions(destination: page.destination, window: window) }
            }
        }
    }
}

/// The greeting of the start page, by the hour.
enum MacGreeting {

    static func text(
        at date: Date, name: String?, calendar: Calendar = .current,
        isEnglish: Bool = Bundle.module.preferredLocalizations.first == "en"
    ) -> String {
        let greeting = switch calendar.component(.hour, from: date) {
        case 5..<9: String(localized: "start.morning", bundle: .module)
        case 9..<12: String(localized: "start.forenoon", bundle: .module)
        case 12..<18: String(localized: "start.day", bundle: .module)
        default: String(localized: "start.evening", bundle: .module)
        }
        // Only the given name in English; a Czech greeting would need its vocative, so it goes without one.
        guard let name, isEnglish else { return greeting }
        let given = PersonNameComponentsFormatter().personNameComponents(from: name)?.givenName
        return given.map { "\(greeting), \($0)" } ?? greeting
    }
}
