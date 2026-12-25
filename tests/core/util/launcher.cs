// A stand-in's program on Windows, where agents and tools are `.exe` files: runs the script of the same name beside it in Node.
// A batch file would not do in its place: cmd.exe reads some arguments as its own.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

static class Launcher
{
    [StructLayout(LayoutKind.Sequential)]
    struct Limits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr Smallest, Largest;
        public uint Processes;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
        public ulong Reads, Writes, Others, ReadBytes, WrittenBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }

    [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
    [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    const int Extended = 9;
    const uint KillOnClose = 0x2000, ChildrenStayOut = 0x1000;

    static int Main()
    {
        // The words after the program, exactly as they were given.
        string line = Environment.CommandLine;
        int end = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        string rest = end > 0 ? line.Substring(end) : "";
        string script = Path.ChangeExtension(Process.GetCurrentProcess().MainModule.FileName, ".cjs");

        // Ctrl+C is the script's to answer.
        Console.CancelKeyPress += (sender, e) => { e.Cancel = true; };
        // The script ends with this program, also when that is killed; what the script started does not.
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        Limits limits = new Limits { Flags = KillOnClose | ChildrenStayOut };
        SetInformationJobObject(job, Extended, ref limits, Marshal.SizeOf(limits));
        using (Process node = Process.Start(new ProcessStartInfo("NODE", "\"" + script + "\"" + rest) { UseShellExecute = false }))
        {
            AssignProcessToJobObject(job, node.Handle);
            node.WaitForExit();
            return node.ExitCode;
        }
    }
}
