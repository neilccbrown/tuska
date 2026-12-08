import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Something CLAUDE_BIN can name that runs the fake claude. Elsewhere the script's shebang line does that. Windows has no
 * shebangs, and the app (rightly) starts claude without a shell so a .cmd file will not do either: build a tiny .exe in
 * `dir` with the C# compiler that ships with Windows, which runs the script with node and passes the arguments on as is.
 */
export function fakeClaudeBin(dir: string): string {
  const script = path.resolve('tests/fixtures/fake-claude.mjs')
  if (process.platform !== 'win32') return script
  const source = path.join(dir, 'claude.cs')
  const exe = path.join(dir, 'claude.exe')
  const literal = (s: string) => `@"${s.replace(/"/g, '""')}"`
  fs.writeFileSync(source, `
using System;
using System.Diagnostics;

class Launcher {
  static int Main() {
    // The raw command line minus our own name, so nothing needs quoting again.
    string line = Environment.CommandLine;
    int end = line.StartsWith("\\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
    string rest = end > 0 && end < line.Length ? line.Substring(end) : "";
    var start = new ProcessStartInfo(${literal(process.execPath)}, "\\"" + ${literal(script)} + "\\"" + rest);
    start.UseShellExecute = false; // the child shares our stdin, stdout and stderr
    var child = Process.Start(start);
    child.WaitForExit();
    return child.ExitCode;
  }
}
`)
  const csc = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  execFileSync(csc, ['/nologo', `/out:${exe}`, source], { stdio: 'inherit' })
  return exe
}
