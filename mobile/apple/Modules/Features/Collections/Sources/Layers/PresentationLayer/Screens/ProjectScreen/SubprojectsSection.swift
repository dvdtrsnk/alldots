import CoreKit
import DesignSystem
import SwiftUI

/// The projects below a project, each indented by its depth and opening its own detail, with the switch that makes the
/// project's tasks, mail, files and other collections count its own items only. The section lists and opens
/// subprojects and nothing more: a project is put under another in the list of projects.
struct SubprojectsSection: View {

    // MARK: - Dependencies
    let project: ProjectView
    @Binding var isOpen: Bool
    let send: (ItemAction) -> Void
    let open: (String) -> Void

    /// How far each level below the project moves a row to the right, as in the list of projects.
    private static let indent: CGFloat = 16

    // MARK: - Body
    var body: some View {
        if !project.subprojects.isEmpty {
            ProjectSection(
                title: "project.subprojects",
                isMinor: true,
                isOpen: $isOpen,
                identifier: CollectionsIdentifiers.projectSubprojects
            ) {
                VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                    ProjectCard {
                        ForEach(project.subprojects) { line in
                            row(line)
                            Divider().padding(.leading, Theme.Spacing.medium)
                        }
                        Toggle(isOn: ownItemsOnly) { Text("project.onlyThis", bundle: .module) }
                            .padding(.horizontal, Theme.Spacing.medium)
                            .frame(minHeight: Theme.Layout.rowHeight)
                            .accessibilityIdentifier(CollectionsIdentifiers.projectOnlyThis)
                    }
                    Text("project.onlyThis.footer", bundle: .module)
                        .font(.footnote)
                        .foregroundStyle(Theme.Colors.secondaryText)
                        .padding(.horizontal, Theme.Spacing.medium)
                }
            }
        }
    }
}

// MARK: - Subviews
private extension SubprojectsSection {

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
            .padding(.horizontal, Theme.Spacing.medium)
            .frame(minHeight: Theme.Layout.rowHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label(of: line)))
        .accessibilityIdentifier(CollectionsIdentifiers.subprojectPrefix + line.id)
    }

    /// The project's name, with that it is closed when it is, worded as one string so a translation can order it.
    func label(of line: SubprojectLine) -> String {
        guard line.project.closed else { return line.project.title }
        let format = String(localized: "project.subproject.closed", bundle: .module)
        return String(format: format, locale: .current, line.project.title)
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
    ScrollView {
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
            isOpen: .constant(true),
            send: { _ in },
            open: { _ in }
        )
        .padding()
    }
}
