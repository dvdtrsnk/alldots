import CoreKit
import DesignSystem
import SwiftUI

/// The projects below a project, each indented by its depth and opening its own detail, with the switch that makes the
/// project's tasks, mail, files and other collections count its own items only. The section lists and opens
/// subprojects and nothing more: a project is put under another in the list of projects.
struct SubprojectsSection: View {

    // MARK: - Dependencies
    let project: ProjectView
    let send: (ItemAction) -> Void
    let open: (String) -> Void

    /// How far each level below the project moves a row to the right, as in the list of projects.
    private static let indent: CGFloat = 16

    // MARK: - Body
    var body: some View {
        if !project.subprojects.isEmpty {
            Section {
                ForEach(project.subprojects) { line in row(line) }
                Toggle(isOn: ownItemsOnly) { Text("project.onlyThis", bundle: .module) }
                    .accessibilityIdentifier(CollectionsIdentifiers.projectOnlyThis)
            } header: {
                header
            } footer: {
                Text("project.onlyThis.footer", bundle: .module)
            }
        }
    }
}

// MARK: - Subviews
private extension SubprojectsSection {

    var header: some View {
        HStack {
            Text("project.subprojects", bundle: .module)
            if project.closing { ProgressView().controlSize(.small) }
        }
        .accessibilityIdentifier(CollectionsIdentifiers.projectSubprojects)
    }

    func row(_ line: SubprojectLine) -> some View {
        Button { open(line.id) } label: {
            HStack(spacing: Theme.Spacing.small) {
                Circle()
                    .fill(Color(hex: line.project.color) ?? Theme.Colors.accent)
                    .frame(width: 10, height: 10)
                Text(line.project.title)
                    .foregroundStyle(line.project.closed ? Theme.Colors.secondaryText : Color.primary)
                Spacer(minLength: 0)
                if line.project.closed {
                    Image(systemName: "checkmark.circle").foregroundStyle(Theme.Colors.secondaryText)
                }
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
            }
            .padding(.leading, Self.indent * CGFloat(line.depth - 1))
            .contentShape(Rectangle())
        }
        .listRowButton()
        .foregroundStyle(.primary)
        .accessibilityLabel(Text(label(of: line)))
        .accessibilityValue(Text(level(of: line)))
        .accessibilityIdentifier(CollectionsIdentifiers.subprojectPrefix + line.id)
    }

    /// The project's name, with that it is closed when it is, worded as one string so a translation can order it.
    func label(of line: SubprojectLine) -> String {
        guard line.project.closed else { return line.project.title }
        let format = String(localized: "project.subproject.closed", bundle: .module)
        return String(format: format, locale: .current, line.project.title)
    }

    /// The level in the tree, counted from the top-level project as the list of projects counts it.
    func level(of line: SubprojectLine) -> String {
        String(format: String(localized: "collection.tree.level", bundle: .module), locale: .current, line.depth + 1)
    }

    /// The switch is on for "Only this project", which is the project not standing for its subprojects.
    var ownItemsOnly: Binding<Bool> {
        Self.ownItemsOnly(of: project, send: send)
    }
}

// MARK: - Switch
extension SubprojectsSection {

    /// The binding of the switch of `project`: what it shows, and the action that its being turned on or off sends.
    static func ownItemsOnly(of project: ProjectView, send: @escaping (ItemAction) -> Void) -> Binding<Bool> {
        OnlyThisProjectSwitch.binding(includeSubprojects: project.includeSubprojects) {
            send(.project(.setIncludeSubprojects($0)))
        }
    }
}

// MARK: - Preview
#Preview {
    List {
        SubprojectsSection(
            project: ProjectView(
                parent: nil,
                subprojects: [
                    SubprojectLine(
                        project: ProjectLine(id: "b", title: "Painting", color: "#34C759", closed: false),
                        depth: 1
                    ),
                    SubprojectLine(project: ProjectLine(id: "c", title: "Kitchen", color: nil, closed: true), depth: 2)
                ],
                includeSubprojects: true,
                closeOffer: nil,
                closing: false
            ),
            send: { _ in },
            open: { _ in }
        )
    }
}
