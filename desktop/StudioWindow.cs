using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class StudioWindow : Form
{
    private readonly EventWaitHandle show;
    private readonly WebView2 view = new WebView2();
    private readonly Label splash = new Label();
    private readonly System.Windows.Forms.Timer activation = new System.Windows.Forms.Timer();
    private Process service;
    private bool loaded, checking, closing;
    internal int Result;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr handle, int attr, ref int value, int length);

    internal StudioWindow(EventWaitHandle activate)
    {
        show = activate;
        Text = Program.Title + "  v" + Bundle.Version;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(16, 17, 19);
        StartPosition = FormStartPosition.CenterScreen;
        Rectangle area = Screen.FromPoint(Cursor.Position).WorkingArea;
        MinimumSize = new Size(Math.Min(880, area.Width), Math.Min(600, area.Height));
        Size = new Size((int)(area.Width * .9), (int)(area.Height * .9));
        if (area.Width <= 1440 || area.Height <= 860) WindowState = FormWindowState.Maximized;
        splash.Dock = DockStyle.Fill;
        splash.Text = "幕序  ·  正在打开工作室…";
        splash.Font = new Font("Microsoft YaHei UI", 14);
        splash.ForeColor = Color.FromArgb(213, 251, 114);
        splash.TextAlign = ContentAlignment.MiddleCenter;
        view.Dock = DockStyle.Fill;
        view.DefaultBackgroundColor = BackColor;
        Controls.Add(splash);
        Controls.Add(view);
        activation.Interval = 250;
        activation.Tick += delegate {
            if (!show.WaitOne(0)) return;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            view.Focus();
        };
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        activation.Start();
        int dark = 1;
        DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
        try
        {
            Program.Trace("Shown");
            CoreWebView2Environment.SetLoaderDllFolderPath(Program.Runtime);
            service = Service.Start(true);
            var ready = Service.WaitUntilReady(service);
            var environment = CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Home, "WebView2"));
            await Task.WhenAll(ready, environment);
            Program.Trace("Service and WebView2 ready");
            if (closing) return;
            await view.EnsureCoreWebView2Async(await environment);
            if (closing) return;
            Configure(view.CoreWebView2);
            Program.Trace("Navigating");
            service.SynchronizingObject = this;
            service.Exited += delegate {
                if (!closing) Fail("本地服务意外退出。请重新启动工作室。");
            };
            service.EnableRaisingEvents = true;
            view.CoreWebView2.Navigate(Service.Origin);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            Fail("此电脑缺少 Microsoft Edge WebView2 运行时。请安装微软 WebView2 Evergreen Runtime 后重试。");
        }
        catch (Exception error) { Program.Trace(error.ToString()); Fail(error.GetBaseException().Message); }
    }

    private void Configure(CoreWebView2 core)
    {
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsBuiltInErrorPageEnabled = false;
        core.Settings.IsSwipeNavigationEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = true;
        core.WebMessageReceived += (s, e) => {
            // Only this top-level app page can request the fixed profile folder.
            // Never accept a path, URL or shell arguments from web content.
            if (closing || !loaded || e.Source != Service.Origin || core.Source != Service.Origin ||
                e.WebMessageAsJson != "\"open-project-folder\"") return;
            OpenProjectFolder(core);
        };
        core.NewWindowRequested += (s, e) => e.Handled = true;
        core.NavigationStarting += (s, e) => {
            if (e.Uri != Service.Origin) e.Cancel = true;
        };
        core.AddWebResourceRequestedFilter(Service.Origin + "*",
            CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (s, e) => {
            if (e.Request.Uri.StartsWith(Service.Origin, StringComparison.Ordinal))
                e.Request.Headers.SetHeader("X-Muxu-Session", Service.Ticket);
        };
        core.NavigationCompleted += async (s, e) => {
            Program.Trace("Navigation " + e.HttpStatusCode + " " + e.WebErrorStatus);
            if (closing || loaded) return;
            if (!e.IsSuccess || e.HttpStatusCode != 200)
            {
                Fail("工作室页面未能加载，请重新启动软件。");
                return;
            }
            loaded = true;
            splash.Hide();
            view.Focus();
            if (Program.Testing)
            {
                try { await Acceptance.Verify(core); }
                catch (Exception error) { Fail(error.Message); }
            }
        };
        core.DownloadStarting += SaveDownload;
    }

    private void OpenProjectFolder(CoreWebView2 core)
    {
        try
        {
            // This WebView profile stores every project in the same IndexedDB.
            string profile = core.Profile.ProfilePath;
            if (String.IsNullOrEmpty(profile) || !Path.IsPathRooted(profile))
                throw new DirectoryNotFoundException();
            string folder = Path.Combine(profile, "IndexedDB");
            if (!Directory.Exists(folder)) throw new DirectoryNotFoundException(folder);
            if (Program.Testing) Program.Trace("ProjectFolder " + folder);
            else
            {
                var start = new ProcessStartInfo(folder) { UseShellExecute = true, Verb = "open" };
                using (Process explorer = Process.Start(start)) { }
            }
        }
        catch (Exception error)
        {
            Program.Trace(error.ToString());
            core.PostWebMessageAsString("project-folder-error");
            return;
        }
        core.PostWebMessageAsString("project-folder-opened");
    }

    // Return to the UI message loop before showing a modal system dialog.
    private void SaveDownload(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        var pending = e.GetDeferral();
        e.Handled = true;
        BeginInvoke(new Action(delegate {
            try
            {
                using (var save = new SaveFileDialog())
                {
                    save.FileName = Path.GetFileName(e.ResultFilePath);
                    save.DefaultExt = Path.GetExtension(save.FileName).TrimStart('.');
                    save.OverwritePrompt = true;
                    save.RestoreDirectory = true;
                    if (save.ShowDialog(this) == DialogResult.OK) e.ResultFilePath = save.FileName;
                    else e.Cancel = true;
                }
            }
            finally { pending.Complete(); }
        }));
    }

    private void Fail(string reason)
    {
        if (closing) return;
        closing = true;
        Result = 1;
        BeginInvoke(new Action(delegate {
            if (Program.Testing) Program.Trace(reason);
            else MessageBox.Show(this, reason, Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }));
    }

    protected override async void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (closing || !loaded || e.CloseReason != CloseReason.UserClosing)
        {
            closing = true;
            return;
        }
        e.Cancel = true;
        if (checking) return;
        checking = true;
        bool busy;
        try
        {
            var check = view.CoreWebView2.ExecuteScriptAsync("document.documentElement.dataset.busy === 'true'");
            busy = await Task.WhenAny(check, Task.Delay(1500)) != check || await check != "false";
        }
        catch { busy = true; }
        checking = false;
        if (closing) return;
        if (busy && MessageBox.Show(this, "仍有未保存的内容或正在运行的任务。确定要退出工作室吗？",
            Program.Title, MessageBoxButtons.YesNo, MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        closing = true;
        BeginInvoke(new Action(Close));
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        activation.Dispose();
        view.Dispose();
        Service.Stop(service);
        base.OnFormClosed(e);
    }
}
