import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Something CLAUDE_BIN (or CODEX_BIN, PI_BIN) can name that runs a Node script. Elsewhere the script's shebang line does
 * that. Windows has no shebangs, and the app starts agents without a shell so a .cmd file will not do either: build a
 * tiny .exe with the C# compiler that ships with Windows, which runs the script with node and passes the arguments on as
 * they are. Killing the .exe kills node too (a "job object"), as killing the agent itself would.
 */
export function scriptBin(script: string): string {
  if (process.platform !== 'win32') return script
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-bin-'))
  const source = path.join(dir, 'launcher.cs')
  const exe = path.join(dir, `${path.parse(script).name}.exe`)
  const literal = (s: string) => `@"${s.replace(/"/g, '""')}"`
  fs.writeFileSync(source, `
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

class Launcher {
  [StructLayout(LayoutKind.Sequential)]
  struct Limits {
    public long PerProcessUserTime, PerJobUserTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimits {
    public Limits Basic;
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, int size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

  static int Main() {
    // The raw command line minus our own name, so nothing needs quoting again.
    string line = Environment.CommandLine;
    int end = line.StartsWith("\\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
    string rest = end > 0 && end < line.Length ? line.Substring(end) : "";
    // Our handle to the job closes when we die, however that happens, and that kills everything in it.
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    var limits = new ExtendedLimits();
    limits.Basic.Flags = 0x2000; // kill on job close
    SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits));
    var start = new ProcessStartInfo(${literal(process.execPath)}, "\\"" + ${literal(script)} + "\\"" + rest);
    start.UseShellExecute = false; // the child shares our stdin, stdout and stderr
    var child = Process.Start(start);
    AssignProcessToJobObject(job, child.Handle);
    child.WaitForExit();
    return child.ExitCode;
  }
}
`)
  const csc = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  execFileSync(csc, ['/nologo', `/out:${exe}`, source], { stdio: 'pipe' })
  return exe
}
