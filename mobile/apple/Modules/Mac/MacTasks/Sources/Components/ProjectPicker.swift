import CoreKit
import MacKit
import SwiftUI

/// One choice of a project picker: a project, or with a nil `id` what stands for none or for all of them.
struct ProjectChoice: Identifiable, Equatable {

    // MARK: - Properties
    let id: String?
    let title: String
    var color: String?
    /// It is the root of a shared project.
    var isShared = false
    /// The names above the project, the top-level one first.
    var ancestors: [String] = []
    /// How many tasks the choice leaves, in a filter.
    var count: Int?

    // MARK: - Init
    init(
        _ id: String?,
        title: String,
        color: String? = nil,
        isShared: Bool = false,
        ancestors: [String] = [],
        count: Int? = nil
    ) {
        self.id = id
        self.title = title
        self.color = color
        self.isShared = isShared
        self.ancestors = ancestors
        self.count = count
    }

    init(_ option: TaskFilterOption, showsCount: Bool = false) {
        self.init(
            option.id,
            title: option.title,
            color: option.color,
            isShared: option.isShared,
            ancestors: option.ancestors,
            count: showsCount ? option.count : nil
        )
    }

    init(_ project: ProjectRef) {
        self.init(
            project.id,
            title: project.title,
            color: project.color,
            isShared: project.isShared,
            ancestors: project.ancestors
        )
    }
}

/// The projects to pick one from, searched by the names of their paths.
struct ProjectPicker: View {

    // MARK: - Dependencies
    @Binding var search: String
    /// See `SearchPicker`.
    var answered: String?
    let choices: [ProjectChoice]
    /// Whether the choice with the id is the one that is set; none is for tasks of different projects.
    let isPicked: (String?) -> Bool
    let pick: (String?) -> Void

    // MARK: - Body
    var body: some View {
        SearchPicker(
            search: $search,
            answered: answered,
            prompt: String(localized: "details.project.search", bundle: .module),
            items: choices,
            emptyText: Text("details.project.noMatch", bundle: .module),
            fieldIdentifier: MacTasksIdentifiers.projectSearch,
            rowIdentifier: { MacTasksIdentifiers.projectRowPrefix + ($0.id ?? "none") },
            isPicked: { isPicked($0.id) },
            pick: { pick($0.id) },
            label: label
        )
    }

    private func label(_ choice: ProjectChoice) -> some View {
        HStack(spacing: 8) {
            if choice.id == nil {
                PopoverSymbol(name: "circle.dashed")
            } else {
                ProjectDot(color: choice.color).frame(width: 18)
            }
            ProjectName(name: choice.title, isShared: choice.isShared).layoutPriority(1)
            if !choice.ancestors.isEmpty {
                Text(verbatim: ProjectPath.text(choice.ancestors))
                    .font(MacTypography.caption)
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            if let count = choice.count {
                Spacer(minLength: 4)
                Text(verbatim: count.formatted()).foregroundStyle(.tertiary).monospacedDigit()
            }
        }
        .help(ProjectPath.text(choice.ancestors + [choice.title]))
    }
}

/// The projects of a list that already holds them all.
struct LocalProjectPicker: View {

    // MARK: - Dependencies
    /// The choice that is no project, always offered while nothing is searched.
    let none: ProjectChoice
    let projects: [ProjectChoice]
    let isPicked: (String?) -> Bool
    let pick: (String?) -> Void
    @State private var search = ""

    // MARK: - Body
    var body: some View {
        ProjectPicker(search: $search, choices: shown, isPicked: isPicked, pick: pick)
    }

    private var shown: [ProjectChoice] {
        guard !search.trimmingCharacters(in: .whitespaces).isEmpty else { return [none] + projects }
        return projects.filter { ProjectPath.matches($0.ancestors + [$0.title], search: search) }
    }
}

/// The dot of a project, in its colour or, without one, in that of quiet text.
struct ProjectDot: View {

    // MARK: - Dependencies
    let color: String?

    // MARK: - Body
    var body: some View {
        Circle()
            .fill(Color(macHex: color) ?? Color.secondary)
            .frame(width: 8, height: 8)
            .accessibilityHidden(true)
    }
}
