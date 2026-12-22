using System;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class Program
{
    internal const string Title = "幕序 · 短剧工作室";
    internal const string ServiceName = "StudioService.exe";
    internal static string Home, Runtime;
    internal static int Port = 14317;
    internal static bool Testing;

    internal static void Trace(string message)
    {
        if (!Testing) return;
        Directory.CreateDirectory(Home);
        File.AppendAllText(Path.Combine(Home, "startup.log"), message + Environment.NewLine);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        bool serverOnly = args.Length == 1 && args[0] == "--no-open";
        try
        {
            string test = Environment.GetEnvironmentVariable("MUXU_DESKTOP_TEST_DIR");
            Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "MuxuStudio");
            if (!String.IsNullOrEmpty(test) && Path.IsPathRooted(test))
            {
                Home = Path.Combine(Path.GetFullPath(test), "MuxuStudio");
                Testing = true;
                Trace("Starting");
                int port;
                if (Int32.TryParse(Environment.GetEnvironmentVariable("MUXU_DESKTOP_TEST_PORT"), out port)
                    && port >= 1024 && port <= 65535) Port = port;
            }

            Runtime = Path.Combine(Home, "runtime", Bundle.Version + "-" +
                Bundle.Files[ServiceName].Substring(0, 16));
            if (serverOnly)
            {
                Unpack();
                using (var child = Service.Start(false))
                {
                    child.WaitForExit();
                    return child.ExitCode;
                }
            }

            // One independent foreground window per Windows session and data folder.
            string key;
            using (var input = new MemoryStream(Encoding.UTF8.GetBytes(Home.ToUpperInvariant())))
                key = @"Local\MuxuStudio-" + Digest(input).Substring(0, 20);
            bool first;
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, key, out first))
            {
                if (!first)
                {
                    show.Set();
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Unpack();
                Trace("Extracted");
                AppDomain.CurrentDomain.AssemblyResolve += ResolveWebView;
                return OpenWindow(show);
            }
        }
        catch (Exception error)
        {
            if (Testing) Trace(error.ToString());
            else if (!serverOnly) MessageBox.Show("无法启动工作室。\n" + error.GetBaseException().Message,
                Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // Keep the JIT from resolving WebView2 types until after extraction.
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int OpenWindow(EventWaitHandle show)
    {
        using (var window = new StudioWindow(show))
        {
            Application.Run(window);
            return window.Result;
        }
    }

    private static Assembly ResolveWebView(object sender, ResolveEventArgs e)
    {
        var name = new AssemblyName(e.Name).Name + ".dll";
        if (!Bundle.Files.ContainsKey(name) || !name.StartsWith("Microsoft.Web.WebView2.")) return null;
        return Assembly.LoadFrom(Path.Combine(Runtime, name));
    }

    private static string Digest(Stream input)
    {
        using (var hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
    }

    private static bool Matches(string path, string expected)
    {
        if (!File.Exists(path)) return false;
        using (var input = File.OpenRead(path)) return Digest(input) == expected;
    }

    // Never load dependencies out of the current working directory. Only publish
    // a fully copied and verified file, including on first launch after an update.
    private static void Unpack()
    {
        Directory.CreateDirectory(Runtime);
        foreach (var entry in Bundle.Files)
        {
            string path = Path.Combine(Runtime, entry.Key);
            if (Matches(path, entry.Value)) continue;
            string temp = path + "." + Guid.NewGuid().ToString("N");
            try
            {
                using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream(entry.Key))
                using (var target = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    source.CopyTo(target);
                if (!Matches(temp, entry.Value)) throw new InvalidDataException("安装文件损坏，请重新复制 EXE。");
                try
                {
                    if (File.Exists(path)) File.Replace(temp, path, null);
                    else File.Move(temp, path);
                }
                catch (IOException)
                {
                    if (!Matches(path, entry.Value)) throw;
                }
            }
            finally
            {
                File.Delete(temp);
            }
        }
    }
}
