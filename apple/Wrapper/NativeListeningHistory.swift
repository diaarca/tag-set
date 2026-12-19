import Foundation
import JavaScriptCore

@MainActor
final class NativeListeningHistory {
  private static var instance: NativeListeningHistory?
  private let recorder: JSValue
  private let file: URL
  private var dirty = false
  private var lastWrite = Date()

  static func shared(context: JSContext, file: URL) throws -> NativeListeningHistory {
    if let instance { return instance }
    let history = try NativeListeningHistory(context: context, file: file)
    instance = history
    return history
  }

  private init(context: JSContext, file: URL) throws {
    self.file = file
    let raw: Any
    do {
      let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      guard size <= 8 * 1024 * 1024 else { throw Self.failure }
      raw = try String(contentsOf: file, encoding: .utf8)
    } catch let error as CocoaError
      where [.fileNoSuchFile, .fileReadNoSuchFile].contains(error.code)
    {
      raw = NSNull()
    }
    guard let script = Bundle.main.url(
      forResource: "listening-history", withExtension: "js", subdirectory: "bundle")
    else { throw Self.failure }
    context.exception = nil
    context.evaluateScript(try String(contentsOf: script, encoding: .utf8))
    guard context.exception == nil,
      let type = context.objectForKeyedSubscript("exports")?.forProperty("ListeningHistory"),
      let instance = type.construct(withArguments: [raw]), !instance.isUndefined,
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
    guard let result = recorder.invokeMethod("serialize", withArguments: [])?.toString()
    else { throw Self.failure }
    if dirty { try save(result) }
    return result
  }

  private func checkpoint() {
    lastWrite = Date()
    // Keep unsaved listening time for the next checkpoint or recap.
    _ = try? read()
  }

  private func save(_ value: String) throws {
    let data = Data(value.utf8)
    guard data.count <= 8 * 1024 * 1024 else { throw Self.failure }
    try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    dirty = false
    lastWrite = Date()
  }

  private static var failure: NSError {
    NSError(
      domain: "TagSet", code: 1,
      userInfo: [NSLocalizedDescriptionKey: "Listening history could not be read or saved."])
  }
}
