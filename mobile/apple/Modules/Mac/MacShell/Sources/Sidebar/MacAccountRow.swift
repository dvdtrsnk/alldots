import CoreKit
import MacKit
import SwiftUI

/// The person the app is signed in as, with the menu of the account, and the button that makes something new.
struct MacAccountRow: View {

    // MARK: - Dependencies
    let window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject private var overview: ScreenStore<OverviewState, OverviewAction, OverviewTarget>
    @State private var showsMenu = false
    @State private var confirmsSignOut = false

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel) {
        self.window = window
        self.shell = shell
        overview = shell.overview
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 2) {
            Button { showsMenu = true } label: {
                HStack(spacing: 8) {
                    avatar
                    Text(verbatim: name).font(MacTypography.bodyStrong).lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 6)
                .frame(height: 32)
                .macRow(isSelected: showsMenu)
            }
            .buttonStyle(.plain)
            .macPopover(isPresented: $showsMenu, width: 250) { menu }
            .accessibilityLabel(Text(verbatim: label))
            .accessibilityIdentifier(MacShellIdentifiers.account)
            newMenu
        }
        .confirmationDialog(
            Text("account.signOut.confirm", bundle: .module), isPresented: $confirmsSignOut, titleVisibility: .visible
        ) {
            Button(role: .destructive) { shell.signOut() } label: { Text("account.signOut", bundle: .module) }
        } message: {
            if let lost = Self.lost(in: shell.sync.state) { Text(verbatim: lost) }
        }
    }
}

// MARK: - Subviews
private extension MacAccountRow {

    var avatar: some View {
        Text(verbatim: MacInitials.text(name: shell.content?.accountName, email: shell.content?.accountEmail) ?? "•")
            .font(.system(size: 9.5, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: 22, height: 22)
            .background(Color.indigo, in: .circle)
            .overlay(alignment: .topTrailing) {
                if problems > 0 {
                    Circle().fill(.red).frame(width: 8, height: 8).offset(x: 2, y: -2)
                }
            }
    }

    var newMenu: some View {
        Menu {
            ForEach(MacCreation.available(shell.content)) { creation in
                Button { window.create(creation.what) } label: {
                    Label { Text(verbatim: creation.title) } icon: { Image(systemName: creation.symbol) }
                }
            }
        } label: {
            Image(systemName: "square.and.pencil")
        }
        .menuStyle(.button)
        .menuIndicator(.hidden)
        .macButton(.icon)
        .fixedSize()
        .macHelp(Text("sidebar.new", bundle: .module))
        .accessibilityIdentifier(MacShellIdentifiers.new)
    }

    var menu: some View {
        VStack(alignment: .leading, spacing: 1) {
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: name).font(MacTypography.bodyStrong)
                if let email = shell.content?.accountEmail, email != name {
                    Text(verbatim: email).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            Divider().padding(.vertical, 4)
            item("gearshape", "account.settings", shortcut: "⌘,") { window.open(.settings()) }
            item("waveform.path.ecg", "account.sempStatus", problems: problems) { window.open(.semp(.status)) }
            item("trash", "account.trash") { window.open(.trash) }
            Divider().padding(.vertical, 4)
            item("rectangle.portrait.and.arrow.right", "account.signOut") { confirmsSignOut = true }
        }
        .padding(6)
        .focusEffectDisabled()
    }

    func item(
        _ symbol: String,
        _ title: LocalizedStringKey,
        shortcut: String? = nil,
        problems: Int = 0,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            showsMenu = false
            action()
        } label: {
            HStack(spacing: 8) {
                Image(systemName: symbol).foregroundStyle(.secondary).frame(width: 18)
                Text(title, bundle: .module)
                Spacer(minLength: 0)
                if let shortcut { Text(verbatim: shortcut).foregroundStyle(.tertiary) }
                if problems > 0 {
                    Text(problems, format: .number).foregroundStyle(.red).fontWeight(.semibold)
                }
            }
            .padding(.horizontal, 8)
            .frame(height: MacMetrics.rowHeight)
            .macRow()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacShellIdentifiers.accountPrefix + symbol)
    }
}

// MARK: - Content
private extension MacAccountRow {

    var name: String { shell.content?.accountName ?? shell.content?.accountEmail ?? "Alldots" }

    var problems: Int { shell.content?.problemCount ?? 0 }

    var label: String {
        guard problems > 0 else { return name }
        return name + ", " + String(
            format: String(localized: "account.problems", bundle: .module), locale: .current, problems
        )
    }
}

// MARK: - Sign-out question
extension MacAccountRow {

    /// What the question before a sign-out says of the changes it would delete, nil when there are none.
    static func lost(in state: SyncStatusState) -> String? {
        guard state.lostOnSignOut > 0 else { return nil }
        return String(
            format: String(localized: "account.signOut.unsent", bundle: .module), locale: .current, state.lostOnSignOut
        )
    }
}

/// The letters of the avatar: the initials of the display name as the person's locale abbreviates it, or of the first
/// two words of the address before the `@`.
enum MacInitials {

    static func text(name: String?, email: String?) -> String? {
        if let name, let initials = abbreviated(name) { return initials }
        let words = (email ?? "").prefix { $0 != "@" }.split { !$0.isLetter && !$0.isNumber }
        if words.count > 1 { return words.prefix(2).compactMap(\.first).map(String.init).joined().uppercased() }
        return words.first.map { $0.prefix(2).uppercased() }
    }

    private static func abbreviated(_ name: String) -> String? {
        let formatter = PersonNameComponentsFormatter()
        guard let parts = formatter.personNameComponents(from: name) else { return nil }
        formatter.style = .abbreviated
        let initials = formatter.string(from: parts)
        return initials.isEmpty ? nil : initials
    }
}
