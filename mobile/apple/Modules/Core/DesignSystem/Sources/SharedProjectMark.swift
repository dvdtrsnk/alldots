import SwiftUI

/// The mark of a shared project, beside its name. A row that shows it combines it into its own accessibility label.
public struct SharedProjectMark: View {

    // MARK: - Init
    public init() {}

    // MARK: - Body
    public var body: some View {
        Image(systemName: "person.2.fill")
            .font(.caption)
            .imageScale(.small)
            .foregroundStyle(Theme.Colors.secondaryText)
            .accessibilityLabel(Text("project.shared", bundle: .module))
    }
}

// MARK: - Preview
#Preview {
    HStack {
        Text(verbatim: "Cottage")
        SharedProjectMark()
    }
    .padding()
}
