import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A time of day to type: `9`, `930`, `9.30` and `9:30` all work. The arrows move it by a quarter of an hour, and a
/// secondary click offers the usual times of the day. What is no time goes back to what the field showed. What is typed
/// counts when the field is left, and also when it goes away; an owner that gives `typed` counts it by itself then.
struct TimeField: View {

    // MARK: - Part
    /// Which end of the time the field holds.
    enum Part: CaseIterable {

        case start, end

        var title: String {
            switch self {
            case .start: String(localized: "tasks.time.start", bundle: .module)
            case .end: String(localized: "tasks.time.end", bundle: .module)
            }
        }
    }

    // MARK: - Dependencies
    let part: Part
    /// `HH:mm`; nil shows the placeholder.
    let time: String?
    let identifier: String
    var typed: Binding<String?>?
    let set: (String) -> Void

    // MARK: - State
    @State private var ownTyped: String?
    @State private var isFocused = false

    // MARK: - Body
    var body: some View {
        WritingField(
            text: Binding(get: { text.wrappedValue ?? shown }, set: { text.wrappedValue = $0 }),
            placeholder: "–:––",
            style: .init(hasDigitsOfOneWidth: true, hugsText: true),
            isFocused: $isFocused,
            keys: .init(onReturn: commit, onEscape: cancel, onArrow: step),
            selectsAll: true,
            label: part.title,
            identifier: identifier
        )
        .padding(.horizontal, 7)
        .frame(minWidth: 50, minHeight: 24)
        .background(
            Color.primary.opacity(isFocused ? 0 : MacMetrics.Fill.hover),
            in: .rect(cornerRadius: MacMetrics.Radius.small)
        )
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.small)
                .strokeBorder(Theme.Colors.appAccent.opacity(0.5), lineWidth: isFocused ? 2 : 0)
        }
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .contextMenu {
            ForEach(TaskTimeChoice.allCases, id: \.time) { choice in Button(choice.title) { pick(choice.time) } }
        }
        .onChange(of: isFocused) { _, focused in if !focused { apply() } }
        .macSavesOnLeaving { if typed == nil { apply() } }
    }
}

// MARK: - Actions
private extension TimeField {

    /// What is typed and not applied yet.
    var text: Binding<String?> { typed ?? $ownTyped }

    var shown: String { time.map(WorkFormatting.clock) ?? "" }

    func commit() {
        apply()
        isFocused = false
    }

    func cancel() {
        text.wrappedValue = nil
        isFocused = false
    }

    /// Sets a usual time, which takes the place of what is typed.
    func pick(_ time: String) {
        text.wrappedValue = nil
        set(time)
    }

    func apply() {
        guard let pending = text.wrappedValue else { return }
        text.wrappedValue = nil
        if let new = TypedTime.parse(pending), new != time { set(new) }
    }

    func step(_ direction: Int) -> Bool {
        let base = text.wrappedValue.flatMap(TypedTime.parse) ?? time ?? "09:00"
        text.wrappedValue = nil
        set(TypedTime.stepped(base, by: -direction * 15))
        return true
    }
}
