using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Threading.Tasks;

internal static class Service
{
    internal static string Origin { get { return "http://127.0.0.1:" + Program.Port + "/"; } }
    internal static readonly string Ticket = NewTicket();

    private static string NewTicket()
    {
        byte[] bytes = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        return Convert.ToBase64String(bytes);
    }

    internal static Process Start(bool desktop)
    {
        var options = new ProcessStartInfo {
            FileName = Path.Combine(Program.Runtime, Program.ServiceName),
            Arguments = desktop ? "--desktop" : "--no-open --supervised",
            WorkingDirectory = Program.Runtime,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        options.EnvironmentVariables["MUXU_STUDIO_HOME"] = Program.Home;
        if (desktop)
        {
            options.EnvironmentVariables["PORT"] = Program.Port.ToString();
            options.EnvironmentVariables["MUXU_DESKTOP_TICKET"] = Ticket;
        }
        var child = Process.Start(options);
        child.BeginErrorReadLine();
        if (!desktop) child.BeginOutputReadLine();
        return child;
    }

    internal static async Task WaitUntilReady(Process child)
    {
        var reading = child.StandardOutput.ReadLineAsync();
        if (await Task.WhenAny(reading, Task.Delay(60000)) != reading)
            throw new TimeoutException("本地服务启动超时。请关闭后重试。");
        string status = await reading;
        if (status == "PORT_BUSY")
            throw new IOException("本机端口 " + Program.Port + " 已被占用，请关闭占用该端口的程序再试。");
        if (status != "READY") throw new IOException("无法启动工作室的本地服务。");
    }

    internal static void Stop(Process child)
    {
        if (child == null) return;
        using (child)
        {
            try { child.StandardInput.Close(); }
            catch (IOException) { }
            if (!child.WaitForExit(1800))
            {
                try { child.Kill(); }
                catch (InvalidOperationException) { }
            }
        }
    }
}
