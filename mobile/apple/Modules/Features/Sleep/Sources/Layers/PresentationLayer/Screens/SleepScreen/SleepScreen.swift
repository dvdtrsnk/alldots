import CoreKit
import DesignSystem
import SwiftUI

/// The sleep sheet: the plan overview, one night and the pickers, which the shared state selects and the sheet shows as
/// pages pushed on its own navigation stack (the wake settings are one more page, pushed from the overview), and over
/// them the editor of a plan, which shows while the shared state has one. The sheet closes itself (the person's close
/// and done buttons on its root view); going back is the stack's back button or edge swipe, which is a shared intent.
struct SleepScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SleepViewModel
    private let makeWakeSettings: @MainActor () -> any WakeSettingsScreenModel
    @Environment(\.dismiss)
    private var dismiss
    /// The page the sleep sheet is on first, which its stack's root shows; the shared state's `isRoot` names it.
    @State private var rootPage: SleepPage = .main
    /// Whether the wake settings are pushed over the overview.
    @State private var wakeSettingsShown = false
    /// The shortcut trigger whose editor sheet shows.
    @State private var triggerEditing: SleepTriggerEditing?
    /// The shortcut triggers and the Sleep Focus switch the person changed, written by the done button, by pulling the
    /// sheet down, and dropped by the close button.
    @StateObject private var triggerDraft = SleepTriggerDraft()
    /// Whether the sheet already wrote or dropped what the person changed, so that its disappearing does not write it.
    @State private var settled = false
    /// The editor the sheet showed last, so that the sheet keeps its content while it slides away after the shared
    /// state closed the editor.
    @State private var shownEditor: SleepDraft?

    // MARK: - Init
    init(
        viewModel: @autoclosure @escaping () -> SleepViewModel,
        makeWakeSettings: @escaping @MainActor () -> any WakeSettingsScreenModel
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.makeWakeSettings = makeWakeSettings
    }

    // MARK: - Body
    var body: some View {
        NavigationStack(path: stackPath) {
            root
                .navigationDestination(for: SleepStep.self) { step in
                    stepView(step)
                }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SleepIdentifiers.screen)
        .sheet(isPresented: presentation.editor) { editorSheet }
        .sheet(item: $triggerEditing) { editing in
            SleepTriggerEditor(trigger: editing.trigger, isNew: editing.isNew, draft: triggerDraft)
        }
        .alert(
            Text("sleep.save.failed", bundle: .module),
            isPresented: presentation.overviewFailure,
            actions: {
                Button { viewModel.send(.dismissSaveFailure) } label: { Text("sleep.save.dismiss", bundle: .module) }
            },
            message: { Text(FailureKind.sleepMessage(for: viewModel.state.saveFailure)) }
        )
        .onChange(of: state.editor) { _, editor in
            if let editor { shownEditor = editor }
        }
        .onChange(of: state.isRoot, initial: true) { _, isRoot in
            if isRoot { rootPage = state.page }
        }
        .task { await viewModel.observe() }
        .onDisappear(perform: commitChanges)
    }
}

// MARK: - Subviews
private extension SleepScreen {

    var state: SleepState {
        viewModel.state
    }

    var send: (SleepAction) -> Void {
        { [viewModel] in viewModel.send($0) }
    }

    @ViewBuilder var root: some View {
        pageView(rootPage, isRoot: true)
    }

    @ViewBuilder
    func stepView(_ step: SleepStep) -> some View {
        switch step {
        case .page(let page):
            pageView(page, isRoot: false)
        case .wakeSettings:
            WakeSettingsScreen(viewModel: WakeSettingsViewModel(model: makeWakeSettings()), pushed: true)
        }
    }

    /// One page of the sheet with its title and its toolbar; a loading or failed sheet shows its status instead.
    func pageView(_ page: SleepPage, isRoot: Bool) -> some View {
        content(of: page)
            .navigationTitle(title(of: page))
            .inlineNavigationTitle()
            .toolbar { if isRoot { toolbar } }
    }

