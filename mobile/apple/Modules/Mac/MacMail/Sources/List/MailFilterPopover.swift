import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Narrows the list to a mailbox and to a project, with the switch that leaves out its subprojects. The counts are the
/// number of threads each choice leaves; they come from the server together with the names.
struct MailFilterPopover: View {

    // MARK: - Dependencies
    @ObservedObject var store: MailThreadsStore

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 1) {
                    if store.state.mailboxes.count > 1 || !store.state.search.isEmpty { mailboxes }
                    if store.state.search.isEmpty { projects }
                }
                .padding(MacMetrics.Spacing.small)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: 420)
            .fixedSize(horizontal: false, vertical: true)
            if store.state.projectId != nil && store.state.search.isEmpty {
                Divider()
                footer
            }
        }
    }
}

// MARK: - Subviews
private extension MailFilterPopover {

    @ViewBuilder var mailboxes: some View {
        header("mail.filter.mailbox")
        ForEach(store.state.mailboxes) { mailbox in
            row(mailbox.name, isSelected: store.state.mailboxId == mailbox.id) {
                store.send(.selectMailbox(mailbox.id))
            }
            .accessibilityIdentifier(MacMailIdentifiers.filterMailboxPrefix + mailbox.id)
        }
        Spacer().frame(height: 8)
    }

    @ViewBuilder var projects: some View {
        header("mail.filter.project")
        if !store.state.facets.projects.isEmpty || store.state.facets.phase == .ready {
            row(
                mailText("mail.filter.everything"),
                count: store.state.facets.projectTotal,
                isSelected: store.state.projectId == nil
            ) { store.send(.setProject(nil)) }
            .accessibilityIdentifier(MacMailIdentifiers.filterProjectPrefix + "everything")
            ForEach(projectsByPath) { project in
                row(
                    ProjectPath.text(project.path),
                    color: Color(macHex: project.color) ?? .secondary,
                    count: project.count,
                    isSelected: store.state.projectId == project.id
                ) { store.send(.setProject(project.id)) }
                .accessibilityIdentifier(MacMailIdentifiers.filterProjectPrefix + project.id)
            }
            Text("mail.filter.footer", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.tertiary)
                .padding(MacMetrics.Spacing.small)
                .fixedSize(horizontal: false, vertical: true)
        } else if store.state.facets.phase == .error {
            MacStatusView(.failure(nil) { store.send(.refresh) }).frame(height: 160)
        } else {
            MacStatusView(.loading).frame(height: 80)
        }
    }

    /// The server lists the projects by id; a menu is read by name, with subprojects under their parent.
    var projectsByPath: [MailFilterOption] {
        store.state.facets.projects.sorted {
            ProjectPath.text($0.path).localizedStandardCompare(ProjectPath.text($1.path)) == .orderedAscending
        }
    }

    func header(_ title: LocalizedStringKey) -> some View {
        Text(title, bundle: .module)
            .font(MacTypography.groupHeader)
            .foregroundStyle(.secondary)
            .padding(.horizontal, MacMetrics.Spacing.small)
            .frame(height: 22)
    }

    func row(
        _ title: String,
        color: Color? = nil,
        count: Int? = nil,
        isSelected: Bool,
        pick: @escaping () -> Void
    ) -> some View {
        Button(action: pick) {
            HStack(spacing: 7) {
                Image(systemName: "checkmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(Theme.Colors.appAccent)
                    .opacity(isSelected ? 1 : 0)
                if let color { Circle().fill(color).frame(width: 8, height: 8) }
                Text(verbatim: title).lineLimit(1).truncationMode(.head)
                Spacer(minLength: 4)
                if let count {
                    Text(verbatim: String(count))
                        .font(MacTypography.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, MacMetrics.Spacing.small)
            .frame(height: 26)
            .macRow()
        }
        .buttonStyle(.plain)
        .help(title)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    var footer: some View {
        HStack {
            Toggle(isOn: OnlyThisProjectSwitch.binding(includeSubprojects: store.state.includeSubprojects) {
                store.send(.setIncludeSubprojects($0))
            }) { Text("mail.filter.onlyThis", bundle: .module) }
                .toggleStyle(.checkbox)
                .accessibilityIdentifier(MacMailIdentifiers.filterOnlyThis)
            Spacer(minLength: 0)
            Button { store.send(.clearContext) } label: { Text("mail.filter.clear", bundle: .module) }
                .controlSize(.small)
                .accessibilityIdentifier(MacMailIdentifiers.filterClear)
        }
        .padding(MacMetrics.Spacing.medium)
    }
}
