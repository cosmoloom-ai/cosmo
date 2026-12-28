// What Cosmo's computer use asks of Windows, and nothing more: which windows there are, what is in one (UI Automation), one
// action on an element, keys, a click, a picture. The rules are in src/core/computer. Compiled by Windows PowerShell: C# 5.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class CosmoDesktop
{
    const int DeepestLevel = 256;
    const int LongestText = 20000;

    // ---- windows

    delegate bool EachWindow(IntPtr window, IntPtr unused);

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X, Y; }

    [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow each, IntPtr unused);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint thread, uint to, bool attach);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr canvas, uint how);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint how, StringBuilder path, ref int size);

    /// Real pixels on every screen: PowerShell itself sees scaled ones, UI Automation does not.
    static void SeeRealPixels()
    {
        try { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
        catch (EntryPointNotFoundException) { }
    }

    /// The windows a user sees, front to back: a line each.
    public static string Windows()
    {
        SeeRealPixels();
        StringBuilder lines = new StringBuilder();
        Dictionary<uint, string> paths = new Dictionary<uint, string>();
        EnumWindows(delegate(IntPtr window, IntPtr unused)
        {
            const uint Owner = 4;
            const int ExtendedStyle = -20, ToolWindow = 0x80, Cloaked = 14;
            int cloaked;
            if (!IsWindowVisible(window) || GetWindow(window, Owner) != IntPtr.Zero) return true;
            if ((GetWindowLong(window, ExtendedStyle) & ToolWindow) != 0) return true;
            if (DwmGetWindowAttribute(window, Cloaked, out cloaked, 4) == 0 && cloaked != 0) return true;
            StringBuilder title = new StringBuilder(512);
            if (GetWindowText(window, title, title.Capacity) <= 0) return true;
            uint process;
            GetWindowThreadProcessId(window, out process);
            string path;
            if (!paths.TryGetValue(process, out path)) paths[process] = path = PathOf(process);
            RECT r;
            GetWindowRect(window, out r);
            Row(lines, window.ToInt64(), process, r.Left, r.Top, r.Right, r.Bottom, IsIconic(window) ? 1 : 0, title, path);
            return true;
        }, IntPtr.Zero);
        return lines.ToString();
    }

    static string PathOf(uint process)
    {
        const uint QueryLimited = 0x1000;
        IntPtr handle = OpenProcess(QueryLimited, false, process);
        if (handle == IntPtr.Zero) return "";
        StringBuilder path = new StringBuilder(1024);
        int size = path.Capacity;
        bool ok = QueryFullProcessImageName(handle, 0, path, ref size);
        CloseHandle(handle);
        return ok ? path.ToString() : "";
    }

    /// Fields with tabs between them.
    static void Row(StringBuilder lines, params object[] fields)
    {
        for (int i = 0; i < fields.Length; i++)
        {
            if (i > 0) lines.Append('\t');
            string text = Convert.ToString(fields[i]) ?? "";
            if (text.Length > LongestText) text = text.Substring(0, LongestText) + "...";
            lines.Append(text.Replace("\\", "\\\\").Replace("\t", "\\t").Replace("\r", "\\r").Replace("\n", "\\n"));
        }
        lines.Append('\n');
    }

    public static long Foreground() { return GetForegroundWindow().ToInt64(); }

    /// Bring a window to the front. Windows lets only the program in front do so: this thread joins its input for the moment.
    public static void Raise(long id)
    {
        const int Restore = 9;
        IntPtr window = new IntPtr(id);
        uint unused;
        uint front = GetWindowThreadProcessId(GetForegroundWindow(), out unused), own = GetCurrentThreadId();
        bool joined = front != own && AttachThreadInput(own, front, true);
        try
        {
            if (IsIconic(window)) ShowWindow(window, Restore);
            BringWindowToTop(window);
            SetForegroundWindow(window);
        }
        finally { if (joined) AttachThreadInput(own, front, false); }
    }

    /// Save a picture of a window, covered or not. Returns its width and height.
    public static string Capture(long id, string file)
    {
        const uint WithContent = 2;
        SeeRealPixels();
        RECT r;
        if (!GetWindowRect(new IntPtr(id), out r)) throw new Exception("the window is gone");
        int width = r.Right - r.Left, height = r.Bottom - r.Top;
        if (width <= 0 || height <= 0) throw new Exception("the window has no size");
        using (Bitmap picture = new Bitmap(width, height, PixelFormat.Format32bppRgb))
        {
            using (Graphics graphics = Graphics.FromImage(picture))
            {
                IntPtr canvas = graphics.GetHdc();
                bool drawn = PrintWindow(new IntPtr(id), canvas, WithContent);
                graphics.ReleaseHdc(canvas);
                if (!drawn) throw new Exception("the window gave no picture");
            }
            picture.Save(file, ImageFormat.Png);
        }
        return width + "\t" + height;
    }

    // ---- the elements of a window

    static readonly AutomationProperty[] Properties =
    {
        AutomationElement.NameProperty, AutomationElement.AutomationIdProperty, AutomationElement.ControlTypeProperty,
        AutomationElement.LocalizedControlTypeProperty, AutomationElement.IsEnabledProperty, AutomationElement.BoundingRectangleProperty,
        ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty
    };

    /// What an element can do, a letter each.
    static readonly KeyValuePair<char, AutomationProperty>[] Abilities =
    {
        Can('i', AutomationElement.IsInvokePatternAvailableProperty), Can('t', AutomationElement.IsTogglePatternAvailableProperty),
        Can('s', AutomationElement.IsSelectionItemPatternAvailableProperty), Can('e', AutomationElement.IsExpandCollapsePatternAvailableProperty),
        Can('v', AutomationElement.IsScrollItemPatternAvailableProperty), Can('w', AutomationElement.IsValuePatternAvailableProperty),
        Can('n', AutomationElement.IsRangeValuePatternAvailableProperty), Can('c', AutomationElement.IsScrollPatternAvailableProperty)
    };

    static KeyValuePair<char, AutomationProperty> Can(char letter, AutomationProperty property)
    {
        return new KeyValuePair<char, AutomationProperty>(letter, property);
    }

    /// The elements of the last Read, which Act and Scroll mean by their place.
    static readonly List<AutomationElement> elements = new List<AutomationElement>();

    /// The elements of a window, at most max, each before its children: a line each. One call reads them all.
    public static string Read(long window, int max)
    {
        SeeRealPixels();
        CacheRequest request = new CacheRequest();
        request.TreeScope = TreeScope.Subtree;
        foreach (AutomationProperty property in Properties) request.Add(property);
        foreach (KeyValuePair<char, AutomationProperty> ability in Abilities) request.Add(ability.Value);
        AutomationElement root;
        using (request.Activate()) root = AutomationElement.FromHandle(new IntPtr(window));
        elements.Clear();
        StringBuilder lines = new StringBuilder();
        Visit(root, 0, max, lines);
        return lines.ToString();
    }

    static void Visit(AutomationElement element, int depth, int max, StringBuilder lines)
    {
        if (elements.Count >= max || depth > DeepestLevel) return;
        List<AutomationElement> children = Children(element);
        elements.Add(element);

        ControlType type = element.GetCachedPropertyValue(AutomationElement.ControlTypeProperty) as ControlType;
        string said = Text(element, AutomationElement.LocalizedControlTypeProperty);
        // Only a word of the program's own: the usual ones are in the user's language.
        string own = type != null && said == type.LocalizedControlType ? "" : said;
        string kind = type == null ? "" : type.ProgrammaticName.Replace("ControlType.", "");
        string name = Text(element, AutomationElement.NameProperty);
        if (name.Trim() == "") name = Text(element, AutomationElement.AutomationIdProperty);
        StringBuilder abilities = new StringBuilder();
        foreach (KeyValuePair<char, AutomationProperty> ability in Abilities)
            if (true.Equals(element.GetCachedPropertyValue(ability.Value))) abilities.Append(ability.Key);
        object at = element.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty);
        System.Windows.Rect r = at is System.Windows.Rect ? (System.Windows.Rect)at : System.Windows.Rect.Empty;
        if (r.IsEmpty) r = new System.Windows.Rect(0, 0, 0, 0);
        bool disabled = false.Equals(element.GetCachedPropertyValue(AutomationElement.IsEnabledProperty));

        Row(lines, depth, children.Count, kind, own, disabled ? 1 : 0, abilities, (int)r.Left, (int)r.Top, (int)r.Right, (int)r.Bottom, name, ValueOf(element, type));
        foreach (AutomationElement child in children) Visit(child, depth + 1, max, lines);
    }

    /// What it holds; of a check box or a radio button whether it is on, in the words of the other systems.
    static string ValueOf(AutomationElement element, ControlType type)
    {
        if (true.Equals(element.GetCachedPropertyValue(AutomationElement.IsTogglePatternAvailableProperty)))
        {
            object state = element.GetCachedPropertyValue(TogglePattern.ToggleStateProperty);
            return ToggleState.On.Equals(state) ? "on" : ToggleState.Off.Equals(state) ? "off" : "mixed";
        }
        if (type == ControlType.RadioButton) return true.Equals(element.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty)) ? "on" : "off";
        return Text(element, ValuePattern.ValueProperty);
    }

    static List<AutomationElement> Children(AutomationElement element)
    {
        List<AutomationElement> found = new List<AutomationElement>();
        try { foreach (AutomationElement child in element.CachedChildren) found.Add(child); }
        catch (InvalidOperationException) { }
        return found;
    }

    static string Text(AutomationElement element, AutomationProperty property)
    {
        return element.GetCachedPropertyValue(property) as string ?? "";
    }

    static T Pattern<T>(int at, AutomationPattern pattern) where T : BasePattern
    {
        return (T)elements[at].GetCurrentPattern(pattern);
    }

    /// Do one thing with an element. False: it cannot.
    public static bool Act(int at, string what, string text)
    {
        switch (what)
        {
            case "invoke": Pattern<InvokePattern>(at, InvokePattern.Pattern).Invoke(); return true;
            case "toggle": Pattern<TogglePattern>(at, TogglePattern.Pattern).Toggle(); return true;
            case "select": Pattern<SelectionItemPattern>(at, SelectionItemPattern.Pattern).Select(); return true;
            case "expand": Pattern<ExpandCollapsePattern>(at, ExpandCollapsePattern.Pattern).Expand(); return true;
            case "collapse": Pattern<ExpandCollapsePattern>(at, ExpandCollapsePattern.Pattern).Collapse(); return true;
            case "open":
                ExpandCollapsePattern part = Pattern<ExpandCollapsePattern>(at, ExpandCollapsePattern.Pattern);
                if (part.Current.ExpandCollapseState == ExpandCollapseState.Expanded) part.Collapse(); else part.Expand();
                return true;
            case "show": Pattern<ScrollItemPattern>(at, ScrollItemPattern.Pattern).ScrollIntoView(); return true;
            case "write": Pattern<ValuePattern>(at, ValuePattern.Pattern).SetValue(text); return true;
            case "append":
                // There is no caret here: the text goes at the end.
                ValuePattern field = Pattern<ValuePattern>(at, ValuePattern.Pattern);
                field.SetValue(field.Current.Value + text);
                return true;
            case "number":
                Pattern<RangeValuePattern>(at, RangeValuePattern.Pattern).SetValue(double.Parse(text, System.Globalization.CultureInfo.InvariantCulture));
                return true;
            case "default": return Default(elements[at]);
            default: throw new ArgumentException(what);
        }
    }

    [DllImport("oleacc.dll")]
    static extern int AccessibleObjectFromWindow(IntPtr window, uint part, ref Guid kind, [MarshalAs(UnmanagedType.IUnknown)] out object found);

    /// The default action of an old control, which UI Automation does not know but its window tells.
    static bool Default(AutomationElement element)
    {
        const uint Client = 0xFFFFFFFC;
        int window = element.Current.NativeWindowHandle;
        if (window == 0) return false;
        Guid kind = typeof(Accessibility.IAccessible).GUID;
        object found;
        if (AccessibleObjectFromWindow(new IntPtr(window), Client, ref kind, out found) != 0) return false;
        Accessibility.IAccessible control = found as Accessibility.IAccessible;
        try
        {
            if (control == null || string.IsNullOrEmpty(control.get_accDefaultAction(0))) return false;
            control.accDoDefaultAction(0);
            return true;
        }
        catch (COMException) { return false; }
        catch (NotImplementedException) { return false; }
    }

    /// Scroll an element page by page: -1, 0 or 1 across and down.
    public static void Scroll(int at, int across, int down, int pages)
    {
        ScrollPattern pattern = Pattern<ScrollPattern>(at, ScrollPattern.Pattern);
        for (int i = 0; i < pages; i++) pattern.Scroll(Amount(across), Amount(down));
    }

    static ScrollAmount Amount(int way)
    {
        return way == 0 ? ScrollAmount.NoAmount : way > 0 ? ScrollAmount.LargeIncrement : ScrollAmount.LargeDecrement;
    }

    // ---- the real keyboard and pointer

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int X, Y; public uint Data, Flags, Time; public IntPtr Extra; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort Key, Scan; public uint Flags, Time; public IntPtr Extra; }

    [StructLayout(LayoutKind.Explicit)]
    struct Either { [FieldOffset(0)] public MOUSEINPUT Mouse; [FieldOffset(0)] public KEYBDINPUT Keyboard; }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint Type; public Either What; }

    [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);

    static bool Send(List<INPUT> inputs)
    {
        const int AtOnce = 1000;
        for (int i = 0; i < inputs.Count; i += AtOnce)
        {
            INPUT[] some = inputs.GetRange(i, Math.Min(AtOnce, inputs.Count - i)).ToArray();
            if (SendInput((uint)some.Length, some, Marshal.SizeOf(typeof(INPUT))) != some.Length) return false;
        }
        return true;
    }

    static INPUT Key(ushort key, ushort scan, uint flags)
    {
        INPUT input = new INPUT { Type = 1 };
        input.What.Keyboard = new KEYBDINPUT { Key = key, Scan = scan, Flags = flags };
        return input;
    }

    static INPUT Button(uint flags)
    {
        INPUT input = new INPUT { Type = 0 };
        input.What.Mouse = new MOUSEINPUT { Flags = flags };
        return input;
    }

    /// Keys as "key,character,flags" with ";" between them. False: Windows took them not all.
    public static bool Keys(string strokes)
    {
        const uint Up = 2;
        List<INPUT> inputs = new List<INPUT>();
        foreach (string stroke in strokes.Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries))
        {
            string[] parts = stroke.Split(',');
            inputs.Add(Key(ushort.Parse(parts[0]), ushort.Parse(parts[1]), uint.Parse(parts[2])));
        }
        if (Send(inputs)) return true;
        // Shift, Ctrl, Alt or the Windows key must not stay down.
        List<INPUT> release = new List<INPUT>();
        foreach (ushort modifier in new ushort[] { 0x10, 0x11, 0x12, 0x5b }) release.Add(Key(modifier, 0, Up));
        Send(release);
        return false;
    }

    /// Click a point of a window, then put the pointer back. "elsewhere": another program's window is at that point.
    public static string Click(long id, int x, int y)
    {
        const uint Root = 2, RootOwner = 3, LeftDown = 2, LeftUp = 4;
        SeeRealPixels();
        IntPtr window = new IntPtr(id), there = WindowFromPoint(new POINT { X = x, Y = y });
        uint ours, theirs;
        GetWindowThreadProcessId(window, out ours);
        GetWindowThreadProcessId(there, out theirs);
        if (there == IntPtr.Zero || (ours != theirs && GetAncestor(there, Root) != window && GetAncestor(there, RootOwner) != window)) return "elsewhere";
        POINT before;
        GetCursorPos(out before);
        if (!SetCursorPos(x, y)) return "blocked";
        List<INPUT> click = new List<INPUT>();
        click.Add(Button(LeftDown));
        click.Add(Button(LeftUp));
        bool ok = Send(click);
        Thread.Sleep(50);
        SetCursorPos(before.X, before.Y);
        return ok ? "ok" : "blocked";
    }
}
