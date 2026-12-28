import CoreKit
import DesignSystem
import NoteEditor
import SwiftUI

/// The layout of a project over the generic item, as the diary lays out a day: sections straight on the page. Its
/// title is in the navigation bar and everything else the project has is in its settings. The page holds the entry to
/// its tasks, on a project of a space the mail of the project, the projects below it, the collections that can
/// point at it, and its notes edited in place. The tasks, the mail and the agent are screens of other features, reached
/// through the router.
struct ProjectContent: View {

    // MARK: - Dependencies
    let state: ItemState
    let header: ItemHeader
    let send: (ItemAction) -> Void
    let show: (ProjectDestination) -> Void
    let makeNote: @MainActor (NoteEditorSource) -> any NoteEditorScreenModel
    /// Opens the subpages linked from the notes.
    let noteRouter: any NoteEditorRouting
    /// The screen's, which shows the check that ends the editing in its bar.
    let noteFocus: NoteEditorFocus
    /// The screen's, whose bar has the settings button.
    @Binding var isShowingSettings: Bool

    // MARK: - State
    /// The sections the person opened or closed from what the page shows by default.
    @State private var flipped: Set<PageSection> = []
    /// Counts the sections the person opened or closed, for their haptic.
    @State private var folds = 0
    @Environment(\.spaceControls)
    private var controls

    /// The sections that open and close.
    enum PageSection: Hashable {
        case subprojects, related, personalLinks

        var isOpenByDefault: Bool { self != .related }
    }

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.large) {
                if header.isShared {
                    SharedProjectLine { show(.sharing) }
                }
                if let parent = state.project?.parent {
                    ProjectParentButton(parent: parent) { show(.project(parent)) }
                }
                ProjectLinkHeading(
                    title: "project.tasks",
                    identifier: CollectionsIdentifiers.projectTasks,
                    open: { show(.tasks) }
                )
                if state.inSpace {
                    ProjectLinkHeading(
                        title: "project.linkedMail",
                        identifier: CollectionsIdentifiers.projectLinkedMail,
                        open: { show(.linkedMail) }
                    )
                }
                relatedSection
                if !state.personalLinks.isEmpty {
                    PersonalLinksSection(
                        groups: state.personalLinks,
                        related: state.related,
                        isOpen: binding(.personalLinks),
                        send: send
                    )
                }
                contentSection
                AttributionSection(state: state)
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.medium)
        }
        .scrollDismissesKeyboard(.interactively)
        .foldFeedback(folds)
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

// MARK: - Names
extension ProjectContent {

    /// The mail of a shared project below a personal one is named after that project, beside the person's own.
    static func title(of collection: RelatedView) -> String {
        collection.projectMail.map { "\(collection.name) \u{00B7} \($0.projectName)" } ?? collection.name
    }
}

// MARK: - Sections
private extension ProjectContent {

    /// The collections that can point at the project, each with the number of its items there; the tasks and the
    /// subprojects are in a group of their own.
    var collections: [RelatedView] {
        state.related.filter {
            $0.databaseKey != DatabaseKey.tasks && $0.databaseKey != DatabaseKey.projects
        }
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
                verbatim: Self.title(of: collection),
                count: Self.badge(of: collection.count),
                level: .two
            ),
            identifier: CollectionsIdentifiers.relatedPrefix + collection.databaseId
        ) { send(
                .navigate(
                    .openRelated(databaseId: collection.databaseId, projectId: collection.projectMail?.projectId)
                )
            ) }
    }

    /// The notes of the project, edited in place under a divider.
    var contentSection: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
            Divider()
            NoteEditorFactory.editor(
                variant: .light,
                focus: noteFocus,
                makeModel: { makeNote(.page(itemId: header.itemId, titleEditable: false)) },
                router: noteRouter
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

// MARK: - Preview
#Preview("Project of an owned space") {
    let header = ItemHeader(
        itemId: "p1",
        databaseId: "projects",
        databaseKey: "projects",
        databaseName: "Projects",
        icon: nil,
        color: nil,
        title: "Garden"
    )
    NavigationStack {
        ProjectContent(
            state: ItemState(phase: .content, header: header, inSpace: true, ownsSpace: true),
            header: header,
            send: { _ in },
            show: { _ in },
            makeNote: { _ in ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .content, maxIndent: 6)) },
            noteRouter: NoSubpagesRouter(),
            noteFocus: NoteEditorFocus(),
            isShowingSettings: .constant(false)
        )
    }
}
