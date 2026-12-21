import CoreKit
import DesignSystem
import NoteEditor
import SwiftUI

/// The layout of a project over the generic item, as the diary lays out a day: sections straight on the page. Its
/// title is in the navigation bar and everything else the project has is in its settings. The page holds the entry to
/// its tasks, the projects below it, the collections that can point at it, and its notes edited in place. The tasks,
/// the mail and the agent are screens of other features, reached through the router.
struct ProjectContent: View {

    // MARK: - Dependencies
    let state: ItemState
    let header: ItemHeader
    let send: (ItemAction) -> Void
    let show: (ProjectDestination) -> Void
    let makeNote: @MainActor (NoteEditorSource) -> any NoteEditorScreenModel

    // MARK: - State
    @State private var isShowingSettings = false
    /// The sections the person opened or closed from what the page shows by default.
    @State private var flipped: Set<PageSection> = []
    /// Set while the notes are edited or their blocks are selected: the page then offers the check that ends it.
    @StateObject private var noteFocus = NoteEditorFocus()
    /// Counts the sections the person opened or closed, for their haptic.
    @State private var folds = 0

    /// The sections that open and close.
    enum PageSection: Hashable {
        case subprojects, related

        var isOpenByDefault: Bool { self != .related }
    }

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.large) {
                if let parent = state.project?.parent {
                    ProjectParentButton(parent: parent) { show(.project(parent.id)) }
                }
                ProjectLinkHeading(
                    title: "project.tasks",
                    identifier: CollectionsIdentifiers.projectTasks,
                    open: { show(.tasks) }
                )
                relatedSection
                contentSection
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.medium)
        }
        .scrollDismissesKeyboard(.interactively)
        .foldFeedback(folds)
        .toolbar {
            if noteFocus.isActive {
                ToolbarItem(placement: .primaryAction) { NoteFocusDoneButton(focus: noteFocus) }
            } else {
                PlainToolbarItem(placement: .primaryAction) {
                    Button { isShowingSettings = true } label: { Image(systemName: "slider.horizontal.3") }
                        .accessibilityLabel(Text("project.settings", bundle: .module))
                        .accessibilityIdentifier(CollectionsIdentifiers.projectSettings)
                }
            }
        }
        .noteFormatBar(noteFocus)
        .closeOfferAlert(state.project, isEnabled: !isShowingSettings, send: send)
        .sheet(isPresented: $isShowingSettings) {
            ProjectSettingsSheet(
                state: state,
                send: send,
                close: { isShowingSettings = false },
                openMailSignals: {
                    isShowingSettings = false
                    show(.mailSignals)
                },
                openAgent: {
                    isShowingSettings = false
                    show(.agent)
                }
            )
        }
    }
}

// MARK: - Sections
private extension ProjectContent {

    /// The collections that can point at the project, each with the number of its items there; the tasks and the
    /// subprojects are in a group of their own.
    var collections: [RelatedView] {
        state.related.filter { $0.databaseKey != DatabaseKey.tasks && $0.databaseKey != DatabaseKey.projects }
    }

    var hasSubprojects: Bool { !(state.project?.subprojects.isEmpty ?? true) }

    @ViewBuilder var relatedSection: some View {
        if !collections.isEmpty || hasSubprojects {
            ProjectSection(
                title: "item.related",
                isOpen: binding(.related),
                identifier: CollectionsIdentifiers.projectRelated
            ) {
                VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
                    if let project = state.project {
                        SubprojectsSection(
                            project: project,
                            isOpen: binding(.subprojects),
                            send: send,
                            open: { show(.project($0)) }
                        )
                    }
                    ForEach(collections) { collection in relatedRow(collection) }
                }
            }
        }
    }

    /// What the badge of a related collection shows: its number of items, nothing for a collection with none.
    static func badge(of total: Int) -> Int? {
        total == 0 ? nil : total
    }

    func relatedRow(_ collection: RelatedView) -> some View {
        ProjectLinkHeading(
            heading: ProjectHeading(
                verbatim: collection.name,
                count: Self.badge(of: collection.count),
                level: .two
            ),
            identifier: CollectionsIdentifiers.relatedPrefix + collection.databaseId
        ) { send(.navigate(.openRelated(databaseId: collection.databaseId))) }
    }

    /// The notes of the project, edited in place under a heading that does not fold.
    var contentSection: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
            Divider()
            ProjectHeading(title: "project.content")
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(CollectionsIdentifiers.projectContent)
            NoteEditorFactory.editor(
                variant: .light,
                focus: noteFocus,
                makeModel: { makeNote(.page(itemId: header.itemId, titleEditable: false)) },
                router: NoSubpagesRouter()
            )
            .id(header.itemId)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Whether `section` is open: as the page shows it by default, unless the person flipped it.
    func binding(_ section: PageSection) -> Binding<Bool> {
        Binding(
            get: { flipped.contains(section) != section.isOpenByDefault },
            set: { isOpen in
                folds += 1
                if isOpen == section.isOpenByDefault { flipped.remove(section) } else { flipped.insert(section) }
            }
        )
    }
}
