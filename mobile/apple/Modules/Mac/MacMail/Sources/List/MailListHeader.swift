import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What is over the list: the search, the quick filters, what the list is narrowed to and the notices about accounts.
struct MailListHeader: View {

    // MARK: - Dependencies
    @ObservedObject var store: MailThreadsStore
    @FocusState.Binding var isSearching: Bool
    /// Whether the list below can be narrowed, which that of the drafts cannot.
    let narrows: Bool
    let toggleFolders: () -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var query = ""
    @State private var isFiltering = false

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 4) {
                Button(action: toggleFolders) { Image(systemName: "sidebar.squares.leading") }
                    .buttonStyle(.macIcon)
                    .macHelp(Text("mail.folders", bundle: .module))
                    .accessibilityIdentifier(MacMailIdentifiers.foldersToggle)
                if narrows { search } else { title }
            }
            if narrows {
                HStack(spacing: 2) {
                    if store.state.search.isEmpty {
                        ForEach(MailListFilter.allCases, id: \.self) { filter in quickFilter(filter) }
                    } else {
                        // A search goes over every box and project; only an account narrows it.
                        Text("mail.search.scope", bundle: .module)
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                            .frame(height: 22)
                    }
                    Spacer(minLength: 0)
                    filterButton
                }
            }
            if isNarrowed { chips }
            ForEach(store.state.reauthorization) { notice in reauthorization(notice) }
            if let line = store.state.remoteSearch.flatMap(remoteSearchLine) {
                Label { Text(verbatim: line) } icon: { Image(systemName: "server.rack") }
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(MacMailIdentifiers.remoteSearch)
            }
            if store.state.actionFailed {
                MailNotice(
                    symbol: "exclamationmark.triangle.fill",
                    text: mailText("mail.failure.title"),
                    detail: MailRefusal.actionMessage(for: store.state.actionRefusal),
                    dismiss: { store.send(.dismissFailure) }
                )
                .accessibilityIdentifier(MacMailIdentifiers.notice)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .onAppear { query = store.state.search }
    }
}

// MARK: - Subviews
private extension MailListHeader {

    /// Whether a project or an account narrows the list; the account of a folder does not count.
    var isNarrowed: Bool {
        store.state.projectId != nil || (store.state.mailboxId != nil && store.state.folderId == nil)
    }

    var title: some View {
        Text("mail.drafts.title", bundle: .module)
            .font(MacTypography.bodyStrong)
            .frame(maxWidth: .infinity, minHeight: 26, alignment: .leading)
    }

    var search: some View {
        HStack(spacing: 5) {
            Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(.secondary)
            TextField(text: $query) { Text("mail.search.short", bundle: .module) }
                .textFieldStyle(.plain)
                .font(MacTypography.body)
                .focused($isSearching)
                .onSubmit {
                    store.send(.search(query))
                    // The keys go to the results.
                    isSearching = false
                }
                .onChange(of: query) { _, new in if new.isEmpty { store.send(.search("")) } }
                .onExitCommand {
                    if query.isEmpty { isSearching = false } else { query = "" }
                }
                .accessibilityIdentifier(MacMailIdentifiers.search)
            if !query.isEmpty {
                Button { query = "" } label: { Image(systemName: "xmark.circle.fill").font(.system(size: 11)) }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .macHelp(Text("mail.search.clear", bundle: .module))
            }
        }
        .padding(.horizontal, 7)
        .frame(height: 26)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: MacMetrics.Radius.small))
        .help(mailText("mail.search.prompt"))
    }

    func quickFilter(_ filter: MailListFilter) -> some View {
        let isSelected = store.state.filter == filter
        return Button { store.send(.selectFilter(filter)) } label: {
            Text(filter.title, bundle: .module)
                .font(MacTypography.caption.weight(isSelected ? .semibold : .regular))
                .foregroundStyle(isSelected ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                .padding(.horizontal, 8)
                .frame(height: 22)
                .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacMailIdentifiers.filterPrefix + filter.identifier)
    }

    var filterButton: some View {
        Button { isFiltering = true } label: {
            Image(systemName: "line.3.horizontal.decrease")
                .foregroundStyle(isNarrowed ? Theme.Colors.appAccent : Color.secondary)
        }
        .buttonStyle(.macIcon)
        .macHelp(Text("mail.filter.title", bundle: .module))
        .accessibilityIdentifier(MacMailIdentifiers.filter)
        .macPopover(isPresented: $isFiltering, width: 320) { MailFilterPopover(store: store) }
    }

    /// What the list is narrowed to; each chip lets go of its part.
    var chips: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let projectId = store.state.projectId {
                let color = store.state.facets.projects.first { $0.id == projectId }?.color
                chip(
                    mailText("mail.chip.project", store.state.projectName ?? mailText("mail.filter.project")),
                    color: Color(macHex: color)
                ) { store.send(.setProject(nil)) }
            }
            if let mailboxId = store.state.mailboxId, store.state.folderId == nil {
                let name = store.state.mailboxes.first { $0.id == mailboxId }?.name
                chip(mailText("mail.chip.mailbox", name ?? ""), color: nil) { store.send(.selectMailbox(mailboxId)) }
            }
        }
    }

    func chip(_ title: String, color: Color?, clear: @escaping () -> Void) -> some View {
        HStack(spacing: 5) {
            Circle().fill(color ?? Theme.Colors.appAccent).frame(width: 7, height: 7)
            Text(verbatim: title).font(MacTypography.caption).lineLimit(1).truncationMode(.middle)
            Button(action: clear) { Image(systemName: "xmark").font(.system(size: 8, weight: .bold)) }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .macHelp(Text(verbatim: mailText("mail.chip.remove", title)))
        }
        .padding(.horizontal, 8)
        .frame(height: 22)
        .background(Color.primary.opacity(0.07), in: .capsule)
        .help(title)
    }

    func reauthorization(_ notice: MailAccountNotice) -> some View {
        MailNotice(
            symbol: "exclamationmark.triangle.fill",
            text: reauthorizationTitle(notice),
            detail: mailText("mail.reauth.reason"),
            action: Text("mail.reauth.open", bundle: .module),
            actionIdentifier: MacMailIdentifiers.reauth,
            perform: { navigator.open(.settings(.internetAccount(id: notice.id))) }
        )
    }

    func reauthorizationTitle(_ notice: MailAccountNotice) -> String {
        guard let date = MailFormatting.date(notice.since) else {
            return mailText("mail.reauth.titleNoTime", notice.name)
        }
        return mailText("mail.reauth.title", notice.name, date.formatted(date: .omitted, time: .shortened))
    }

    /// What the provider search added: the hits the index does not hold yet and the accounts it could not search, or
    /// nil when it added nothing to say.
    func remoteSearchLine(_ summary: MailRemoteSearchSummary) -> String? {
        var parts: [String] = []
        if summary.unindexed > 0 { parts.append(mailText("mail.search.unindexed", summary.unindexed)) }
        if !summary.failedAccounts.isEmpty {
            let unknown = mailText("mail.search.unknownAccount")
            let names = summary.failedAccounts.map { $0.name.isEmpty ? unknown : $0.name }
            parts.append(mailText("mail.search.failed", names.joined(separator: ", ")))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }
}

// MARK: - Filters
private extension MailListFilter {

    var title: LocalizedStringKey {
        switch self {
        case .all: "mail.filter.all"
        case .unread: "mail.filter.unread"
        case .flagged: "mail.filter.flagged"
        }
    }

    var identifier: String {
        switch self {
        case .all: "all"
        case .unread: "unread"
        case .flagged: "flagged"
        }
    }
}
