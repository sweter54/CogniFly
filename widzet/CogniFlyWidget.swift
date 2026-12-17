// CogniFly desktop widget (WidgetKit, macOS 14+): four numbers from the app.
// The app is meant to write `snapshot.json` into the shared App Group container;
// this widget only reads it. See README.md for what is still needed to ship it.
import SwiftUI
import WidgetKit

/// App Group shared by the app and the widget. On macOS outside the App Store it must start with the Team ID.
let appGroupId = "TEAMID.pl.cognifly.aplikacja"

/// What the app tells the widget (all counts are what the tray shows too).
struct Snapshot: Codable {
    /// Tasks the person has to do.
    var doZrobienia: Int
    /// Tasks waiting for the person's acceptance.
    var naAkceptacje: Int
    /// Alarms on the person's tasks.
    var alarmy: Int
    /// Files changed here and not yet sent.
    var doWyslania: Int
    /// When the app wrote this snapshot.
    var zapisano: Date?

    /// Shown before the first snapshot exists.
    static let empty = Snapshot(doZrobienia: 0, naAkceptacje: 0, alarmy: 0, doWyslania: 0, zapisano: nil)
}

/// Reads the snapshot the app wrote.
///
/// Call: `loadSnapshot()`.
/// Expects: `snapshot.json` in the App Group container.
/// Output: the snapshot, or `nil` when the file is missing or unreadable.
func loadSnapshot() -> Snapshot? {
    guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) else { return nil }
    guard let data = try? Data(contentsOf: dir.appendingPathComponent("snapshot.json")) else { return nil }
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return try? decoder.decode(Snapshot.self, from: data)
}

/// One moment of the widget.
struct Entry: TimelineEntry {
    let date: Date
    /// `nil` while the app has not written anything (not started, or not signed in).
    let snapshot: Snapshot?
}

/// Gives WidgetKit the entries: now, and a fresh read every 15 minutes.
struct Provider: TimelineProvider {
    /// Placeholder shown in the gallery.
    func placeholder(in context: Context) -> Entry {
        Entry(date: Date(), snapshot: Snapshot(doZrobienia: 2, naAkceptacje: 1, alarmy: 1, doWyslania: 0, zapisano: nil))
    }

    /// Snapshot for the gallery preview.
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: Date(), snapshot: loadSnapshot() ?? placeholder(in: context).snapshot))
    }

    /// Timeline: the current snapshot, refreshed after 15 minutes.
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let entry = Entry(date: Date(), snapshot: loadSnapshot())
        completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(15 * 60))))
    }
}

/// One number with its label.
struct Tile: View {
    let value: Int
    let label: String
    let tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(value)").font(.system(size: 26, weight: .semibold)).foregroundStyle(value > 0 ? tint : .green)
            Text(label).font(.caption).foregroundStyle(.secondary).lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The widget's face: four tiles, or a hint when the app has not written anything.
struct WidgetView: View {
    let entry: Entry

    var body: some View {
        Group {
            if let s = entry.snapshot {
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
                    GridRow {
                        Tile(value: s.doZrobienia, label: "Moje do zrobienia", tint: .blue)
                        Tile(value: s.naAkceptacje, label: "Czeka na akceptację", tint: .blue)
                    }
                    GridRow {
                        Tile(value: s.alarmy, label: "Alarmy", tint: .red)
                        Tile(value: s.doWyslania, label: "Plików do wysłania", tint: .orange)
                    }
                }
            } else {
                Text("Uruchom CogniFly i zaloguj się, żeby zobaczyć zadania.").font(.callout).foregroundStyle(.secondary)
            }
        }
        .padding()
        .widgetURL(URL(string: "cognifly://open"))
        .containerBackground(.background, for: .widget)
    }
}

/// The widget: small and medium sizes.
@main
struct CogniFlyWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "pl.cognifly.widget", provider: Provider()) { entry in
            WidgetView(entry: entry)
        }
        .configurationDisplayName("CogniFly")
        .description("Zadania na Ciebie, alarmy i pliki do wysłania.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
