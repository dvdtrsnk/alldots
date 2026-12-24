import SwiftUI

/// The type of a file on a small tile in the colour people know it by.
struct MailFileBadge: View {

    // MARK: - Dependencies
    let filename: String
    var size: CGFloat = 32

    // MARK: - Body
    var body: some View {
        Text(verbatim: type)
            .font(.system(size: size * 0.28, weight: .bold))
            .minimumScaleFactor(0.7)
            .lineLimit(1)
            .foregroundStyle(.white)
            .padding(.horizontal, 2)
            .frame(width: size, height: size)
            .background(color.gradient, in: .rect(cornerRadius: size * 0.2))
            .accessibilityHidden(true)
    }

    private var type: String { MailFormatting.fileExtension(filename) }

    private var color: Color {
        switch type {
        case "PDF": .red
        case "PNG", "JPG", "JPEG", "HEIC", "GIF", "WEBP": .teal
        case "XLS", "XLSX", "CSV", "NUMB": .green
        case "DOC", "DOCX", "PAGE", "TXT", "MD", "RTF": .blue
        case "PPT", "PPTX", "KEY": .orange
        case "M4A", "MP3", "WAV", "MP4", "MOV": .purple
        default: .gray
        }
    }
}
