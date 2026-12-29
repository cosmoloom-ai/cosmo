// The programs of this computer, from the kernel itself (src/core/process_table.ts). WMI needs 200 ms for the same list instead of 7,
// and its client in PowerShell sometimes answers with nothing but "a general error". Compiled by Windows PowerShell: C# 5.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class CosmoProcesses
{
    const int ListAll = 5, CommandLine = 60, TooSmall = unchecked((int)0xC0000004), QueryLimited = 0x1000;
    /// 1970 in the time of Windows, which counts tenths of microseconds since 1601.
    const long Epoch = 116444736000000000;

    [StructLayout(LayoutKind.Sequential)]
    struct Text { public ushort Length, Room; public IntPtr Letters; }

    [StructLayout(LayoutKind.Sequential)]
    struct Row
    {
        public int Next, Threads;
        public long PrivateMemory;
        public int HardFaults, MostThreads;
        public long Cycles, Created, User, Kernel;
        public Text Name;
        public int Priority;
        public IntPtr Id, Parent;
        public int Handles, Session;
        public IntPtr Key, MostVirtual, Virtual;
        public int Faults;
        public IntPtr MostMemory, Memory;
    }

    [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int kind, IntPtr to, int size, out int needed);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr to, int size, out int needed);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int id);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    delegate int Query(IntPtr to, int size, out int needed);

    /// What `read` makes of the answer to a question whose answer has no size known before; null when Windows refuses it.
    static T Ask<T>(Query query, int size, Func<IntPtr, T> read, out int refused) where T : class
    {
        for (;;)
        {
            var to = Marshal.AllocHGlobal(size);
            try
            {
                int needed;
                refused = query(to, size, out needed);
                if (refused >= 0) return read(to);
                if (refused != TooSmall || needed <= size) return null;
                // Some more: programs start meanwhile.
                size = needed + 65536;
            }
            finally { Marshal.FreeHGlobal(to); }
        }
    }

    static string Read(Text text) { return text.Letters == IntPtr.Zero ? "" : Marshal.PtrToStringUni(text.Letters, text.Length / 2); }

    /// A line each: id, parent, start (milliseconds since 1970), processor time (milliseconds), memory (bytes), name.
    public static List<string> List()
    {
        int refused;
        var rows = Ask((IntPtr to, int size, out int needed) => NtQuerySystemInformation(ListAll, to, size, out needed), 1 << 20, at =>
        {
            var lines = new List<string>();
            for (;;)
            {
                var row = (Row)Marshal.PtrToStructure(at, typeof(Row));
                // 0 stands for the time nothing runs.
                if (row.Id != IntPtr.Zero)
                    lines.Add(string.Join(" ", row.Id, row.Parent, Math.Max(0, (row.Created - Epoch) / 10000), (row.User + row.Kernel) / 10000, row.Memory, Read(row.Name)));
                if (row.Next == 0) return lines;
                at = IntPtr.Add(at, row.Next);
            }
        }, out refused);
        if (rows == null) throw new Win32Exception("Windows does not list its programs (0x" + refused.ToString("X8") + ")");
        return rows;
    }

    /// A line each: id, command line. Programs of others, and those that ended, are left out.
    public static List<string> Commands(int[] ids)
    {
        var lines = new List<string>();
        foreach (var id in ids)
        {
            var process = OpenProcess(QueryLimited, false, id);
            if (process == IntPtr.Zero) continue;
            int refused;
            var line = Ask((IntPtr to, int size, out int needed) => NtQueryInformationProcess(process, CommandLine, to, size, out needed), 4096,
                at => Read((Text)Marshal.PtrToStructure(at, typeof(Text))), out refused);
            CloseHandle(process);
            if (line != null) lines.Add(id + " " + System.Text.RegularExpressions.Regex.Replace(line, "\\s+", " "));
        }
        return lines;
    }
}
