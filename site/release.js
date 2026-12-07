// Points the download button at the latest release and says when it was published. Asked of GitHub on each visit, so a new
// release needs no rebuild of the site. If GitHub cannot be asked, the button still goes to the list of releases.
(async () => {
  const api = 'https://api.github.com/repos/neilccbrown/tuska/releases'

  async function latestRelease() {
    // "latest" never means a pre-release, and answers 404 while there is no full release.
    const full = await fetch(`${api}/latest`)
    if (full.ok) return full.json()
    if (full.status !== 404) return null
    const all = await fetch(`${api}?per_page=30`)
    if (!all.ok) return null
    const published = (await all.json()).filter((r) => !r.draft)
    return published.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0]
  }

  const release = await latestRelease()
  if (!release) return
  const date = new Date(release.published_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  const kind = release.prerelease ? ' (pre-release)' : ''
  document.getElementById('download').href = release.html_url
  document.getElementById('release-info').textContent = `Version ${release.tag_name.replace(/^v/, '')}${kind}, released ${date}`
})().catch(() => {})
