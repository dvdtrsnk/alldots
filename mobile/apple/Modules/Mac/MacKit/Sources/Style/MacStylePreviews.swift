import DesignSystem
import SwiftUI

/// Every component of the control layer and of the content, over the page and over something colourful.
struct MacStyleGallery: View {

    // MARK: - Dependencies
    var isColourful = false
    @State private var query = "Alldots"
    @State private var empty = ""
    @State private var tab = 0

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            controls
            fields
            segments
            buttons
            chips
            cards
            bars
            panel
        }
        .font(MacTypography.body)
        .padding(24)
        .frame(width: 640, alignment: .leading)
        .background { backdrop.ignoresSafeArea() }
    }
}

// MARK: - Subviews
private extension MacStyleGallery {

    @ViewBuilder var backdrop: some View {
        if isColourful {
            let colors: [Color] = [.red, .yellow, .green, .blue, .white, .black]
            HStack(spacing: 0) { ForEach(0..<18, id: \.self) { colors[$0 % colors.count] } }
        } else {
            MacColors.page
        }
    }

    var controls: some View {
        GlassEffectContainer(spacing: 0) {
            HStack(spacing: 8) {
                MacGlassGroup { icon("chevron.left") }
                MacGlassGroup {
                    icon("line.3.horizontal.decrease")
                    icon("plus")
                    icon("trash").disabled(true)
                    Menu { Button("Duplicate") {} } label: { Image(systemName: "ellipsis") }
                        .menuStyle(.button)
                        .menuIndicator(.hidden)
                        .fixedSize()
                    Button("Record") {}.macButton(.glass).macApart()
                }
                Button {} label: { Image(systemName: "sparkles") }
                    .macButton(.glassIcon)
            }
        }
    }

    var fields: some View {
        HStack(spacing: 12) {
            MacSearchField(text: $query, prompt: "Search")
            MacSearchField(text: $empty, prompt: "Search")
        }
        .frame(width: 420)
    }

    var segments: some View {
        HStack(spacing: 12) {
            Picker("Tabs", selection: $tab) {
                ForEach(Array(["Today", "Upcoming", "Someday"].enumerated()), id: \.offset) { index, name in
                    Text(verbatim: name).tag(index)
                }
            }
            .macSegments()
            scopes
        }
    }

    var scopes: some View {
        HStack(spacing: 2) {
            Toggle("All", isOn: .constant(true))
            Toggle("Tasks", isOn: .constant(false))
        }
        .toggleStyle(.button)
        .macButton(.quiet)
    }

    var buttons: some View {
        HStack(spacing: 8) {
            Button("Save") {}.macButton(.primary)
            Button("Save") {}.macButton(.primary).disabled(true)
            Button("Cancel") {}.macButton(.second())
            Button("Delete") {}.macButton(.second(tint: Theme.Colors.destructive))
            Button("Cancel") {}.macButton(.second()).disabled(true)
            Button("Quiet") {}.macButton(.quiet)
        }
    }

    var chips: some View {
        HStack(spacing: 6) {
            Text(verbatim: "Filter").macChip()
            Text(verbatim: "Chosen").macChip(isSelected: true)
            Text(verbatim: "Work").macChip(tint: .orange)
            Text(verbatim: "Chosen").macChip(tint: .orange, isSelected: true)
            Label { Text(verbatim: "Person") } icon: { Image(systemName: "person.fill") }
                .macChip(tint: Theme.Colors.appAccent)
            chipMenu
            MacKeyCap("⏎")
            MacKeyCap("⌘⏎")
            MacKeyCap("esc")
        }
    }

    var chipMenu: some View {
        Menu("Project") { Button("Work") {} }.menuStyle(.button).macButton(.chip()).fixedSize()
    }

    var cards: some View {
        HStack(alignment: .top, spacing: 12) {
            Text(verbatim: "A card of the content").padding(12).macCard()
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: "A row at rest").padding(8).macRow()
                Text(verbatim: "A selected row").padding(8).macRow(isSelected: true)
            }
            .padding(6)
            .macCard(radius: MacMetrics.Radius.large)
            Text(verbatim: "Dragged").padding(12).macCard().macShadow(.drag)
        }
    }

    var bars: some View {
        VStack(alignment: .leading, spacing: 12) {
            MacFloatingBar {
                Text(verbatim: "3 selected")
                Button("Move") {}.macButton(.quiet)
                Button("Archive") {}.macButton(.quiet)
            }
            MacFloatingBar {
                Text(verbatim: "The change could not be saved, because the server is not available. It stays here.")
                    .fixedSize(horizontal: false, vertical: true)
                Button("Close") {}.macButton(.quiet)
            }
            .frame(width: 380)
        }
    }

    var panel: some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 10) {
                MacSearchField(text: $empty, prompt: "Search")
                scopes
                HStack(spacing: 6) {
                    chipMenu
                    Text(verbatim: "Filter").macChip()
                    Text(verbatim: "Chosen").macChip(isSelected: true)
                    MacKeyCap("⏎")
                }
                Text(verbatim: "Secondary text on a panel").foregroundStyle(.secondary)
                HStack {
                    Button("Cancel") {}.macButton(.second())
                    Button("Save") {}.macButton(.primary)
                }
            }
            .padding(16)
            .frame(width: 320)
            .macGlass(.panel, in: .rect(cornerRadius: MacMetrics.Radius.palette))
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: "Inbox").padding(8).frame(width: 160, alignment: .leading).macRow(isSelected: true)
                Text(verbatim: "Calendar").padding(8).frame(width: 160, alignment: .leading).macRow()
            }
            .padding(8)
            .macGlass(.sidebar, in: .rect(cornerRadius: MacMetrics.Radius.large))
        }
    }

    func icon(_ symbol: String) -> some View {
        Button {} label: { Image(systemName: symbol) }
    }
}

// MARK: - Preview
#Preview("Components, light") {
    MacStyleGallery().preferredColorScheme(.light)
}

#Preview("Components, dark") {
    MacStyleGallery().preferredColorScheme(.dark)
}

#Preview("Components over colour, light") {
    MacStyleGallery(isColourful: true).preferredColorScheme(.light)
}

#Preview("Components over colour, dark") {
    MacStyleGallery(isColourful: true).preferredColorScheme(.dark)
}
