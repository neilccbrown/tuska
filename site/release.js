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

  // Relative for the first week ("3 days ago"), the date after that.
  function when(published) {
    const minute = 60_000, hour = 60 * minute, day = 24 * hour
    const age = Date.now() - published
    if (age >= 7 * day) return new Date(published).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    // Also covers a visitor whose clock is behind.
    if (age < minute) return 'just now'
    const [size, unit] = age < hour ? [minute, 'minute'] : age < day ? [hour, 'hour'] : [day, 'day']
    return new Intl.RelativeTimeFormat('en-GB').format(-Math.floor(age / size), unit)
  }

  function setButtons(release) {
    const main = document.getElementById('download')
    const second = document.getElementById('download-second')
    main.href = release.html_url
    document.getElementById('download-note-link').href = release.html_url
    const { platform, downloads, asset } = window.tuskaDownloads
    const system = platform(navigator.userAgent)
    const choices = downloads[system] || []
    const found = choices.map(([label, os, ext]) => [label, asset(release, os, ext)]).filter(([, a]) => a)
    // If the release lacks the files for this system, the buttons stay as links to the release.
    ;[main, second].forEach((button, i) => {
      if (!found[i]) return
      button.textContent = found[i][0]
      button.href = found[i][1].browser_download_url
      button.hidden = false
    })
    document.getElementById('download-note').hidden = !(system === 'mac' && found.length > 0)
  }

  const release = await latestRelease()
  if (!release) return
  const kind = release.prerelease ? ' (pre-release)' : ''
  setButtons(release)
  document.getElementById('release-info').textContent = `Version ${release.tag_name.replace(/^v/, '')}${kind}, released ${when(Date.parse(release.published_at))}`
})().catch(() => {})
