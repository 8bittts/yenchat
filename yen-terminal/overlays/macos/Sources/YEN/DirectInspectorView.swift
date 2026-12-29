#if DEBUG && YEN_VT_DEBUG
import SwiftUI
import YenVT

extension YEN {
    /// The terminal inspector of a pane on YEN's own engine.
    struct DirectInspectorView: View {
        enum Panel: String, CaseIterable {
            case terminal = "Terminal", screen = "Screen", cell = "Cell", pages = "Pages"
            case surface = "Surface", keyboard = "Keyboard", output = "Terminal IO"

            /// The memory totals visit every page.
            var interval: Duration { self == .pages ? .seconds(1) : .milliseconds(100) }
        }

        private struct Request: Hashable {
            var panel: Panel
            var region = InspectorRegion.active
            var x = 0, y = 0
            var showsText = false
        }

        let pane: HostPane
        @State private var request: Request
        @State private var sections: [InspectorSection] = []
        @State private var palette: [YenVT.RGB] = []
        @State private var keysArePaused = false
        @State private var output = InspectorRecording.on

        init(pane: HostPane, panel: Panel = .terminal) {
            self.pane = pane
            _request = State(initialValue: Request(panel: panel))
        }

        var body: some View {
            VStack(spacing: 0) {
                Picker("Panel", selection: $request.panel) {
                    ForEach(Panel.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .labelsHidden()
                .padding(YENDesignTokens.contentInset)
                if request.panel == .cell { place }
                if request.panel == .keyboard { keyRecording }
                if request.panel == .output { outputRecording }
                if sections.isEmpty {
                    Text(emptyText)
                        .font(YENTypography.body)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    form
                }
            }
            .background(.background)
            .focusable()
            .focusEffectDisabled()
            .task(id: request) { await refresh() }
            .onDisappear {
                pane.recordKeys(false)
                pane.recordOutput(false)
            }
        }

        private var emptyText: String {
            switch request.panel {
            case .cell: "There is no cell at this place."
            case .keyboard: "No recorded keys. Press a key with the terminal focused to record it."
            case .output: "Waiting for output of the program."
            default: "The terminal does not run."
            }
        }

        private var keyRecording: some View {
            HStack {
                Text(keysArePaused ? "Recording is paused while a program reads a password or secure input is on."
                    : "A password can show here when the program reads each key itself or runs on another computer.")
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Clear") {
                    pane.clearRecordedKeys()
                    sections = []
                }
            }
            .font(YENTypography.body)
            .padding(.horizontal, YENDesignTokens.contentInset)
        }

        private var outputRecording: some View {
            VStack(alignment: .leading) {
                Text(outputNote).foregroundStyle(.secondary)
                HStack {
                    Toggle("Text", isOn: $request.showsText)
                        .help("Also record each character that the program prints from now on")
                    Spacer()
                    if output == .stopped || output == .paused {
                        Button("Resume") { pane.resumeOutput() }
                    } else {
                        Button("Pause") { pane.pauseOutput() }
                    }
                    Button("Clear") {
                        pane.clearRecordedOutput()
                        sections = []
                    }
                }
            }
            .font(YENTypography.body)
            .padding(.horizontal, YENDesignTokens.contentInset)
        }

        private var outputNote: String {
            switch output {
            case .on: "A password can show here when the program prints it or runs on another computer."
            case .secret: "Recording is paused while a program reads a password or secure input is on."
            case .stopped: "Recording stopped, because you typed during a password prompt or secure input. The program can still print that text."
            case .paused: "Recording is paused."
            }
        }

        private var place: some View {
            HStack {
                Picker("Region", selection: $request.region) {
                    ForEach(InspectorRegion.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .fixedSize()
                LabeledContent("x") { TextField("x", value: $request.x, format: .number).labelsHidden() }
                LabeledContent("y") { TextField("y", value: $request.y, format: .number).labelsHidden() }
            }
            .font(YENTypography.body)
            .padding(.horizontal, YENDesignTokens.contentInset)
        }

        private var form: some View {
            Form {
                ForEach(sections, id: \.title) { section in
                    Section(section.title) {
                        ForEach(section.rows) { Row(row: $0) }
                    }
                }
                if request.panel == .terminal { Section("Palette") { swatches } }
            }
            .formStyle(.grouped)
        }

        private var swatches: some View {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 1), count: 16), spacing: 1) {
                ForEach(palette.indices, id: \.self) { index in
                    let color = palette[index]
                    let name = String(format: "Color %d, #%02X%02X%02X", index, Int(color.r), Int(color.g), Int(color.b))
                    Rectangle()
                        .fill(Color(color))
                        .frame(height: YENDesignTokens.contentInset)
                        .help(name)
                        .accessibilityElement()
                        .accessibilityLabel(name)
                }
            }
        }

        /// Reads at once, then again whenever the window can be seen. The window can change or be away for a moment.
        private func refresh() async {
            pane.recordKeys(request.panel == .keyboard)
            if request.panel != .output { pane.recordOutput(false) }
            var isFirst = true
            while !Task.isCancelled {
                if isFirst || pane.view.window?.occlusionState.contains(.visible) == true {
                    let paused = request.panel == .keyboard && pane.keyRecordingIsPaused
                    let (read, colors) = await read()
                    guard !Task.isCancelled else { return }
                    if paused != keysArePaused { keysArePaused = paused }
                    if output != pane.outputRecording { output = pane.outputRecording }
                    if read != sections { sections = read }
                    if colors != palette { palette = colors }
                    isFirst = false
                }
                try? await Task.sleep(for: request.panel.interval)
            }
        }

        private func read() async -> ([InspectorSection], [YenVT.RGB]) {
            switch request.panel {
            case .terminal:
                let shown = await pane.inspectTerminal()
                return (shown?.terminalSections ?? [], shown?.palette ?? [])
            case .screen: return (await pane.inspectTerminal()?.screenSections ?? [], [])
            case .cell: return (await pane.inspectCell(request.region, x: request.x, y: request.y)?.sections ?? [], [])
            case .pages: return (await pane.inspectPages()?.sections ?? [], [])
            case .surface: return (await pane.inspectSurface()?.sections ?? [], [])
            case .keyboard: return (InspectorKey.sections(pane.recordedKeys), [])
            case .output:
                // The pane can start after the panel opens.
                pane.recordOutput(true, text: request.showsText)
                return (InspectorEvent.sections(pane.recordedOutput), [])
            }
        }
    }
}

private struct Row: View {
    let row: InspectorSection.Row

    var body: some View {
        LabeledContent(row.label) {
            HStack {
                if let color = row.color {
                    Rectangle()
                        .fill(Color(color))
                        .frame(width: YENDesignTokens.contentInset, height: YENDesignTokens.contentInset)
                }
                Text(row.value).textSelection(.enabled)
            }
        }
        .font(YENTypography.body)
        .accessibilityElement(children: .combine)
    }
}

private extension Color {
    init(_ color: YenVT.RGB) {
        self.init(red: Double(color.r) / 255, green: Double(color.g) / 255, blue: Double(color.b) / 255)
    }
}
#endif
