// Which downloads to offer a visitor, and which of a release's files they are. Plain script (loaded before release.js), also
// loaded by the unit tests.
globalThis.tuskaDownloads = {
  // [button label, the system as it appears in the file name, the file's extension (lower case)]
  downloads: {
    windows: [['Download for Windows', 'windows', '.exe']],
    mac: [['Download for macOS', 'macos', '.dmg']],
    linux: [['Download for Linux (.deb)', 'linux', '.deb'], ['Download for Linux (AppImage)', 'linux', '.appimage']],
  },

  // Which system a user-agent string is for, or null for anything else (phones and tablets go to the list of downloads).
  platform(ua) {
    if (/Android|iPhone|iPad|iPod|CrOS/i.test(ua)) return null
    if (/Windows/.test(ua)) return 'windows'
    if (/Macintosh/.test(ua)) return 'mac'
    if (/Linux|X11/.test(ua)) return 'linux'
    return null
  },

  // Files are named like Tuska-1.2.3-macos-arm64.dmg, so the system and the kind of file say which one is wanted.
  asset(release, system, extension) {
    const found = (release.assets || []).filter((a) => a.name.toLowerCase().endsWith(extension) && a.name.toLowerCase().includes(system))
    // Intel and Apple Silicon Macs cannot be told apart from a browser: offer Apple Silicon, which is what current Macs are.
    return found.find((a) => /arm64/.test(a.name)) || found[0]
  },
}
