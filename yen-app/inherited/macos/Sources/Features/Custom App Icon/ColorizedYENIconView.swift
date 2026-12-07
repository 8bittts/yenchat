import SwiftUI
import Cocoa

// For testing.
struct ColorizedYENIconView: View {
    var body: some View {
        Image(nsImage: ColorizedYENIcon(
            screenColors: [.purple, .blue],
            ghostColor: .yellow,
            frame: .aluminum
        ).makeImage(in: .main)!)
    }
}
