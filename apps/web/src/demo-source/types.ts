/**
 * Where demos come from. The website reads dropped or picked files; the Tauri app will
 * implement the same interface on top of its file system and folder watcher.
 */
export interface DemoFile {
  name: string;
  /** Uncompressed .dem bytes. */
  bytes: ArrayBuffer;
}
