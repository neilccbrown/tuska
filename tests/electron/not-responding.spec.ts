import { expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { test } from './helpers'

// Windows swaps a window that stops answering for a "ghost" (class "Ghost", titled "<title> (Not Responding)") and shows
// that in the taskbar. When the app wakes up the ghost should go; this checks that it does, rather than lingering.

const SCRIPT = `
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Ghosts {
  delegate bool Proc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Proc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, uint d, IntPtr e);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr e);
  // Makes the window the one in front. Windows only allows that after input, hence the tap of Alt.
  public static void Focus(uint pid) {
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      RECT r;
      if (p == pid && IsWindowVisible(h) && GetWindowRect(h, out r) && r.R - r.L > 300) { keybd_event(0x12, 0, 0, IntPtr.Zero); keybd_event(0x12, 0, 2, IntPtr.Zero); SetForegroundWindow(h); return false; }
      return true;
    }, IntPtr.Zero);
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  // A real click in the middle of the window, as a user's would be.
  public static void Click(uint pid, string at) {
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      RECT r;
      if (p == pid && IsWindowVisible(h) && GetWindowRect(h, out r) && r.R - r.L > 300) { SetCursorPos((r.L + r.R) / 2, at == "title" ? r.T + 15 : (r.T + r.B) / 2); mouse_event(2, 0, 0, 0, IntPtr.Zero); mouse_event(4, 0, 0, 0, IntPtr.Zero); return false; }
      return true;
    }, IntPtr.Zero);
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  // Queues a message on each window of the process, as the shell does when you click it: a stalled window is only noticed then.
  public static void Poke(uint pid) {
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) { PostMessage(h, 0x0200, IntPtr.Zero, IntPtr.Zero); IsHungAppWindow(h); } return true; }, IntPtr.Zero);
  }
  public static string[] Find() {
    var found = new List<string>();
    EnumWindows((h, l) => {
      var t = new StringBuilder(512); var c = new StringBuilder(256);
      GetWindowText(h, t, 512); GetClassName(h, c, 256);
      if (c.ToString() == "Ghost" || t.ToString().EndsWith("(Not Responding)")) found.Add(t.ToString());
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
'@
if ($env:POKE_PID) { [Ghosts]::Poke([uint32]$env:POKE_PID) }
if ($env:FOCUS_PID) { [Ghosts]::Focus([uint32]$env:FOCUS_PID) }
if ($env:CLICK_PID) { [Ghosts]::Click([uint32]$env:CLICK_PID, $env:CLICK_AT) }
[Ghosts]::Find() | ForEach-Object { $_ }
`

/** Titles of any "Not Responding" ghost windows on the desktop right now. */
function ghosts(poke?: number, click: false | 'center' | 'title' = false, focus = false): string[] {
  const env = { ...process.env, POKE_PID: poke ? String(poke) : '', CLICK_PID: poke && click ? String(poke) : '', CLICK_AT: click || '', FOCUS_PID: poke && focus ? String(poke) : '' }
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { encoding: 'utf8', env }).trim()
  return out ? out.split(/\r?\n/) : []
}

type Variant = { name: string; focus: boolean; /** What starts the stall: a timer, or the user's click on the page. */ trigger: 'timer' | 'click'; clickAt: 'center' | 'title'; stallMs: number }
const variants: Variant[] = [
  { name: 'timer stall, clicked while stalled', focus: false, trigger: 'timer', clickAt: 'center', stallMs: 12_000 },
  { name: 'focused first, a click starts the stall, then clicked again', focus: true, trigger: 'click', clickAt: 'center', stallMs: 9_000 },
]
for (const v of variants) {
  test(`after the window stalls and recovers, the taskbar no longer says Not Responding (${v.name})`, async ({ world }) => {
    test.skip(process.platform !== 'win32', 'the taskbar ghost window is a Windows thing')
    test.setTimeout(120_000)
    const { app, page } = await world.launch()
    await page.getByRole('button', { name: '+ Add project' }).waitFor()
    expect(ghosts(), 'a ghost before any stall').toEqual([])

    const pid = await app.evaluate(() => process.pid)
    if (v.focus) ghosts(pid, false, true)
    if (v.trigger === 'timer') {
      // Block the main process for a while, as a long synchronous job would. Started from a timer so evaluate() can return.
      await app.evaluate((_e, ms) => { setTimeout(() => { const end = Date.now() + ms; while (Date.now() < end) { /* spin */ } }, 100) }, v.stallMs)
    } else {
      // The stall begins inside the main process's answer to a request the page makes on the user's click, as when
      // archiving a task blocks the app.
      await app.evaluate(({ ipcMain }, ms) => {
        ipcMain.removeHandler('app:info')
        ipcMain.handle('app:info', () => { (globalThis as any).stalledAt = Date.now(); const end = Date.now() + ms; while (Date.now() < end) { /* spin */ } return {} })
      }, v.stallMs)
      await page.evaluate(() => document.addEventListener('mousedown', () => { void (window as any).electronAPI.getAppInfo() }, { once: true }))
    }

    // Windows only makes the ghost when something tries to talk to the window, so keep prodding it while it is blocked.
    let seen: string[] = []
    const deadline = Date.now() + 14_000
    let first = true
    while (Date.now() < deadline && !seen.length) {
      // With a click-started stall, the first click must land on the page; later ones go where the variant says.
      seen = ghosts(pid, first && v.trigger === 'click' ? 'center' : v.clickAt)
      first = false
      if (!seen.length) await new Promise((r) => setTimeout(r, 500))
    }
    console.log(`[${v.name}] during the stall:`, JSON.stringify(seen))
    if (v.trigger === 'click') console.log(`[${v.name}] stall began at`, await app.evaluate(() => (globalThis as any).stalledAt))
    expect(seen.length, 'the stall never produced a Not Responding ghost, so this test proves nothing').toBeGreaterThan(0)

    // The app is awake again: the ghost must go.
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; if (w.isMinimized()) w.restore() }).catch(() => {})
    const timeline: string[] = []
    for (let n = 0; n < 15; n++) { timeline.push(JSON.stringify(ghosts())); await new Promise((r) => setTimeout(r, 1000)) }
    console.log(`[${v.name}] after recovery, once a second:`, timeline.join(' '))
    expect(timeline[timeline.length - 1], 'Not Responding stayed in the taskbar').toBe('[]')
  })
}