    @ViewBuilder
    func content(of page: SleepPage) -> some View {
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.sleepMessage(for: failure)), retry: viewModel.retry))
        case .ready:
            self.page(page).allowsHitTesting(!state.saving)
        }
    }

    @ViewBuilder
    func page(_ page: SleepPage) -> some View {
        switch page {
        case .main: SleepMainPage(state: state, send: send, openWakeSettings: { wakeSettingsShown = true },
            triggerEditing: $triggerEditing, triggerDraft: triggerDraft
        )
        case .night: SleepNightPage(state: state, send: send)
        case .remind, .sound, .goal: SleepPickerPage(state: state, send: send)
        }
    }

    /// The pages pushed over the root: where the shared state is, one step at a time from the root, and the wake
    /// settings over the overview. Moving the stack back (the back button, the edge swipe) is a shared `back` per
    /// popped page, or closes the wake settings.
    var stackPath: Binding<[SleepStep]> {
        Binding(
            get: {
                var steps = SleepStep.pages(to: state.page, from: rootPage).map(SleepStep.page)
                if wakeSettingsShown { steps.append(.wakeSettings) }
                return steps
            },
            set: { steps in
                let pushed = SleepStep.pages(to: state.page, from: rootPage).count
                let remaining = steps.filter { $0 != .wakeSettings }.count
                if wakeSettingsShown, !steps.contains(.wakeSettings) { wakeSettingsShown = false }
                for _ in 0..<SleepStep.backs(pushed: pushed, remaining: remaining) { viewModel.send(.back) }
            }
        )
    }

    /// Writes the changed settings and triggers once. The task keeps the view model alive until the write is over,
    /// because the sheet is gone by then and releasing the view model would close the write.
    func commitChanges() {
        guard !settled else { return }
        settled = true
        triggerDraft.commit()
        let viewModel = viewModel
        Task { await viewModel.commitSettings() }
    }

    func discardChanges() {
        settled = true
        viewModel.discardSettings()
        dismiss()
    }

    var presentation: SleepPresentation {
        SleepPresentation(state: state, send: send)
    }

    @ViewBuilder var editorSheet: some View {
        if let draft = state.editor ?? shownEditor {
            SleepScheduleEditor(
                draft: draft,
                saveFailed: presentation.editorFailure,
                saveFailure: state.saveFailure,
                send: send
            )
        }
    }

    func title(of page: SleepPage) -> Text {
        switch page {
        case .main: Text("sleep.title", bundle: .module)
        case .night: nightTitle
        case .remind: Text("sleep.remind.title", bundle: .module)
        case .sound: Text("sleep.sound.title", bundle: .module)
        case .goal: Text("sleep.goal.title", bundle: .module)
        }
    }

    /// Tonight, last night, or just a night, with the evening and the morning it spans.
    var nightTitle: Text {
        guard let night = state.night?.night, let date = SleepFormat.date(of: night) else {
            return Text("sleep.night.other", bundle: .module)
        }
        let calendar = Calendar.current
        let range = SleepFormat.range(of: night).map { " · " + $0 } ?? ""
        let name: Text
        if calendar.isDateInToday(date) {
            name = Text("sleep.night.today", bundle: .module)
        } else if calendar.isDateInYesterday(date) {
            name = Text("sleep.night.last", bundle: .module)
        } else {
            name = Text("sleep.night.other", bundle: .module)
        }
        return Text("\(name)\(Text(range))")
    }

    @ToolbarContentBuilder var toolbar: some ToolbarContent {
        PlainToolbarItem(placement: .cancellationAction) {
            Button(action: discardChanges) {
                Label { Text("sleep.close", bundle: .module) } icon: { Image(systemName: "xmark") }
            }
            .accessibilityIdentifier(SleepIdentifiers.close)
        }
        ToolbarItem(placement: .confirmationAction) {
            Button { commitChanges(); dismiss() } label: { Text("sleep.done", bundle: .module) }
                .accessibilityIdentifier(SleepIdentifiers.done)
        }
    }
}

// MARK: - Steps
/// One page pushed on the stack of the sleep sheet.
enum SleepStep: Hashable {

    case page(SleepPage)
    case wakeSettings

    /// The pages pushed over `root` to reach `page`: the overview is one step in from a night, and a picker is one
    /// step in from the overview.
    static func pages(to page: SleepPage, from root: SleepPage) -> [SleepPage] {
        guard page != root else { return [] }
        switch page {
        case .main, .night: return [.main]
        case .remind, .sound, .goal: return root == .night ? [.main, page] : [page]
        }
    }

    /// The `.back` intents a change of the stack to `remaining` pages sends when `pushed` pages were on it.
    static func backs(pushed: Int, remaining: Int) -> Int {
        max(pushed - remaining, 0)
    }
}

// MARK: - Preview
@MainActor
private func previewScreen(_ state: SleepState) -> some View {
    SleepScreen(
        viewModel: SleepViewModel(model: ScriptedSleepScreenModel(state: state)),
        makeWakeSettings: { ScriptedWakeSettingsScreenModel(state: WakeSettingsState()) }
    )
}

#Preview("Overview") {
    previewScreen(.previewReady)
}

#Preview("Editor") {
    previewScreen(.previewReady.editing(.previewWeekdays))
}

#Preview("Night") {
    previewScreen(.previewReady.opening(.night))
}

#Preview("Loading") {
    previewScreen(SleepState())
}

#Preview("Unavailable") {
    previewScreen(SleepState(phase: .failure(.unavailable)))
}
