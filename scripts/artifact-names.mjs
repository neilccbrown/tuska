// electron-builder hook (`afterAllArtifactBuild` in electron-builder.yml). electron-builder spells 64-bit Intel/AMD as
// `x86_64` for an AppImage and `amd64` for a .deb; the downloads on a release all say `x64`.
import { renameSync } from 'node:fs'
import path from 'node:path'

/** The path an artifact should have; unchanged unless it is a Linux installer using another name for x64. */
export function x64Name(file) {
  const name = path.basename(file).replace(/-linux-(?:x86_64|amd64)\.(AppImage|deb)$/, '-linux-x64.$1')
  return path.join(path.dirname(file), name)
}

export default function renameArtifacts({ artifactPaths }) {
  for (const file of artifactPaths) {
    const renamed = x64Name(file)
    if (renamed !== file) renameSync(file, renamed)
  }
  return []
}
