# Measures what a command costs this computer: wall time, CPU time and peak memory of the command
# and every process it starts, as counted by a Windows job object (exact, not sampled).
#   powershell -ExecutionPolicy Bypass -File bench/measure.ps1 -Command "node bin/imperius.mjs bench"
param([Parameter(Mandatory)][string]$Command, [string]$Out)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Job {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long ProcessTime, JobTime; public uint Flags; public UIntPtr Min, Max; public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic Basic; public Io Io; public UIntPtr ProcessLimit, JobLimit, PeakProcess, PeakJob; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting { public long User, Kernel, PeriodUser, PeriodKernel; public uint Faults, Total, Active, Terminated; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr j, int c, out Extended i, int l, IntPtr r);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr j, int c, out Accounting i, int l, IntPtr r);
  static IntPtr job;
  // This process joins the job, so everything it starts is counted from the first instant.
  public static bool Enter() { job = CreateJobObject(IntPtr.Zero, null); return AssignProcessToJobObject(job, GetCurrentProcess()); }
  public static double CpuSeconds() { Accounting a; QueryInformationJobObject(job, 1, out a, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero); return (a.User + a.Kernel) / 1e7; }
  public static double PeakMegabytes() { Extended e; QueryInformationJobObject(job, 9, out e, Marshal.SizeOf(typeof(Extended)), IntPtr.Zero); return e.PeakJob.ToUInt64() / 1048576.0; }
}
'@
if (-not [Job]::Enter()) { throw 'Could not create the job object' }
# What this script itself has spent does not count.
$cpu = [Job]::CpuSeconds()
$clock = [Diagnostics.Stopwatch]::StartNew()
cmd.exe /d /s /c $Command
$code = $LASTEXITCODE
$clock.Stop()
$own = (Get-Process -Id $PID).PrivateMemorySize64 / 1MB
$result = [ordered]@{
    command = $Command; exitCode = $code
    wallSeconds = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
    cpuSeconds = [Math]::Round([Job]::CpuSeconds() - $cpu, 1)
    peakMemoryMB = [Math]::Round([Math]::Max(0, [Job]::PeakMegabytes() - $own))
}
$json = $result | ConvertTo-Json
$json
if ($Out) { [IO.File]::WriteAllText($Out, $json) }
exit $code
