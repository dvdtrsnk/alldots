import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The projects below a project, each indented by its depth, with the button that adds one and the switch that makes
/// the project's tasks, mail, files and other collections count its own items only.
struct SubprojectsSection: View {

    // MARK: - Dependencies
    let projectId: String
    /// The tenant of the project's page.
    var spaceId: String? = nil
    /// The person can only read the project.
    var readOnly = false
    let project: ProjectView
    let send: (ItemAction.Project) -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                ItemSectionTitle(title: Text("project.subprojects", bundle: .module))
                if !readOnly {
                    Button { navigator.create(.project(parentId: projectId, spaceId: spaceId)) } label: {
                        Image(systemName: "plus")
                    }
                    .macButton(.rowIcon)
                    .macHelp(Text("project.newSubproject", bundle: .module))
                    .accessibilityIdentifier(MacCollectionsIdentifiers.subprojectAdd)
                }
                if project.closing { ProgressView().controlSize(.mini) }
                Spacer()
                if !project.subprojects.isEmpty { ownItemsSwitch }
            }
            if !project.subprojects.isEmpty {
                VStack(spacing: 0) {
                    ForEach(project.subprojects) { SubprojectRow(line: $0, readOnly: readOnly) }
                }
                    .padding(.leading, -8)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.subprojects)
    }

    private var ownItemsSwitch: some View {
        Toggle(isOn: OnlyThisProjectSwitch.binding(includeSubprojects: project.includeSubprojects) {
            send(.setIncludeSubprojects($0))
        }) {
            Text("project.onlyThis", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
        }
        .toggleStyle(.switch)
        .controlSize(.mini)
        .disabled(readOnly)
        .help(Text("project.onlyThis.footer", bundle: .module))
        .accessibilityIdentifier(MacCollectionsIdentifiers.onlyThisProject)
    }
}

private struct SubprojectRow: View {

    // MARK: - Dependencies
    let line: SubprojectLine
    let readOnly: Bool
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        Button { navigator.follow(destination) } label: {
            HStack(spacing: 8) {
                Image(systemName: line.project.closed ? "checkmark.circle" : "folder")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Color(macHex: line.project.color) ?? .secondary)
                    .frame(width: 16)
                Text(verbatim: line.project.title)
                    .font(MacTypography.body)
                    .foregroundStyle(line.project.closed ? .secondary : .primary)
                    .strikethrough(line.project.closed, color: .secondary)
                    .lineLimit(1)
                if line.project.isShared { SharedProjectMark().fixedSize() }
                Spacer(minLength: 0)
            }
            .padding(.leading, 8 + CGFloat(line.depth - 1) * 20)
            .padding(.trailing, 8)
            .frame(height: MacMetrics.rowHeight)
            .macRow()
        }
        .buttonStyle(.plain)
        .help(line.project.title)
        .accessibilityLabel(Text(verbatim: label))
        .accessibilityIdentifier(MacCollectionsIdentifiers.subprojectPrefix + line.id)
        .contextMenu {
            Button { navigator.open(destination, .newTab) } label: {
                Text("collection.openInTab", bundle: .module)
            }
            Button { navigator.open(destination, .peek) } label: {
                Text("table.openAside", bundle: .module)
            }
            if !readOnly {
                Divider()
                Button { navigator.create(.project(parentId: line.id, spaceId: line.project.spaceId)) } label: {
                    Text("project.newSubproject", bundle: .module)
                }
            }
        }
    }

    private var destination: MacDestination { .project(id: line.id, spaceId: line.project.spaceId) }

    private var label: String {
        var label = line.project.title
        if line.project.closed {
            label = String(
                format: String(localized: "project.subproject.closed", bundle: .module), locale: .current, label
            )
        }
        guard line.project.isShared else { return label }
        return label + ", " + String(localized: "project.shared", bundle: .module)
    }
}
