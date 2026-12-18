import AppKit
import Foundation
import Security

// Keep the derived key off the command line and out of the clipboard.
if let operation = CommandLine.arguments.dropFirst().first, ["load-key", "save-key"].contains(operation) {
    var query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "pc2pc-bridge",
        kSecAttrAccount as String: "pairing-key"
    ]
    if operation == "load-key" {
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { exit(0) }
        guard status == errSecSuccess, let data = item as? Data else { exit(1) }
        FileHandle.standardOutput.write(data)
    } else {
        guard let key = readLine(), key.utf8.count == 64 else { exit(1) }
        let data = Data(key.utf8)
        let value = [kSecValueData as String: data]
        var status = SecItemAdd(query.merging(value) { _, new in new } as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
        }
        // Two local peers can race to update the same entry.
        if status != errSecSuccess {
            query[kSecReturnData as String] = true
            var saved: CFTypeRef?
            guard SecItemCopyMatching(query as CFDictionary, &saved) == errSecSuccess,
                  saved as? Data == data else { exit(1) }
        }
    }
    exit(0)
}

let selfTest = CommandLine.arguments.contains("--self-test")
let isolated = selfTest || CommandLine.arguments.contains("--isolated")
let board = isolated ? NSPasteboard.withUniqueName() : NSPasteboard.general
let marker = NSPasteboard.PasteboardType("com.pc2pc-bridge.origin")
func readClipboard() -> [String: Any] {
    let revision = String(board.changeCount)
    var result: [String: Any] = ["revision": revision, "kind": "empty"]
    if let origin = board.string(forType: marker) { result["origin"] = origin }
    if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
        result["kind"] = "files"
        result["paths"] = urls.map { $0.path }
        result["imageAvailable"] = board.availableType(from: [.png, .tiff]) != nil
    } else if let image = NSImage(pasteboard: board), let tiff = image.tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) {
        result["kind"] = "image"
        result["data"] = png.base64EncodedString()
    } else if let text = board.string(forType: .string) {
        result["kind"] = "text"
        result["text"] = text
    }
    return result
}
func writeClipboard(_ content: [String: Any]) throws {
    let kind = content["kind"] as? String ?? ""
    var objects: [NSPasteboardWriting] = []
    switch kind {
    case "files":
        guard let paths = content["paths"] as? [String], !paths.isEmpty,
              paths.allSatisfy({ FileManager.default.fileExists(atPath: $0) }) else { throw NSError(domain: "Missing staged files", code: 1) }
        objects = paths.map { NSURL(fileURLWithPath: $0) }
    case "text":
        guard let text = content["text"] as? String else { throw NSError(domain: "Invalid text", code: 1) }
        objects = [text as NSString]
    case "image":
        guard let encoded = content["data"] as? String, let data = Data(base64Encoded: encoded),
              let image = NSImage(data: data) else { throw NSError(domain: "Invalid image", code: 1) }
        if let paths = content["paths"] as? [String], let path = paths.first {
            guard paths.count == 1, FileManager.default.fileExists(atPath: path),
                  let tiff = image.tiffRepresentation else { throw NSError(domain: "Missing staged image", code: 1) }
            let item = NSPasteboardItem()
            item.setData(data, forType: .png)
            item.setData(tiff, forType: .tiff)
            item.setString(URL(fileURLWithPath: path).absoluteString, forType: .fileURL)
            objects = [item]
        } else { objects = [image] }
    default: throw NSError(domain: "Unsupported clipboard kind", code: 1)
    }
    board.clearContents()
    guard board.writeObjects(objects) else { throw NSError(domain: "Clipboard write failed", code: 1) }
    if let origin = content["origin"] as? String { board.setString(origin, forType: marker) }
}
if selfTest {
    do {
        defer { board.releaseGlobally() }
        try writeClipboard(["kind": "text", "text": "pc2pc-bridge 世界", "origin": "test"])
        guard readClipboard()["text"] as? String == "pc2pc-bridge 世界",
              readClipboard()["origin"] as? String == "test" else { fatalError("Text round-trip failed") }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("example.txt")
        try Data("hello".utf8).write(to: file)
        try writeClipboard(["kind": "files", "paths": [file.path, folder.path], "origin": "test"])
        guard readClipboard()["paths"] as? [String] == [file.path, folder.path] else { fatalError("File URL round-trip failed") }
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let png = bitmap.representation(using: .png, properties: [:])!
        try writeClipboard(["kind": "image", "data": png.base64EncodedString(), "origin": "test"])
        guard readClipboard()["kind"] as? String == "image" else { fatalError("Image round-trip failed") }
        let screenshot = folder.appendingPathComponent("mac-screenshot-test.png")
        try png.write(to: screenshot)
        try writeClipboard(["kind": "image", "data": png.base64EncodedString(), "paths": [screenshot.path], "origin": "test"])
        let dual = readClipboard()
        guard dual["paths"] as? [String] == [screenshot.path], dual["imageAvailable"] as? Bool == true else { fatalError("Image/file dual format failed") }
        print("PASS: native Mac text, image, file URL, and image/file dual formats (isolated pasteboard)")
        exit(0)
    } catch { fputs("Native self-test failed: \(error)\n", stderr); exit(1) }
}
while let line = readLine() {
    autoreleasepool {
        var response: [String: Any] = [:]
        do {
            guard let data = line.data(using: .utf8), let request = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            response["id"] = request["id"]
            switch request["op"] as? String {
            case "read":
                if request["since"] as? String == String(board.changeCount) {
                    response["revision"] = String(board.changeCount)
                    response["kind"] = "unchanged"
                } else { response.merge(readClipboard()) { _, new in new } }
            case "write":
                guard let content = request["content"] as? [String: Any] else { throw NSError(domain: "Missing content", code: 1) }
                if let expected = content["expectedRevision"] as? String, expected != String(board.changeCount) {
                    response["skipped"] = true
                } else { try writeClipboard(content) }
                response["revision"] = String(board.changeCount)
            default: throw NSError(domain: "Unknown operation", code: 1)
            }
        } catch { response["error"] = error.localizedDescription }
        if let data = try? JSONSerialization.data(withJSONObject: response), let json = String(data: data, encoding: .utf8) {
            print(json)
            fflush(stdout)
        }
    }
}

if isolated { board.releaseGlobally() }
