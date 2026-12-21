#if os(macOS)
import SwiftUI

/// The inline rename field of the docked tab sidebar and the split header.
/// Return commits, Escape cancels, and losing focus reports `onFocusLost`; the
/// caller owns the focus binding so it decides what a focus loss means.
struct InlineRenameField: View {
    @Binding var text: String
    let prompt: String
    let font: Font
    /// The text color; the field's fill is a tint of it, so it reads on the caller's background.
    let foreground: Color
    let accentColor: Color
    let focus: FocusState<Bool>.Binding
    let onCommit: @MainActor () -> Void
    let onCancel: @MainActor () -> Void
    let onFocusLost: @MainActor () -> Void

    var body: some View {
        TextField("", text: $text, prompt: Text(prompt))
            .textFieldStyle(.plain)
            .font(font)
            .foregroundColor(foreground)
            .focused(focus)
            .onSubmit {
                onCommit()
            }
            .onExitCommand {
                onCancel()
            }
            .onAppear {
                DispatchQueue.main.async {
                    focus.wrappedValue = true
                }
            }
            .onChange(of: focus.wrappedValue) { _, focused in
                guard !focused else { return }
                onFocusLost()
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(foreground.opacity(0.08))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(accentColor.opacity(0.45), lineWidth: 1)
            )
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
#endif // os(macOS)
