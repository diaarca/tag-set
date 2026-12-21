import Foundation
import JavaScriptCore

@MainActor
final class NativeListeningHistory {
  private static var instance: NativeListeningHistory?
  private var recorder: JSValue
  private let context: JSContext
  private var file: URL
  private var saved: String?
  private var dirty = false
  private var lastWrite = Date()

  static func shared(context: JSContext, file: URL) throws -> NativeListeningHistory {
    if let instance { return instance }
    let history = try NativeListeningHistory(context: context, file: file)
    instance = history
    return history
  }

  static func migrate(from legacy: URL, to file: URL) throws {
    if file != legacy, try readFile(file) == nil, let previous = try readFile(legacy) {
      try writeFile(file, value: previous, previous: nil)
    }
  }

  private init(context: JSContext, file: URL) throws {
    self.file = file
    self.context = context
    let raw = try Self.readFile(file)
    saved = raw
    guard
      let script = Bundle.main.url(
        forResource: "listening-history", withExtension: "js", subdirectory: "bundle")
    else { throw Self.failure }
    context.exception = nil
    context.evaluateScript(try String(contentsOf: script, encoding: .utf8))
    guard context.exception == nil,
      let type = context.objectForKeyedSubscript("exports")?.forProperty("ListeningHistory"),
      let instance = type.construct(withArguments: [raw as Any? ?? NSNull(), UUID().uuidString]),
      !instance.isUndefined,
      context.exception == nil
    else { throw Self.failure }
    recorder = instance
  }

  func observe(song: [String: Any], token: String, position: Double) {
    let now = Date()
    let milliseconds = floor(now.timeIntervalSince1970 * 1000)
    if recorder.invokeMethod("observe", withArguments: [song, token, position, milliseconds])?
      .toBool() == true
    {
      dirty = true
    }
    if dirty && now.timeIntervalSince(lastWrite) >= 30 { checkpoint() }
  }

  func stop() {
    if recorder.invokeMethod("stop", withArguments: [])?.toBool() == true && dirty {
      checkpoint()
    }
  }

  func read() throws -> String {
    let raw = try Self.readFile(file)
    try merge(raw, persist: false)
    saved = raw
    guard let result = recorder.invokeMethod("serialize", withArguments: [])?.toString()
    else { throw Self.failure }
    if dirty { try save(result) }
    return result
  }

  func merge(_ raw: String?, persist: Bool = true) throws {
    context.exception = nil
    recorder.invokeMethod("merge", withArguments: [raw as Any? ?? NSNull()])
    guard context.exception == nil else { throw Self.failure }
    if persist {
      dirty = true
      _ = try read()
    }
  }

  func changeFile(_ next: URL) throws {
    let current = try read()
    let existing = try Self.readFile(next)
    context.exception = nil
    guard let type = context.objectForKeyedSubscript("exports")?.forProperty("ListeningHistory"),
      let replacement = type.construct(withArguments: [existing ?? current, UUID().uuidString]),
      !replacement.isUndefined, context.exception == nil
    else { throw Self.failure }
    if existing == nil { try Self.writeFile(next, value: current, previous: nil) }
    recorder = replacement
    file = next
    saved = existing ?? current
    dirty = false
  }

  private static func readFile(_ file: URL) throws -> String? {
    var result: Result<String?, Error>?
    var error: NSError?
    NSFileCoordinator().coordinate(readingItemAt: file, options: [], error: &error) { url in
      result = Result {
        do {
          let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
          guard size <= 8 * 1024 * 1024 else { throw Self.failure }
          return try String(contentsOf: url, encoding: .utf8)
        } catch let error as CocoaError
          where [.fileNoSuchFile, .fileReadNoSuchFile].contains(error.code)
        { return nil }
      }
    }
    if let error {
      if error.domain == NSCocoaErrorDomain
        && [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(error.code)
      {
        return nil
      }
      throw error
    }
    guard let result else { throw Self.failure }
    return try result.get()
  }

  private static func writeFile(_ file: URL, value: String, previous: String?) throws {
    let data = Data(value.utf8)
    guard data.count <= 8 * 1024 * 1024 else { throw Self.failure }
    var result: Result<Void, Error>?
    var error: NSError?
    NSFileCoordinator().coordinate(writingItemAt: file, options: .forReplacing, error: &error) {
      url in
      result = Result {
        let current: String?
        do { current = try String(contentsOf: url, encoding: .utf8) } catch let error as CocoaError
          where [.fileNoSuchFile, .fileReadNoSuchFile].contains(error.code)
        { current = nil }
        guard current == previous else { throw Self.failure }
        try data.write(
          to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      }
    }
    if let error { throw error }
    guard let result else { throw Self.failure }
    try result.get()
  }

  private func checkpoint() {
    lastWrite = Date()
    // Keep unsaved listening time for the next checkpoint or recap.
    _ = try? read()
  }

  private func save(_ value: String) throws {
    try Self.writeFile(file, value: value, previous: saved)
    saved = value
    dirty = false
    lastWrite = Date()
  }

  private static var failure: NSError {
    NSError(
      domain: "TagSet", code: 1,
      userInfo: [NSLocalizedDescriptionKey: "Listening history could not be read or saved."])
  }
}
