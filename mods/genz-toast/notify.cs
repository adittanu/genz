// Windows notifications for Herdr's alerts (genz-toast).
// Compiled once by the mod (csc, .NET Framework, C# 5) into data/genz-toast/.
//
//   notify.exe show <title> <body> <terminal|-> [<attribution>]
//       Registers the herdr-genz: link (HKCU, this exe), shows a silent Windows toast as Herdr
//       (Herdr already played its sound) and flashes Herdr's taskbar button until Herdr comes to
//       the front. Clicking the toast opens herdr-genz:agent/<terminal>. The attribution is the
//       small line at the bottom (where the agent is).
//   notify.exe herdr-genz:agent/<terminal>
//       What a click runs: shows that agent in Herdr and brings Herdr's window to the front.
//       Only a terminal address is read from the link, and only agent.focus is run, so a web page
//       opening such a link can do no more than that.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

public static class GenzNotify
{
    const string Scheme = "herdr-genz";
    static readonly Regex Address = new Regex("^[A-Za-z0-9_.-]{1,64}(/[A-Za-z0-9_.-]{1,64})?$");

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32.dll")] static extern bool FlashWindowEx(ref FlashInfo info);

    [StructLayout(LayoutKind.Sequential)]
    struct FlashInfo { public uint cbSize; public IntPtr hwnd; public uint dwFlags; public uint uCount; public uint dwTimeout; }
    const uint FLASHW_TRAY = 2, FLASHW_TIMERNOFG = 12;

    public static int Main(string[] args)
    {
        try
        {
            if (args.Length >= 1 && args[0] == "show") return Show(args);
            if (args.Length >= 1 && args[0].StartsWith(Scheme + ":", StringComparison.OrdinalIgnoreCase)) return Open(args[0]);
            return 2;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }

    static Process Herdr()
    {
        foreach (Process p in Process.GetProcessesByName("herdr-app"))
        {
            if (p.MainWindowHandle != IntPtr.Zero) return p;
        }
        return null;
    }

    static int Show(string[] args)
    {
        string title = args.Length > 1 ? args[1] : "Herdr";
        string body = args.Length > 2 ? args[2] : "";
        string terminal = args.Length > 3 && Address.IsMatch(args[3]) && args[3] != "-" ? args[3] : null;
        string where = args.Length > 4 ? args[4] : "";
        string exe = Process.GetCurrentProcess().MainModule.FileName;
        Register(exe);

        Process herdr = Herdr();
        // Herdr's Start menu entry has no AUMID of its own, so Windows names it by the exe's path.
        string appId = herdr != null ? herdr.MainModule.FileName
            : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) + "\\Programs\\herdr-app\\herdr-app.exe";

        string launch = terminal != null ? Scheme + ":agent/" + terminal : Scheme + ":app";
        string xml =
            "<toast launch=\"" + SecurityElement.Escape(launch) + "\" activationType=\"protocol\">" +
            "<visual><binding template=\"ToastGeneric\">" +
            "<text hint-maxLines=\"1\">" + SecurityElement.Escape(title) + "</text>" +
            (body.Length > 0 ? "<text>" + SecurityElement.Escape(body) + "</text>" : "") +
            (where.Length > 0 ? "<text placement=\"attribution\">" + SecurityElement.Escape(where) + "</text>" : "") +
            "</binding></visual>" +
            "<audio silent=\"true\"/>" +
            "</toast>";
        XmlDocument doc = new XmlDocument();
        doc.LoadXml(xml);
        ToastNotification toast = new ToastNotification(doc);
        // One toast per agent: a newer alert for it replaces the older one in the Action Center.
        toast.Tag = terminal != null ? terminal.Replace("/", "_") : "app";
        toast.Group = "herdr";
        ToastNotificationManager.CreateToastNotifier(appId).Show(toast);

        // The taskbar button keeps flashing until Herdr is the window in front again.
        if (herdr != null)
        {
            FlashInfo f = new FlashInfo();
            f.cbSize = (uint)Marshal.SizeOf(typeof(FlashInfo));
            f.hwnd = herdr.MainWindowHandle;
            f.dwFlags = FLASHW_TRAY | FLASHW_TIMERNOFG;
            FlashWindowEx(ref f);
        }
        return 0;
    }

    // HKCU\Software\Classes\herdr-genz -> "<this exe>" "%1". Rewritten only when the exe moved.
    static void Register(string exe)
    {
        string command = "\"" + exe + "\" \"%1\"";
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey("Software\\Classes\\" + Scheme + "\\shell\\open\\command"))
        {
            if ((key.GetValue("") as string) == command) return;
            key.SetValue("", command);
        }
        using (RegistryKey root = Registry.CurrentUser.CreateSubKey("Software\\Classes\\" + Scheme))
        {
            root.SetValue("", "URL:Herdr agent (genz-toast)");
            root.SetValue("URL Protocol", "");
        }
    }

    static int Open(string link)
    {
        string rest = link.Substring(Scheme.Length + 1).Trim('/');
        string terminal = null;
        if (rest.StartsWith("agent/", StringComparison.OrdinalIgnoreCase))
        {
            terminal = Uri.UnescapeDataString(rest.Substring(6)).TrimEnd('/');
            if (!Address.IsMatch(terminal)) terminal = null;
        }

        Process herdr = Herdr();
        if (herdr == null) return 3;
        IntPtr h = herdr.MainWindowHandle;
        AllowSetForegroundWindow(herdr.Id);
        if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
        SetForegroundWindow(h);

        if (terminal != null)
        {
            ProcessStartInfo info = new ProcessStartInfo(herdr.MainModule.FileName,
                "do agent.focus \"{\\\"terminal\\\":\\\"" + terminal + "\\\"}\"");
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            using (Process p = Process.Start(info)) { p.WaitForExit(10000); }
        }
        return 0;
    }
}
