// AI Bucket Monitor - Windows tray host.
// Copyright (c) 2026 AJACE Holdings LLC. Released under the MIT License (see LICENSE).
//
// A small program that makes AI Bucket Monitor behave like a normal Windows app:
//   * one notification-area icon, one running copy;
//   * starts the local server (the bundled node.exe running server\index.ts) when it is not running;
//   * opens the dashboard by running the app's own PowerShell launcher (scripts\Start-AIBucketMonitor.ps1);
//   * shows a tooltip with the number of live providers, and a menu to pause monitoring, start with
//     Windows, open the data folder, and exit.
//
// Only 127.0.0.1 is ever contacted, and nothing is sent anywhere. Built with the .NET Framework
// C# compiler that ships with Windows (C# 5): see scripts\stage-release.ps1.
//
// Command line:
//   (none)             start (or, when already running, ask the running copy to open the dashboard)
//   --no-browser       start without opening the dashboard (used for "Start with Windows")
//   --exit             ask the running copy to stop the server and exit, then make sure the server
//                      from this folder is gone (used by the installer and uninstaller).
//                      Exit code 0 = nothing was running, 10 = a running copy was stopped, 2 = something
//                      from this folder could not be stopped, 4 = given --port or --data-dir, and the
//                      running copy has other ones (it is left running).
//   --reset-password   run the admin-password reset in a console window
//   --port N           server port, like ABM_PORT
//   --data-dir PATH    data folder, like ABM_DATA_DIR
//   --via-desktop      this copy was started through the Windows desktop on purpose (see below)
//
// Environment (the same ones the server and the PowerShell launcher honour):
//   ABM_DATA_DIR       data folder (default %LOCALAPPDATA%\AIBucketMonitor)
//   ABM_PORT           server port (default 4829)
//   ABM_NO_BROWSER=1   never open a browser (testing)
//
// Started from inside a packaged app (the Claude desktop app's Code tab, for one), Windows would give
// this program and the server a private copy of %LOCALAPPDATA%, and so a separate data folder. This
// program then asks the Windows desktop to start it again, outside the package, and exits (see
// PackageContainer below and server\lib\packageContainer.ts).

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace AIBucketMonitor
{
    internal enum ServerState
    {
        /// <summary>Nothing answers on the port.</summary>
        Down,
        /// <summary>Something answers that is not AI Bucket Monitor.</summary>
        Foreign,
        /// <summary>Answers as AI Bucket Monitor but cannot prove it is this account's server.</summary>
        Unproven,
        /// <summary>The server this Windows account started (proved with the shutdown token).</summary>
        Ours
    }

    // ------------------------------------------------------------------------------------------
    // Where things are
    // ------------------------------------------------------------------------------------------
    internal static class AppEnv
    {
        public const string Product = "AI Bucket Monitor";
        public const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        public const string RunValueName = "AIBucketMonitor";
        public const string ExpectedApp = "ai-bucket-monitor";

        public static readonly string ExePath = Application.ExecutablePath;
        public static readonly string AppDir = Path.GetDirectoryName(Application.ExecutablePath);
        public static readonly string ServerEntry = Path.Combine(AppDir, Path.Combine("server", "index.ts"));
        public static readonly string ScriptsDir = Path.Combine(AppDir, "scripts");
        public static readonly string StartScript = Path.Combine(ScriptsDir, "Start-AIBucketMonitor.ps1");
        public static readonly string StopScript = Path.Combine(ScriptsDir, "Stop-AIBucketMonitor.ps1");
        public static readonly string ResetScript = Path.Combine(ScriptsDir, "Reset-AdminPassword.ps1");
        public static readonly string BundledNode = Path.Combine(AppDir, Path.Combine("node", "node.exe"));

        public static readonly int Port = ReadPort();
        public static readonly string DataDir = ReadDataDir();

        // An explicit static constructor makes the fields above initialise exactly when first used, never
        // earlier: Program.Main puts --port and --data-dir into the environment before that.
        static AppEnv() { }

        public static string RuntimeDir { get { return Path.Combine(DataDir, "runtime"); } }
        public static string LogDir { get { return Path.Combine(DataDir, "logs"); } }
        public static string TokenFile { get { return Path.Combine(RuntimeDir, "shutdown.token"); } }
        public static string PidFile { get { return Path.Combine(RuntimeDir, "server.pid"); } }

        /// <summary>True when the program folder carries its own node.exe (an installed copy).</summary>
        public static bool UsesBundledNode { get { return File.Exists(BundledNode); } }

        /// <summary>The Node.js to run the server with: the bundled one, else the first node.exe on PATH (a source checkout).</summary>
        public static string NodeExe
        {
            get
            {
                if (File.Exists(BundledNode)) return BundledNode;
                string path = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
                foreach (string raw in path.Split(';'))
                {
                    string dir = raw.Trim().Trim('"');
                    if (dir.Length == 0) continue;
                    try
                    {
                        string candidate = Path.Combine(dir, "node.exe");
                        if (File.Exists(candidate)) return candidate;
                    }
                    catch (ArgumentException) { }
                }
                return null;
            }
        }

        public static bool NoBrowserRequested()
        {
            return Environment.GetEnvironmentVariable("ABM_NO_BROWSER") == "1";
        }

        public static string Version
        {
            get
            {
                try
                {
                    object[] attrs = Assembly.GetExecutingAssembly().GetCustomAttributes(typeof(AssemblyInformationalVersionAttribute), false);
                    if (attrs.Length > 0) return ((AssemblyInformationalVersionAttribute)attrs[0]).InformationalVersion;
                }
                catch (Exception) { }
                return Application.ProductVersion;
            }
        }

        private static int ReadPort()
        {
            int n;
            string raw = Environment.GetEnvironmentVariable("ABM_PORT");
            if (!string.IsNullOrEmpty(raw) && int.TryParse(raw.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out n) && n > 0 && n < 65536)
                return n;
            return 4829;
        }

        /// <summary>
        /// True for the default port and data folder. Only such a copy ends every server of this program folder
        /// on Exit; a copy run with others (a test copy, say) ends only the server its own data folder records.
        /// </summary>
        public static bool IsDefaultConfig
        {
            get
            {
                if (Port != 4829) return false;
                try
                {
                    return string.Equals(Path.GetFullPath(DataDir).TrimEnd('\\'), Path.GetFullPath(DefaultDataDir()).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
                }
                catch (Exception)
                {
                    return false;
                }
            }
        }

        private static string DefaultDataDir()
        {
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(local, "AIBucketMonitor");
        }

        private static string ReadDataDir()
        {
            string raw = Environment.GetEnvironmentVariable("ABM_DATA_DIR");
            if (!string.IsNullOrEmpty(raw))
            {
                try { return Path.GetFullPath(Path.Combine(AppDir, raw)); }
                catch (Exception) { }
            }
            return DefaultDataDir();
        }
    }

    // ------------------------------------------------------------------------------------------
    // A small log of this program's own decisions: <data>\logs\tray.log. No tokens, ever.
    // ------------------------------------------------------------------------------------------
    internal static class Log
    {
        private static readonly object Gate = new object();

        public static void Write(string message)
        {
            try
            {
                lock (Gate)
                {
                    Directory.CreateDirectory(AppEnv.LogDir);
                    string file = Path.Combine(AppEnv.LogDir, "tray.log");
                    FileInfo info = new FileInfo(file);
                    if (info.Exists && info.Length > 1024 * 1024)
                    {
                        string old = file + ".old";
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(file, old);
                    }
                    File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) + " " + message + "\r\n");
                }
            }
            catch (Exception)
            {
                // Logging must never break the app.
            }
        }
    }

    // ------------------------------------------------------------------------------------------
    // HTTP to 127.0.0.1 only. No proxy, no keep-alive.
    // ------------------------------------------------------------------------------------------
    internal sealed class HttpResult
    {
        public int Status;
        public string Body = string.Empty;
        public string Error;
    }

    internal static class Http
    {
        public static HttpResult Request(string method, string pathAndQuery, string token, string jsonBody, int timeoutMs)
        {
            HttpResult result = new HttpResult();
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + pathAndQuery);
                req.Method = method;
                req.Proxy = null; // never through a system proxy: the token must not leave this PC
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.KeepAlive = false;
                req.AllowAutoRedirect = false;
                req.UserAgent = "AIBucketMonitorTray";
                if (token != null) req.Headers["x-shutdown-token"] = token;
                if (jsonBody != null)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
                    req.ContentType = "application/json";
                    req.ContentLength = bytes.Length;
                    using (Stream s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
                }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    result.Status = (int)resp.StatusCode;
                    result.Body = ReadBody(resp);
                }
            }
            catch (WebException ex)
            {
                HttpWebResponse resp = ex.Response as HttpWebResponse;
                if (resp != null)
                {
                    result.Status = (int)resp.StatusCode;
                    result.Body = ReadBody(resp);
                    resp.Close();
                }
                else
                {
                    result.Error = ex.Message;
                }
            }
            catch (Exception ex)
            {
                result.Error = ex.Message;
            }
            return result;
        }

        private static string ReadBody(HttpWebResponse resp)
        {
            try
            {
                using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    StringBuilder sb = new StringBuilder();
                    char[] buf = new char[4096];
                    int n;
                    while ((n = reader.Read(buf, 0, buf.Length)) > 0)
                    {
                        sb.Append(buf, 0, n);
                        if (sb.Length > 4 * 1024 * 1024) break; // a status answer is a few KB; never buffer more
                    }
                    return sb.ToString();
                }
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }
    }

    // ------------------------------------------------------------------------------------------
    // The server: verify it, start it, read its summary, stop it.
    // ------------------------------------------------------------------------------------------
    internal sealed class Summary
    {
        public int Live;
        public int Total;
        public bool Paused;
    }

    internal static class Server
    {
        private static readonly object StartGate = new object();

        public static string ReadToken()
        {
            try { return File.ReadAllText(AppEnv.TokenFile).Trim(); }
            catch (Exception) { return string.Empty; }
        }

        /// <summary>
        /// Same check as scripts\Start-AIBucketMonitor.ps1 (Test-OurServer): the server answers a random
        /// challenge with HMAC-SHA256 keyed by runtime\shutdown.token over "abm-health:&lt;port&gt;:&lt;challenge&gt;".
        /// Only this account can read the token, and the port is part of the proof.
        /// </summary>
        public static ServerState Probe()
        {
            string challenge = RandomHex(32);
            HttpResult r = Http.Request("GET", "/api/health?challenge=" + challenge, null, null, 2500);
            if (r.Status == 0) return ServerState.Down;
            if (r.Status != 200) return ServerState.Foreign;
            Dictionary<string, object> body = ParseObject(r.Body);
            if (body == null || !string.Equals(Get(body, "app") as string, AppEnv.ExpectedApp, StringComparison.Ordinal))
                return ServerState.Foreign;
            string token = ReadToken();
            string proof = Get(body, "proof") as string;
            if (token.Length == 0 || proof == null) return ServerState.Unproven;
            string expected = HmacHex(token, "abm-health:" + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + ":" + challenge);
            return FixedTimeEquals(proof, expected) ? ServerState.Ours : ServerState.Unproven;
        }

        /// <summary>The number of live providers, from the local summary. Null when it cannot be read.</summary>
        public static Summary FetchSummary()
        {
            string token = ReadToken();
            if (token.Length == 0) return null;
            HttpResult r = Http.Request("GET", "/api/internal/summary", token, null, 8000);
            if (r.Status != 200) return null;
            Dictionary<string, object> root = ParseObject(r.Body);
            Dictionary<string, object> dash = Get(root, "dashboard") as Dictionary<string, object>;
            if (dash == null) return null;
            Summary s = new Summary();
            Dictionary<string, object> monitoring = Get(dash, "monitoring") as Dictionary<string, object>;
            object enabled = Get(monitoring, "enabled");
            s.Paused = enabled is bool && !(bool)enabled;
            IEnumerable providers = Get(dash, "providers") as IEnumerable;
            if (providers != null)
            {
                foreach (object item in providers)
                {
                    Dictionary<string, object> p = item as Dictionary<string, object>;
                    if (p == null) continue;
                    string connection = Get(p, "connection") as string;
                    if (connection == "disabled") continue; // turned off by the owner: not counted
                    s.Total++;
                    if (connection == "connected") s.Live++;
                }
            }
            return s;
        }

        /// <summary>Pauses or resumes monitoring. Returns null on success, otherwise a short reason.</summary>
        public static string SetMonitoring(bool enabled)
        {
            string token = ReadToken();
            if (token.Length == 0) return "The server is not running.";
            if (Probe() != ServerState.Ours) return "The server did not prove it is this account's AI Bucket Monitor.";
            HttpResult r = Http.Request("POST", "/api/internal/monitoring", token, enabled ? "{\"enabled\":true}" : "{\"enabled\":false}", 8000);
            if (r.Status == 200) return null;
            if (r.Status == 404 || r.Status == 405) return "This version of the server cannot be paused from the tray. Use the toggle in the dashboard's Settings.";
            if (r.Status == 0) return "The server did not answer.";
            return "The server refused the request (HTTP " + r.Status.ToString(CultureInfo.InvariantCulture) + ").";
        }

        /// <summary>
        /// Desktop notifications the server has queued for the tray (usage alerts). Asking marks the tray as
        /// active, so the server does not show them itself. Each entry is { title, body }.
        /// </summary>
        public static List<string[]> TakePendingNotices()
        {
            List<string[]> notices = new List<string[]>();
            string token = ReadToken();
            if (token.Length == 0) return notices;
            HttpResult r = Http.Request("POST", "/api/internal/alerts/pending", token, "{}", 4000);
            if (r.Status != 200) return notices;
            Dictionary<string, object> root = ParseObject(r.Body);
            IEnumerable items = Get(root, "notices") as IEnumerable;
            if (items == null) return notices;
            foreach (object item in items)
            {
                Dictionary<string, object> n = item as Dictionary<string, object>;
                if (n == null) continue;
                string title = Get(n, "title") as string;
                string body = Get(n, "body") as string;
                if (string.IsNullOrEmpty(title) && string.IsNullOrEmpty(body)) continue;
                notices.Add(new string[] { title ?? string.Empty, body ?? string.Empty });
            }
            return notices;
        }

        /// <summary>
        /// Makes sure this account's server is running, starting it when nothing answers and
        /// <paramref name="allowStart"/> is set. Never ends another program.
        /// </summary>
        public static ServerState EnsureRunning(bool allowStart)
        {
            lock (StartGate)
            {
                ServerState s = Probe();
                if (s == ServerState.Ours || s == ServerState.Foreign) return s;
                if (s == ServerState.Unproven)
                {
                    // The runtime files are written once the port is bound, so give a server that is
                    // still starting a moment before deciding it can't prove itself.
                    for (int i = 0; i < 8 && s == ServerState.Unproven; i++)
                    {
                        Thread.Sleep(500);
                        s = Probe();
                    }
                    return s;
                }
                if (!allowStart) return s;
                return StartAndWait();
            }
        }

        private static ServerState StartAndWait()
        {
            string node = AppEnv.NodeExe;
            if (node == null || !File.Exists(AppEnv.ServerEntry))
            {
                Log.Write("cannot start the server: node.exe or server\\index.ts is missing in " + AppEnv.AppDir);
                return ServerState.Down;
            }
            Process proc = null;
            try
            {
                Directory.CreateDirectory(AppEnv.LogDir);
                Directory.CreateDirectory(AppEnv.RuntimeDir);
                string outLog = Path.Combine(AppEnv.LogDir, "server.log");
                string errLog = Path.Combine(AppEnv.LogDir, "server.err.log");
                RotateIfLarge(outLog);
                RotateIfLarge(errLog);

                // Same shape as the PowerShell launcher: a hidden cmd.exe does the log redirection, so the
                // server shares no handles with this program and keeps running if this program is closed.
                // The full path to server\index.ts lets the scripts recognise this server later.
                string line = "\"\"" + node + "\" --disable-warning=ExperimentalWarning \"" + AppEnv.ServerEntry + "\" 1>>\"" + outLog + "\" 2>>\"" + errLog + "\"\"";
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = Environment.GetEnvironmentVariable("ComSpec") ?? Path.Combine(Environment.SystemDirectory, "cmd.exe");
                psi.Arguments = "/d /c " + line;
                psi.WorkingDirectory = AppEnv.AppDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                StripServerEnvironment(psi);
                Log.Write("starting the server (port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + ")");
                proc = Process.Start(psi);

                DateTime deadline = DateTime.UtcNow.AddSeconds(25);
                while (DateTime.UtcNow < deadline)
                {
                    ServerState s = Probe();
                    if (s == ServerState.Ours) return s;
                    if (proc != null && proc.HasExited) break;
                    Thread.Sleep(300);
                }
                ServerState last = Probe();
                if (last != ServerState.Ours) Log.Write("the server did not become ready (state: " + last + "); see server.err.log");
                return last;
            }
            catch (Exception ex)
            {
                Log.Write("could not start the server: " + ex.Message);
                return ServerState.Down;
            }
            finally
            {
                if (proc != null) proc.Dispose();
            }
        }

        /// <summary>
        /// Stops the server that was started from this program folder: the shutdown endpoint (for a server that
        /// proves it is this account's), then, if it is still there, the app's own stop script (which only ever
        /// ends a process it can verify is this app's server). A server that answers on the port but runs from
        /// somewhere else (a source checkout, another copy) is left alone: the stop script would also tidy that
        /// server's runtime files away, which is not this copy's to do. <paramref name="requestedBy"/> tells the
        /// server's log what asked: "tray" (the Exit menu item) or "exit-command" (--exit).
        /// </summary>
        public static void StopAll(string requestedBy)
        {
            lock (StartGate)
            {
                bool somethingThere;
                // With other settings, this program folder's normal server may be running too: only this copy's
                // own port and data folder count.
                bool wholeFolder = AppEnv.UsesBundledNode && AppEnv.IsDefaultConfig;
                if (wholeFolder)
                {
                    // This folder's own server is a node.exe run from this folder's node\node.exe.
                    somethingThere = CountOwnNode(Path.GetFullPath(AppEnv.BundledNode)) > 0;
                    if (!somethingThere)
                    {
                        if (Probe() != ServerState.Down)
                            Log.Write("a server answers on this port but was not started from this program folder; leaving it running");
                        return;
                    }
                }
                else
                {
                    somethingThere = Probe() != ServerState.Down || File.Exists(AppEnv.PidFile);
                    // An installed copy with other settings deals only with the server its data folder recorded
                    // for its port, and only when that is this folder's node.exe: a source checkout's server run
                    // with the same settings is left alone too.
                    if (somethingThere && AppEnv.UsesBundledNode && !RecordedServerIsOwnNode(Path.GetFullPath(AppEnv.BundledNode)))
                    {
                        if (Probe() != ServerState.Down)
                            Log.Write("this data folder records no server of this program folder on port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + "; leaving the port alone");
                        return;
                    }
                }
                if (!somethingThere) return;

                // 1. The shutdown endpoint, for a server that has just proved it is this account's. This is
                //    quick and lets the server close its database cleanly.
                bool proved = Probe() == ServerState.Ours;
                if (proved)
                {
                    string token = ReadToken();
                    if (token.Length > 0)
                    {
                        Http.Request("POST", "/api/internal/shutdown", token, "{\"by\":\"" + requestedBy + "\"}", 5000);
                        for (int i = 0; i < 40 && Probe() != ServerState.Down; i++) Thread.Sleep(200);
                    }
                }

                // 2. Still there: the app's own stop script, which ends only a process it can verify is this
                //    app's server. (The process of a server that has just answered its last request may take
                //    a moment to leave, so it is given a couple of seconds first.)
                string bundled = wholeFolder ? Path.GetFullPath(AppEnv.BundledNode) : null;
                for (int i = 0; i < 10 && bundled != null && CountOwnNode(bundled) > 0; i++) Thread.Sleep(200);
                bool stillThere = Probe() != ServerState.Down || (bundled != null && CountOwnNode(bundled) > 0);
                if (stillThere && !AppEnv.IsDefaultConfig && (!proved || RecordedPort() != AppEnv.Port))
                {
                    // The stop script takes its port and process from the runtime files, and failing those (stale
                    // ones too) whatever of this app answers on the port. Unless the server on this port proved it
                    // holds this data folder's token and the files name this port, it could end another server: one
                    // on another port that shares this data folder, or one with another data folder on this port.
                    // A leftover of this copy's own is still ended afterwards, by its recorded process number
                    // (EndOwnNodeProcesses).
                    Log.Write("no server on port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + " proved it uses this data folder; not running the stop script");
                    stillThere = false;
                }
                if (stillThere && File.Exists(AppEnv.StopScript))
                {
                    try
                    {
                        using (Process p = Launcher.StartPowerShell(AppEnv.StopScript, "-NoPause", false))
                        {
                            if (p != null && !p.WaitForExit(30000)) Log.Write("the stop script took too long");
                        }
                    }
                    catch (Exception ex)
                    {
                        Log.Write("could not run the stop script: " + ex.Message);
                    }
                }
            }
        }

        /// <summary>
        /// Ends any node.exe that is this program folder's own bundled runtime (never any other node
        /// process), or, unless wholeFolder, only the server this copy's data folder recorded for its port.
        /// Returns how many are still running afterwards.
        /// </summary>
        public static int EndOwnNodeProcesses(bool wholeFolder)
        {
            if (!File.Exists(AppEnv.BundledNode)) return 0;
            string mine = Path.GetFullPath(AppEnv.BundledNode);
            if (!wholeFolder) return EndRecordedServer(mine);
            // A server that was just told to stop gets a few seconds to finish on its own.
            for (int i = 0; i < 25 && CountOwnNode(mine) > 0; i++) Thread.Sleep(200);
            foreach (Process p in Process.GetProcessesByName("node"))
            {
                try
                {
                    string file = p.MainModule.FileName;
                    if (!string.Equals(Path.GetFullPath(file), mine, StringComparison.OrdinalIgnoreCase)) continue;
                    Log.Write("ending a leftover server process (" + p.Id.ToString(CultureInfo.InvariantCulture) + ")");
                    p.Kill();
                    p.WaitForExit(5000);
                }
                catch (Exception)
                {
                    // Not ours, exited meanwhile, or not accessible: leave it.
                }
                finally
                {
                    p.Dispose();
                }
            }
            return CountOwnNode(mine);
        }

        /// <summary>
        /// The server in this copy's runtime\server.pid, if that process is this folder's node.exe and was
        /// already running when the file was written (a process that got the same number later is not it).
        /// </summary>
        private static int EndRecordedServer(string bundledNodeFullPath)
        {
            // Servers that share a data folder (a copy that changed only the port shares the default one) share
            // server.pid: one recorded for another port is not this copy's to end. This copy's own server, if
            // it still answers, can't be told apart then: it is left running, and counted as not stopped.
            if (RuntimeFilesOfAnotherPort())
            {
                if (Probe() != ServerState.Unproven || CountOwnNode(bundledNodeFullPath) == 0) return 0;
                Log.Write("a server still answers on port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + ", but the runtime files belong to the server on port "
                    + RecordedPort().ToString(CultureInfo.InvariantCulture) + "; left running");
                return 1;
            }
            int pid;
            DateTime writtenUtc;
            try
            {
                writtenUtc = File.GetLastWriteTimeUtc(AppEnv.PidFile);
                if (!int.TryParse(File.ReadAllText(AppEnv.PidFile).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out pid)) return 0;
            }
            catch (Exception)
            {
                return 0; // a server that stopped cleanly removed the file
            }
            for (int i = 0; i < 25 && IsOwnNode(pid, bundledNodeFullPath, writtenUtc); i++) Thread.Sleep(200);
            if (!IsOwnNode(pid, bundledNodeFullPath, writtenUtc)) return 0;
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    Log.Write("ending a leftover server process (" + pid.ToString(CultureInfo.InvariantCulture) + ")");
                    p.Kill();
                    p.WaitForExit(5000);
                }
            }
            catch (Exception) { }
            return IsOwnNode(pid, bundledNodeFullPath, writtenUtc) ? 1 : 0;
        }

        /// <summary>The port in runtime\server.url, which a server writes next to server.pid as it starts; 0 when none.</summary>
        private static int RecordedPort()
        {
            try
            {
                Uri url;
                return Uri.TryCreate(File.ReadAllText(Path.Combine(AppEnv.RuntimeDir, "server.url")).Trim(), UriKind.Absolute, out url) ? url.Port : 0;
            }
            catch (Exception)
            {
                return 0;
            }
        }

        /// <summary>
        /// True when this data folder's runtime files record a server on this copy's port that is this folder's
        /// node.exe and was already running when server.pid was written.
        /// </summary>
        private static bool RecordedServerIsOwnNode(string bundledNodeFullPath)
        {
            if (RecordedPort() != AppEnv.Port) return false;
            try
            {
                DateTime writtenUtc = File.GetLastWriteTimeUtc(AppEnv.PidFile);
                int pid;
                return int.TryParse(File.ReadAllText(AppEnv.PidFile).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out pid)
                    && IsOwnNode(pid, bundledNodeFullPath, writtenUtc);
            }
            catch (Exception)
            {
                return false;
            }
        }

        /// <summary>True when a server on another port than this copy's wrote the runtime files last.</summary>
        private static bool RuntimeFilesOfAnotherPort()
        {
            int recorded = RecordedPort();
            return recorded != 0 && recorded != AppEnv.Port;
        }

        private static bool IsOwnNode(int pid, string bundledNodeFullPath, DateTime pidFileWrittenUtc)
        {
            try
            {
                using (Process p = Process.GetProcessById(pid))
                    return !p.HasExited
                        && string.Equals(Path.GetFullPath(p.MainModule.FileName), bundledNodeFullPath, StringComparison.OrdinalIgnoreCase)
                        // Same rule as scripts\ServerProcess.ps1: started no later than the file was written.
                        && p.StartTime.ToUniversalTime() <= pidFileWrittenUtc.AddSeconds(5);
            }
            catch (Exception)
            {
                return false;
            }
        }

        private static int CountOwnNode(string bundledNodeFullPath)
        {
            int count = 0;
            foreach (Process p in Process.GetProcessesByName("node"))
            {
                try
                {
                    if (string.Equals(Path.GetFullPath(p.MainModule.FileName), bundledNodeFullPath, StringComparison.OrdinalIgnoreCase) && !p.HasExited)
                        count++;
                }
                catch (Exception) { }
                finally { p.Dispose(); }
            }
            return count;
        }

        private static void RotateIfLarge(string file)
        {
            try
            {
                FileInfo info = new FileInfo(file);
                if (info.Exists && info.Length > 5 * 1024 * 1024)
                {
                    string old = file + ".old";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(file, old);
                }
            }
            catch (Exception) { }
        }

        /// <summary>
        /// What the server must not inherit: settings that change what it accepts, and a Claude desktop
        /// session's own variables (with them, the Claude Code CLI would report that session's sign-in).
        /// </summary>
        private static void StripServerEnvironment(ProcessStartInfo psi)
        {
            List<string> names = new List<string>();
            foreach (DictionaryEntry e in psi.EnvironmentVariables) names.Add((string)e.Key);
            foreach (string n in names)
            {
                bool drop = n.Equals("ABM_FIXTURES", StringComparison.OrdinalIgnoreCase)
                    || n.Equals("ABM_HOST", StringComparison.OrdinalIgnoreCase)
                    || n.Equals("ABM_EXTRA_HOSTS", StringComparison.OrdinalIgnoreCase)
                    || ((n.StartsWith("CLAUDE", StringComparison.OrdinalIgnoreCase) || n.StartsWith("ANTHROPIC", StringComparison.OrdinalIgnoreCase))
                        && !n.Equals("CLAUDE_CONFIG_DIR", StringComparison.OrdinalIgnoreCase));
                if (drop) psi.EnvironmentVariables.Remove(n);
            }
            psi.EnvironmentVariables["ABM_PORT"] = AppEnv.Port.ToString(CultureInfo.InvariantCulture);
        }

        // ----- small helpers -----

        private static string RandomHex(int bytes)
        {
            byte[] b = new byte[bytes];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider()) rng.GetBytes(b);
            return Hex(b);
        }

        private static string HmacHex(string key, string data)
        {
            using (HMACSHA256 h = new HMACSHA256(Encoding.UTF8.GetBytes(key)))
                return Hex(h.ComputeHash(Encoding.UTF8.GetBytes(data)));
        }

        private static string Hex(byte[] bytes)
        {
            StringBuilder sb = new StringBuilder(bytes.Length * 2);
            foreach (byte x in bytes) sb.Append(x.ToString("x2", CultureInfo.InvariantCulture));
            return sb.ToString();
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }

        private static Dictionary<string, object> ParseObject(string json)
        {
            if (string.IsNullOrEmpty(json)) return null;
            try
            {
                JavaScriptSerializer ser = new JavaScriptSerializer();
                ser.MaxJsonLength = 16 * 1024 * 1024;
                return ser.DeserializeObject(json) as Dictionary<string, object>;
            }
            catch (Exception)
            {
                return null;
            }
        }

        private static object Get(Dictionary<string, object> d, string key)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v)) return v;
            return null;
        }
    }

    // ------------------------------------------------------------------------------------------
    // PowerShell scripts of the app, run hidden (or in a console for the password reset).
    // ------------------------------------------------------------------------------------------
    internal static class Launcher
    {
        /// <summary>Longest a launcher run may take. The launcher ends itself earlier (see its watchdog).</summary>
        private const int LauncherLimitMs = 180000;

        private static readonly object CurrentGate = new object();
        private static Process current;
        private static bool stopping;

        /// <summary>
        /// Starts one of the app's scripts with Windows PowerShell, from the home folder: a working folder in
        /// the program folder would keep that folder in use, and the uninstaller could not remove it. An
        /// installed copy has no Node.js on the PATH, so the folder of the bundled node.exe is put first for
        /// this process only: the scripts find "node" there.
        /// </summary>
        public static Process StartPowerShell(string script, string scriptArgs, bool visibleConsole)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = Path.Combine(Environment.SystemDirectory, Path.Combine("WindowsPowerShell", Path.Combine("v1.0", "powershell.exe")));
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass" + (visibleConsole ? string.Empty : " -WindowStyle Hidden")
                + " -File \"" + script + "\"" + (string.IsNullOrEmpty(scriptArgs) ? string.Empty : " " + scriptArgs);
            psi.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = !visibleConsole;
            if (AppEnv.UsesBundledNode)
            {
                string nodeDir = Path.GetDirectoryName(AppEnv.BundledNode);
                string current = psi.EnvironmentVariables["PATH"];
                psi.EnvironmentVariables["PATH"] = nodeDir + (string.IsNullOrEmpty(current) ? string.Empty : ";" + current);
            }
            return Process.Start(psi);
        }

        /// <summary>
        /// The app's own launcher: it opens the first-time setup code or a single-use sign-in link and then
        /// the browser, and starts the server if it is not running. Blocks until it finishes.
        /// </summary>
        public static int RunDashboardLauncher(bool noBrowser)
        {
            if (!File.Exists(AppEnv.StartScript))
            {
                Log.Write("launcher script is missing: " + AppEnv.StartScript);
                return -1;
            }
            string args = "-Port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + " -Quiet -NoPause -StopEvent " + SingleInstance.LauncherStopEvent;
            if (noBrowser || AppEnv.NoBrowserRequested()) args += " -NoBrowser";
            try
            {
                Process started;
                lock (CurrentGate)
                {
                    if (stopping) return -1;
                    started = StartPowerShell(AppEnv.StartScript, args, false);
                    current = started;
                }
                using (Process p = started)
                {
                    if (p == null) return -1;
                    try
                    {
                        if (!p.WaitForExit(LauncherLimitMs))
                        {
                            Log.Write("the launcher did not finish in 3 minutes; ending it");
                            End(p);
                            return -2;
                        }
                        Log.Write("launcher finished with exit code " + p.ExitCode.ToString(CultureInfo.InvariantCulture));
                        return p.ExitCode;
                    }
                    finally
                    {
                        lock (CurrentGate)
                        {
                            if (current == p) current = null; // a newer launcher may hold the slot by now
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log.Write("could not run the launcher: " + ex.Message);
                return -1;
            }
        }

        /// <summary>
        /// Ends every launcher of this program folder, the one this copy waits on and any left by a copy that
        /// is gone: each watches this event. Used on Exit and by --exit, so none outlives the app, and this
        /// copy starts no more of them: a click on Open Dashboard may still be waiting for the server.
        /// </summary>
        public static void StopRunning()
        {
            try
            {
                EventWaitHandle stop;
                if (EventWaitHandle.TryOpenExisting(SingleInstance.LauncherStopEvent, out stop))
                {
                    using (stop) stop.Set();
                }
            }
            catch (Exception ex)
            {
                Log.Write("could not signal the launcher: " + ex.Message);
            }
            lock (CurrentGate)
            {
                stopping = true;
                if (current != null) End(current);
            }
        }

        private static void End(Process p)
        {
            try
            {
                if (!p.HasExited) p.Kill();
            }
            catch (Exception) { /* it has just exited */ }
        }
    }

    // ------------------------------------------------------------------------------------------
    // Inside a packaged app? Windows gives an MSIX package (the Claude desktop app, for one) and every
    // program it starts a private copy of %LOCALAPPDATA%. Such programs report no package identity, so
    // the probe looks at the redirect itself: a new, uniquely named folder in %LOCALAPPDATA%, and where
    // Windows really put it (GetFinalPathNameByHandle). Same check as server\lib\packageContainer.ts.
    // ------------------------------------------------------------------------------------------
    internal static class PackageContainer
    {
        private const uint FileReadAttributes = 0x80;
        private const uint FileShareAll = 0x7; // read, write, delete
        private const uint OpenExisting = 3;
        private const uint FileFlagBackupSemantics = 0x02000000; // needed to open a folder

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFileW(string fileName, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint size, uint flags);

        /// <summary>Where a file or folder really is, following any redirection. Null when it can't be told.</summary>
        public static string FinalPath(string path)
        {
            using (SafeFileHandle h = CreateFileW(path, FileReadAttributes, FileShareAll, IntPtr.Zero, OpenExisting, FileFlagBackupSemantics, IntPtr.Zero))
            {
                if (h.IsInvalid) return null;
                StringBuilder sb = new StringBuilder(1024);
                uint n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, 0);
                if (n >= sb.Capacity)
                {
                    sb = new StringBuilder((int)n + 1);
                    n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, 0);
                }
                if (n == 0 || n >= sb.Capacity) return null;
                string s = sb.ToString();
                if (s.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + s.Substring(8);
                if (s.StartsWith(@"\\?\", StringComparison.Ordinal)) return s.Substring(4);
                return s;
            }
        }

        /// <summary>
        /// Where a folder this process makes in %LOCALAPPDATA% really goes when it is redirected (and the
        /// package that receives it, when that is where it went); null when it is not redirected or this
        /// can't be told. Writes nothing else: from inside a package, even a log line in the data folder
        /// could start a private copy of it.
        /// </summary>
        public static string RedirectTarget(out string family)
        {
            family = null;
            try
            {
                string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
                if (string.IsNullOrEmpty(local)) return null;
                string parent = FinalPath(local);
                if (parent == null) return null;
                byte[] b = new byte[8];
                using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider()) rng.GetBytes(b);
                string name = ".abm-probe-" + BitConverter.ToString(b).Replace("-", string.Empty).ToLowerInvariant();
                string probe = Path.Combine(local, name);
                Directory.CreateDirectory(probe);
                string target;
                try { target = FinalPath(probe); }
                finally
                {
                    try { Directory.Delete(probe); }
                    catch (Exception) { /* an empty .abm-probe- folder is all that can be left */ }
                }
                RemoveStaleProbes(local);
                if (target == null) return null;
                bool? same = SamePath(target, Path.Combine(parent, name));
                if (same != false) return null; // the same place, or it can't be told: start as before
                Match m = Regex.Match(target, @"\\Packages\\([^\\]+)\\(?:LocalCache|AC|SystemAppData)\\", RegexOptions.IgnoreCase);
                if (m.Success) family = m.Groups[1].Value;
                return target;
            }
            catch (Exception)
            {
                return null; // a safeguard: when it can't run, start as before
            }
        }

        /// <summary>Null when the two can't be compared (a path too long for .NET Framework, say).</summary>
        private static bool? SamePath(string a, string b)
        {
            try
            {
                return string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>Empty probe folders left by a copy that was ended halfway (older than ten minutes).</summary>
        private static void RemoveStaleProbes(string local)
        {
            try
            {
                foreach (string dir in Directory.GetDirectories(local, ".abm-probe-*"))
                {
                    if (!Regex.IsMatch(Path.GetFileName(dir), "^\\.abm-probe-[0-9a-f]{16}$")) continue;
                    if ((File.GetAttributes(dir) & FileAttributes.ReparsePoint) != 0) continue; // never a link someone put there
                    if (DateTime.UtcNow - Directory.GetCreationTimeUtc(dir) < TimeSpan.FromMinutes(10)) continue;
                    try { Directory.Delete(dir); }
                    catch (Exception) { /* not empty, or in use: leave it */ }
                }
            }
            catch (Exception) { }
        }

        // Settings a copy started through the desktop gets anyway: on its command line (port, data folder, no
        // browser), or not needed (log output, the ones the tray and the launcher never pass to the server, and
        // the build scripts' own settings, which the app never reads).
        private static readonly string[] Carried =
        {
            "ABM_PORT", "ABM_DATA_DIR", "ABM_NO_BROWSER", "ABM_QUIET", "ABM_FIXTURES", "ABM_HOST", "ABM_EXTRA_HOSTS",
            "ABM_RELEASE_DIR", "ABM_ISCC", "ABM_SIGN_PFX", "ABM_SIGN_PFX_PASSWORD", "ABM_SIGN_THUMBPRINT", "ABM_SIGN_TIMESTAMP_URL",
            "ABM_NODE_LICENSE", "ABM_STRICT_NODE_LICENSE",
        };

        /// <summary>
        /// ABM_ settings of this process that a program started by the desktop would not get: Explorer passes on
        /// only what is stored for the account or the PC, not what was set in a terminal.
        /// </summary>
        public static List<string> SettingsLostByHandOver()
        {
            List<string> lost = new List<string>();
            foreach (DictionaryEntry e in Environment.GetEnvironmentVariables())
            {
                string name = (string)e.Key;
                if (!name.StartsWith("ABM_", StringComparison.OrdinalIgnoreCase)) continue;
                bool carried = false;
                foreach (string c in Carried) if (string.Equals(c, name, StringComparison.OrdinalIgnoreCase)) carried = true;
                if (carried) continue;
                string value = e.Value as string;
                string stored = Environment.GetEnvironmentVariable(name, EnvironmentVariableTarget.User) ?? Environment.GetEnvironmentVariable(name, EnvironmentVariableTarget.Machine);
                if (stored != null && string.Equals(stored, value, StringComparison.Ordinal)) continue;
                lost.Add(name.ToUpperInvariant());
            }
            lost.Sort(StringComparer.Ordinal);
            return lost;
        }

        /// <summary>"the Claude app" for Claude_pzs8sxrjxfjjc; otherwise the package's own name.</summary>
        public static string Label(string family)
        {
            if (string.IsNullOrEmpty(family)) return "a packaged app";
            string name = Regex.Replace(family, "_[a-z0-9]{13}$", string.Empty, RegexOptions.IgnoreCase);
            return string.Equals(name, "Claude", StringComparison.OrdinalIgnoreCase) ? "the Claude app" : "the " + name + " app";
        }

        /// <summary>One argument quoted the way .NET and PowerShell read it back (CommandLineToArgvW rules).</summary>
        public static string QuoteArg(string arg)
        {
            if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
            StringBuilder sb = new StringBuilder("\"");
            int slashes = 0;
            foreach (char ch in arg)
            {
                if (ch == '\\') { slashes++; continue; }
                if (ch == '"') sb.Append('\\', slashes * 2 + 1).Append('"');
                else sb.Append('\\', slashes).Append(ch);
                slashes = 0;
            }
            return sb.Append('\\', slashes * 2).Append('"').ToString();
        }

        /// <summary>
        /// Asks the running desktop (explorer.exe) to start a program, as Raymond Chen describes for starting
        /// a program unelevated: the desktop window → its Shell.Application → ShellExecute. The program then
        /// runs outside any package, with Explorer as its parent and Explorer's environment. Null when Explorer
        /// accepted it, otherwise why not.
        /// </summary>
        public static string StartViaDesktop(string file, string arguments, string directory, int show)
        {
            // A few tries, in case Explorer is restarting.
            string problem = null;
            for (int attempt = 0; attempt < 3; attempt++)
            {
                if (attempt > 0) Thread.Sleep(attempt * 1000);
                bool noDesktop;
                problem = TryStartViaDesktop(file, arguments, directory, show, out noDesktop);
                if (problem == null || !noDesktop) break;
            }
            return problem;
        }

        private static string TryStartViaDesktop(string file, string arguments, string directory, int show, out bool noDesktop)
        {
            noDesktop = false;
            List<object> com = new List<object>();
            try
            {
                Type shellType = Type.GetTypeFromProgID("Shell.Application");
                if (shellType == null) return "the Windows shell is not available";
                object shell = Activator.CreateInstance(shellType);
                com.Add(shell);
                object windows = Call(shell, "Windows", BindingFlags.InvokeMethod, null);
                com.Add(windows);
                // FindWindowSW(CSIDL_DESKTOP, empty, SWC_DESKTOP = 8, out hwnd, SWFO_NEEDDISPATCH = 1)
                object[] findArgs = new object[] { 0, null, 8, 0, 1 };
                ParameterModifier byRefHwnd = new ParameterModifier(5);
                byRefHwnd[3] = true;
                object desktop = windows.GetType().InvokeMember("FindWindowSW", BindingFlags.InvokeMethod, null, windows, findArgs, new ParameterModifier[] { byRefHwnd }, null, null);
                if (desktop == null)
                {
                    noDesktop = true;
                    return "the Windows desktop (Explorer) is not running";
                }
                com.Add(desktop);
                object document = Call(desktop, "Document", BindingFlags.GetProperty, null);
                com.Add(document);
                object app = Call(document, "Application", BindingFlags.GetProperty, null);
                com.Add(app);
                Call(app, "ShellExecute", BindingFlags.InvokeMethod, new object[] { file, arguments, directory, "open", show });
                return null;
            }
            catch (TargetInvocationException ex)
            {
                return (ex.InnerException ?? ex).Message;
            }
            catch (Exception ex)
            {
                return ex.Message;
            }
            finally
            {
                com.Reverse();
                foreach (object o in com)
                {
                    try { if (o != null && Marshal.IsComObject(o)) Marshal.FinalReleaseComObject(o); }
                    catch (Exception) { }
                }
            }
        }

        private static object Call(object target, string member, BindingFlags kind, object[] args)
        {
            if (target == null) throw new InvalidOperationException("The Windows shell did not answer (" + member + ").");
            return target.GetType().InvokeMember(member, kind, null, target, args);
        }
    }

    // ------------------------------------------------------------------------------------------
    // One running copy per program file, found by a named mutex; the second copy talks to the first
    // through named events. The running copy also holds a marker named after its port and data folder,
    // so a second copy can tell whether it was started with the same ones.
    // ------------------------------------------------------------------------------------------
    internal sealed class SingleInstance : IDisposable
    {
        private readonly Mutex mutex;
        private readonly EventWaitHandle openEvent;
        private readonly EventWaitHandle exitEvent;
        private readonly EventWaitHandle ensureEvent;
        private readonly Mutex settingsMarker;
        private readonly bool owner;
        private readonly bool sameSettings;
        private bool released;

        /// <summary>The event that ends this program folder's launchers (see scripts\Start-AIBucketMonitor.ps1).</summary>
        public static string LauncherStopEvent
        {
            get { return "Local\\AIBucketMonitor." + ShortHash(AppEnv.ExePath.ToLowerInvariant()) + ".launcher"; }
        }

        public SingleInstance()
        {
            // The program file alone names the copy, so --exit (the installer's, the uninstaller's, the Start
            // menu's) always reaches the one that runs, whatever port or data folder it was started with.
            string key = ShortHash(AppEnv.ExePath.ToLowerInvariant());
            string settings = ShortHash(AppEnv.Port.ToString(CultureInfo.InvariantCulture) + "|" + Path.GetFullPath(AppEnv.DataDir).TrimEnd('\\').ToLowerInvariant());
            string name = "Local\\AIBucketMonitor." + key;
            // Events first: a second copy that starts right after the mutex exists must find them.
            openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".open");
            exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".exit");
            ensureEvent = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".ensure");
            bool created;
            mutex = new Mutex(true, name + ".mutex", out created);
            owner = created;
            if (owner)
            {
                settingsMarker = new Mutex(false, name + ".settings." + settings);
                sameSettings = true;
            }
            else
            {
                sameSettings = MarkerExists(name + ".settings." + settings);
                // The running copy creates its marker just after the mutex: a copy started in between looks again.
                if (!sameSettings)
                {
                    Thread.Sleep(300);
                    sameSettings = MarkerExists(name + ".settings." + settings);
                }
            }
        }

        private static bool MarkerExists(string markerName)
        {
            // Only looks: a marker made here, even for a moment, could make another copy that looks at the same
            // time think the running copy has these settings.
            try
            {
                Mutex existing;
                if (!Mutex.TryOpenExisting(markerName, out existing)) return false;
                existing.Close();
                return true;
            }
            catch (UnauthorizedAccessException)
            {
                return true; // it exists, though this process may not open it
            }
        }

        private static string ShortHash(string text)
        {
            using (SHA256 sha = SHA256.Create())
            {
                byte[] h = sha.ComputeHash(Encoding.UTF8.GetBytes(text));
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 8; i++) sb.Append(h[i].ToString("x2", CultureInfo.InvariantCulture));
                return sb.ToString();
            }
        }

        /// <summary>For a second copy: whether the running one has the same port and data folder.</summary>
        public bool SameSettingsAsRunning { get { return sameSettings; } }

        /// <summary>True when this process is the running copy.</summary>
        public bool IsFirst { get { return owner; } }

        public void SignalOpen() { openEvent.Set(); }
        public void SignalExit() { exitEvent.Set(); }
        /// <summary>Asks the running copy to make sure the server runs, without opening anything.</summary>
        public void SignalEnsure() { ensureEvent.Set(); }

        public void Listen(Action onOpen, Action onExit, Action onEnsure)
        {
            ThreadPool.RegisterWaitForSingleObject(openEvent, delegate(object state, bool timedOut) { if (!timedOut) onOpen(); }, null, Timeout.Infinite, false);
            ThreadPool.RegisterWaitForSingleObject(exitEvent, delegate(object state, bool timedOut) { if (!timedOut) onExit(); }, null, Timeout.Infinite, false);
            ThreadPool.RegisterWaitForSingleObject(ensureEvent, delegate(object state, bool timedOut) { if (!timedOut) onEnsure(); }, null, Timeout.Infinite, false);
        }

        /// <summary>Waits until the running copy has gone (it releases or abandons the mutex).</summary>
        public bool WaitForFirstToEnd(int timeoutMs)
        {
            try
            {
                if (mutex.WaitOne(timeoutMs))
                {
                    mutex.ReleaseMutex();
                    return true;
                }
                return false;
            }
            catch (AbandonedMutexException)
            {
                return true;
            }
        }

        public void Release()
        {
            if (owner && !released)
            {
                released = true;
                try { mutex.ReleaseMutex(); }
                catch (Exception) { }
            }
        }

        public void Dispose()
        {
            Release();
            mutex.Close();
            if (settingsMarker != null) settingsMarker.Close();
            openEvent.Close();
            exitEvent.Close();
            ensureEvent.Close();
        }
    }

    // ------------------------------------------------------------------------------------------
    // The notification-area icon
    // ------------------------------------------------------------------------------------------
    internal sealed class TrayStatus
    {
        public ServerState State = ServerState.Down;
        public bool Starting = true;
        public int Live;
        public int Total;
        public bool HaveSummary;
        public bool Paused;
    }

    internal sealed class TrayContext : ApplicationContext
    {
        private readonly NotifyIcon tray;
        private readonly ContextMenuStrip menu;
        private readonly ToolStripMenuItem openItem;
        private readonly ToolStripMenuItem pauseItem;
        private readonly ToolStripMenuItem startupItem;
        private readonly System.Windows.Forms.Timer pollTimer;
        private readonly System.Windows.Forms.Timer noticeTimer;
        private readonly System.Threading.Timer resumeTimer;
        private readonly SynchronizationContext ui;
        private readonly bool openOnStart;
        private readonly object pollGate = new object();
        private readonly Queue<DateTime> restarts = new Queue<DateTime>();
        private volatile TrayStatus status = new TrayStatus();
        private volatile bool exiting;
        private int launcherBusy;
        private int noticeBusy;
        private int downStrikes;
        private string lastLoggedStatus = string.Empty;

        public TrayContext(bool openOnStart)
        {
            this.openOnStart = openOnStart;
            ui = SynchronizationContext.Current;

            menu = new ContextMenuStrip();
            openItem = new ToolStripMenuItem("Open dashboard");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += delegate { OpenDashboard(); };
            pauseItem = new ToolStripMenuItem("Pause monitoring");
            pauseItem.Click += delegate { TogglePause(); };
            startupItem = new ToolStripMenuItem("Start with Windows");
            startupItem.Click += delegate { ToggleStartWithWindows(); };
            ToolStripMenuItem dataItem = new ToolStripMenuItem("Open data folder");
            dataItem.Click += delegate { OpenDataFolder(); };
            ToolStripMenuItem aboutItem = new ToolStripMenuItem("About AI Bucket Monitor");
            aboutItem.Click += delegate { ShowAbout(); };
            ToolStripMenuItem exitItem = new ToolStripMenuItem("Exit");
            exitItem.Click += delegate { ExitApplication("tray"); };
            menu.Items.Add(openItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(pauseItem);
            menu.Items.Add(startupItem);
            menu.Items.Add(dataItem);
            menu.Items.Add(aboutItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);
            menu.Opening += delegate { RefreshMenu(); };

            tray = new NotifyIcon();
            tray.Icon = LoadIcon();
            // Windows keeps the first tooltip it sees for a program as that icon's name, for good, and puts it
            // in front of the current one. So the first is the plain name, and later ones are only the state.
            tray.Text = Clip(TrayLabel());
            tray.ContextMenuStrip = menu;
            tray.MouseDoubleClick += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenDashboard(); };
            tray.Visible = true;

            pollTimer = new System.Windows.Forms.Timer();
            pollTimer.Interval = 60 * 1000;
            pollTimer.Tick += delegate { QueueWork(delegate { PollOnce(); }); };
            pollTimer.Start();

            // Usage alerts the server wants shown on the desktop: collected every few seconds so the
            // server never has to fall back to showing them itself.
            noticeTimer = new System.Windows.Forms.Timer();
            noticeTimer.Interval = 10 * 1000;
            noticeTimer.Tick += delegate
            {
                if (status.State != ServerState.Ours) return;
                if (Interlocked.CompareExchange(ref noticeBusy, 1, 0) != 0) return;
                QueueWork(delegate
                {
                    try { ShowPendingNotices(); }
                    finally { Interlocked.Exchange(ref noticeBusy, 0); }
                });
            };
            noticeTimer.Start();

            resumeTimer = new System.Threading.Timer(delegate { QueueWork(delegate { AfterResume(); }); }, null, Timeout.Infinite, Timeout.Infinite);

            Microsoft.Win32.SystemEvents.PowerModeChanged += OnPowerModeChanged;
            Microsoft.Win32.SystemEvents.SessionEnding += OnSessionEnding;

            QueueWork(delegate { StartupWork(); });
        }

        // ----- events from the second copy (installer, shortcut) -----

        public void RequestOpen()
        {
            try { ui.Post(delegate { if (!exiting) OpenDashboard(); }, null); }
            catch (Exception) { /* the message loop is already gone: this copy is exiting */ }
        }

        public void RequestExit()
        {
            try { ui.Post(delegate { ExitApplication("exit-command"); }, null); }
            catch (Exception) { /* the message loop is already gone: this copy is exiting */ }
        }

        /// <summary>
        /// A second copy started with --no-browser (Start with Windows, /aiusage start, a start handed over from
        /// inside a packaged app): make sure the server runs, for example after the stop script stopped it.
        /// </summary>
        public void RequestEnsureRunning()
        {
            if (exiting) return;
            QueueWork(delegate
            {
                if (exiting) return;
                if (Server.EnsureRunning(true) == ServerState.Down)
                    Balloon("AI Bucket Monitor could not start", "The local server did not start. See the logs folder in the data folder.", ToolTipIcon.Error);
                PollOnce();
            });
        }

        // ----- background work -----

        private void QueueWork(Action work)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                try { work(); }
                catch (Exception ex) { Log.Write("background task failed: " + ex.Message); }
            });
        }

        private void StartupWork()
        {
            ServerState s = Server.EnsureRunning(true);
            PollOnce();
            if (exiting) return;
            if (s == ServerState.Ours)
            {
                if (openOnStart) RunLauncher(false);
            }
            else if (s == ServerState.Foreign)
            {
                if (openOnStart) RunLauncher(false); // its message box explains what is on the port
                else Balloon("Port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + " is in use", "Another program is using the port AI Bucket Monitor needs. Close it, or restart the PC.", ToolTipIcon.Warning);
            }
            else if (s == ServerState.Unproven)
            {
                RunLauncher(!openOnStart); // it knows how to replace a half-started server of this app
                PollOnce();
            }
            else
            {
                Balloon("AI Bucket Monitor could not start", "The local server did not start. See the logs folder in the data folder.", ToolTipIcon.Error);
                if (openOnStart) RunLauncher(false);
                PollOnce();
            }
        }

        private void RunLauncher(bool noBrowser)
        {
            Launcher.RunDashboardLauncher(noBrowser);
        }

        private void PollOnce()
        {
            if (exiting) return;
            if (!Monitor.TryEnter(pollGate)) return;
            TrayStatus next = new TrayStatus();
            next.Starting = false;
            try
            {
                ServerState s = Server.Probe();
                next.State = s;
                if (s == ServerState.Ours)
                {
                    downStrikes = 0;
                    Summary sum = Server.FetchSummary();
                    if (sum != null)
                    {
                        next.HaveSummary = true;
                        next.Live = sum.Live;
                        next.Total = sum.Total;
                        next.Paused = sum.Paused;
                    }
                }
                else if (s == ServerState.Down)
                {
                    downStrikes++;
                    // A crashed server leaves its runtime files behind; a stopped one removes them. Only
                    // bring back one that looks like it died, and not in a loop.
                    bool looksCrashed = File.Exists(AppEnv.PidFile) || File.Exists(AppEnv.TokenFile);
                    if (looksCrashed && downStrikes >= 2 && AllowRestart())
                    {
                        Log.Write("the server stopped unexpectedly; restarting it");
                        next.State = Server.EnsureRunning(true);
                        if (next.State == ServerState.Ours)
                        {
                            Summary sum = Server.FetchSummary();
                            if (sum != null)
                            {
                                next.HaveSummary = true;
                                next.Live = sum.Live;
                                next.Total = sum.Total;
                                next.Paused = sum.Paused;
                            }
                        }
                    }
                }
            }
            finally
            {
                Monitor.Exit(pollGate);
            }
            status = next;
            if (!exiting) ui.Post(delegate { ApplyStatus(); }, null);
        }

        private void ShowPendingNotices()
        {
            if (exiting) return;
            // The token only goes to a server that has just proved it is this account's.
            if (Server.Probe() != ServerState.Ours) return;
            List<string[]> notices = Server.TakePendingNotices();
            if (notices.Count == 0) return;
            Log.Write("showing " + notices.Count.ToString(CultureInfo.InvariantCulture) + " desktop notification(s)");
            if (notices.Count > 2)
            {
                // A burst is one notification, so a refresh can never produce a flurry.
                StringBuilder titles = new StringBuilder();
                foreach (string[] n in notices)
                {
                    if (titles.Length > 0) titles.Append('\n');
                    titles.Append(n[0]);
                }
                Balloon(notices.Count.ToString(CultureInfo.InvariantCulture) + " usage alerts", titles.ToString(), ToolTipIcon.Info);
                return;
            }
            foreach (string[] n in notices) Balloon(n[0], n[1], ToolTipIcon.Info);
        }

        private bool AllowRestart()
        {
            DateTime now = DateTime.UtcNow;
            while (restarts.Count > 0 && now - restarts.Peek() > TimeSpan.FromMinutes(30)) restarts.Dequeue();
            if (restarts.Count >= 3) return false;
            restarts.Enqueue(now);
            return true;
        }

        private void AfterResume()
        {
            if (exiting) return;
            Log.Write("resumed from sleep: checking the server");
            downStrikes = 1; // the next check may restart a server that died while asleep
            PollOnce();
            PollOnce();
        }

        private void OnPowerModeChanged(object sender, PowerModeChangedEventArgs e)
        {
            if (e.Mode == PowerModes.Resume)
            {
                // Give the network and the disk a few seconds to come back first.
                resumeTimer.Change(8000, Timeout.Infinite);
            }
        }

        private void OnSessionEnding(object sender, SessionEndingEventArgs e)
        {
            // Windows is signing out or shutting down. The server is not stopped here: it ends with the session,
            // its database is crash-safe, and a normal sign-in starts everything again. Just remove the icon.
            try { tray.Visible = false; }
            catch (Exception) { }
        }

        // ----- menu actions (UI thread) -----

        private void ApplyStatus()
        {
            TrayStatus s = status;
            string text;
            if (s.Starting) text = "starting...";
            else if (s.State == ServerState.Ours && s.HaveSummary)
            {
                if (s.Paused) text = "paused";
                else if (s.Total == 0) text = "no providers on";
                else text = s.Live.ToString(CultureInfo.InvariantCulture) + " of " + s.Total.ToString(CultureInfo.InvariantCulture) + " providers live";
            }
            else if (s.State == ServerState.Ours) text = "running";
            else if (s.State == ServerState.Down) text = "server not running";
            else if (s.State == ServerState.Foreign) text = "port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + " is in use";
            else text = "checking the server";
            text = Clip(text);
            if (text != lastLoggedStatus)
            {
                lastLoggedStatus = text;
                Log.Write("status: " + text);
            }
            tray.Text = text;
        }

        /// <summary>The icon's name: the product, with the port when it is not the default one (a test copy, say).</summary>
        private static string TrayLabel()
        {
            return AppEnv.IsDefaultConfig ? AppEnv.Product : AppEnv.Product + " (port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + ")";
        }

        private void RefreshMenu()
        {
            TrayStatus s = status;
            startupItem.Checked = StartWithWindows.IsEnabled();
            pauseItem.Text = (s.State == ServerState.Ours && s.HaveSummary && s.Paused) ? "Resume monitoring" : "Pause monitoring";
            pauseItem.Enabled = s.State == ServerState.Ours && s.HaveSummary;
        }

        private void OpenDashboard()
        {
            if (exiting) return;
            if (Interlocked.CompareExchange(ref launcherBusy, 1, 0) != 0) return; // one at a time
            QueueWork(delegate
            {
                try
                {
                    ServerState s = Server.EnsureRunning(true);
                    if (s == ServerState.Down)
                        Balloon("AI Bucket Monitor could not start", "The local server did not start. See the logs folder in the data folder.", ToolTipIcon.Error);
                    RunLauncher(false);
                }
                finally
                {
                    Interlocked.Exchange(ref launcherBusy, 0);
                    PollOnce();
                }
            });
        }

        private void TogglePause()
        {
            TrayStatus s = status;
            bool enable = s.Paused; // paused now: resume; running now: pause
            QueueWork(delegate
            {
                string problem = Server.SetMonitoring(enable);
                if (problem != null) Balloon(enable ? "Could not resume monitoring" : "Could not pause monitoring", problem, ToolTipIcon.Warning);
                PollOnce();
            });
        }

        private void ToggleStartWithWindows()
        {
            try
            {
                StartWithWindows.Set(!StartWithWindows.IsEnabled());
            }
            catch (Exception ex)
            {
                Balloon("Could not change Start with Windows", ex.Message, ToolTipIcon.Warning);
            }
        }

        private void OpenDataFolder()
        {
            try
            {
                Directory.CreateDirectory(AppEnv.DataDir);
                Process.Start(new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"), "\"" + AppEnv.DataDir + "\"") { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                Balloon("Could not open the data folder", ex.Message, ToolTipIcon.Warning);
            }
        }

        private void ShowAbout()
        {
            string text = AppEnv.Product + " " + AppEnv.Version + "\r\n"
                + "Developed by AJACE Holdings LLC. MIT License.\r\n"
                + "Not affiliated with Anthropic, OpenAI, Google or xAI.\r\n\r\n"
                + "It runs only on this PC, reads each provider's own tools, and sends nothing to analytics services.\r\n"
                + "Closing the browser tab does not stop monitoring; use Exit in the tray menu for that.\r\n\r\n"
                + "Dashboard: http://127.0.0.1:" + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + "\r\n"
                + "Data folder: " + AppEnv.DataDir + "\r\n"
                + "Program folder: " + AppEnv.AppDir;
            MessageBox.Show(text, "About " + AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private void ExitApplication(string requestedBy)
        {
            if (exiting) return;
            exiting = true;
            tray.Text = "stopping...";
            pollTimer.Stop();
            noticeTimer.Stop();
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    Log.Write("exit requested: stopping the server");
                    Launcher.StopRunning();
                    Server.StopAll(requestedBy);
                    Server.EndOwnNodeProcesses(AppEnv.IsDefaultConfig);
                }
                catch (Exception ex)
                {
                    Log.Write("error while stopping: " + ex.Message);
                }
                ui.Post(delegate { Shutdown(); }, null);
            });
        }

        private void Shutdown()
        {
            try
            {
                Microsoft.Win32.SystemEvents.PowerModeChanged -= OnPowerModeChanged;
                Microsoft.Win32.SystemEvents.SessionEnding -= OnSessionEnding;
                resumeTimer.Dispose();
                tray.Visible = false;
                tray.Dispose();
                menu.Dispose();
            }
            catch (Exception) { }
            ExitThread();
        }

        private void Balloon(string title, string text, ToolTipIcon icon)
        {
            // Windows limits a balloon's title to 63 characters and its text to 255.
            string t = string.IsNullOrEmpty(title) ? AppEnv.Product : (title.Length > 63 ? title.Substring(0, 60) + "..." : title);
            string b = string.IsNullOrEmpty(text) ? " " : (text.Length > 255 ? text.Substring(0, 252) + "..." : text);
            ui.Post(delegate
            {
                try { tray.ShowBalloonTip(6000, t, b, icon); }
                catch (Exception) { }
            }, null);
        }

        private static string Clip(string text)
        {
            // A notification-area tooltip holds at most 63 characters.
            return text.Length <= 63 ? text : text.Substring(0, 60) + "...";
        }

        private static Icon LoadIcon()
        {
            try
            {
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("AIBucketMonitor.ico"))
                {
                    if (s != null) return new Icon(s, SystemInformation.SmallIconSize);
                }
            }
            catch (Exception) { }
            return SystemIcons.Application;
        }
    }

    // ------------------------------------------------------------------------------------------
    // "Start with Windows": the per-user Run key, nothing else.
    // ------------------------------------------------------------------------------------------
    internal static class StartWithWindows
    {
        public static bool IsEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(AppEnv.RunKey, false))
                {
                    if (key == null) return false;
                    string value = key.GetValue(AppEnv.RunValueName) as string;
                    return value != null && value.IndexOf(AppEnv.ExePath, StringComparison.OrdinalIgnoreCase) >= 0;
                }
            }
            catch (Exception)
            {
                return false;
            }
        }

        public static void Set(bool enabled)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(AppEnv.RunKey))
            {
                if (key == null) throw new InvalidOperationException("The Windows startup list could not be opened.");
                if (enabled) key.SetValue(AppEnv.RunValueName, "\"" + AppEnv.ExePath + "\" --no-browser", RegistryValueKind.String);
                else key.DeleteValue(AppEnv.RunValueName, false);
            }
        }
    }

    // ------------------------------------------------------------------------------------------
    // Entry point
    // ------------------------------------------------------------------------------------------
    internal static class Program
    {
        private const int ExitOk = 0;
        private const int ExitStoppedRunningCopy = 10;
        private const int ExitCouldNotStop = 2;
        private const int ExitStillInPackage = 3;
        private const int ExitOtherSettingsRunning = 4;

        [STAThread]
        private static int Main(string[] args)
        {
            bool exit = false;
            bool noBrowser = false;
            bool reset = false;
            bool viaDesktop = false;
            string port = null;
            string dataDir = null;
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i].Trim().ToLowerInvariant();
                if (arg == "--exit" || arg == "--stop") exit = true;
                else if (arg == "--no-browser") noBrowser = true;
                else if (arg == "--reset-password") reset = true;
                else if (arg == "--via-desktop") viaDesktop = true;
                else if (arg == "--port" && i + 1 < args.Length) port = args[++i].Trim();
                else if (arg == "--data-dir" && i + 1 < args.Length) dataDir = args[++i].Trim();
            }

            // The command line wins over the environment. Set before AppEnv is first used, so it, the server
            // and the launcher (which inherit the environment) all see the same port and data folder.
            int n;
            if (port != null && int.TryParse(port, NumberStyles.None, CultureInfo.InvariantCulture, out n) && n > 0 && n < 65536)
                Environment.SetEnvironmentVariable("ABM_PORT", n.ToString(CultureInfo.InvariantCulture));
            if (!string.IsNullOrEmpty(dataDir))
                Environment.SetEnvironmentVariable("ABM_DATA_DIR", dataDir);

            bool explicitSettings = port != null || !string.IsNullOrEmpty(dataDir);
            return Run(exit, noBrowser, reset, viaDesktop, explicitSettings);
        }

        // Kept apart from Main so nothing reads AppEnv before Main has applied --port and --data-dir.
        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int Run(bool exit, bool noBrowser, bool reset, bool viaDesktop, bool explicitSettings)
        {
            ServicePointManager.Expect100Continue = false;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { Log.Write("unexpected error: " + e.Exception.Message); };
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
            {
                Exception ex = e.ExceptionObject as Exception;
                Log.Write("unexpected error: " + (ex == null ? "unknown" : ex.Message));
            };

            // --exit only signals the running copy and ends processes, which works across a package boundary
            // (and the installer needs its exit code). Everything else runs outside any package.
            if (!exit)
            {
                int handed;
                if (HandOverIfInPackage(noBrowser, reset, viaDesktop, out handed)) return handed;
            }

            if (reset) return RunPasswordReset();

            using (SingleInstance instance = new SingleInstance())
            {
                if (exit) return RunExitCommand(instance, explicitSettings);

                if (!instance.IsFirst && !instance.SameSettingsAsRunning)
                {
                    // Never a second tray, and never a request the running copy would carry out with its own
                    // port and data folder instead. Let go of the named objects first: the running copy may
                    // exit while the message is open, and a start after that must not think it still runs.
                    instance.Dispose();
                    MessageBox.Show(
                        "AI Bucket Monitor is already running from this program folder, with a different port or data folder.\r\n\r\nExit it from its tray icon (or run AIBucketMonitor.exe --exit), then start it again to use port "
                            + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + " and the data folder " + AppEnv.DataDir + ".",
                        AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return ExitOtherSettingsRunning;
                }

                if (!instance.IsFirst)
                {
                    // Already running: ask that copy to open the dashboard, or with --no-browser just to make sure
                    // the server runs (it may have been stopped on its own, by the stop script or /aiusage stop).
                    if (!noBrowser) instance.SignalOpen();
                    else instance.SignalEnsure();
                    return ExitOk;
                }

                if (!File.Exists(AppEnv.ServerEntry) || AppEnv.NodeExe == null)
                {
                    MessageBox.Show(
                        "This copy of AI Bucket Monitor is incomplete (the server or Node.js runtime is missing from " + AppEnv.AppDir + ").\r\n\r\nPlease run the installer again.",
                        AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }

                SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
                // ABM_NO_BROWSER=1 still runs the launcher (which then skips the browser), so it exercises
                // the same path as a normal start.
                TrayContext context = new TrayContext(!noBrowser);
                instance.Listen(context.RequestOpen, context.RequestExit, context.RequestEnsureRunning);
                Log.Write("started (version " + AppEnv.Version + ", port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + ")");
                Application.Run(context);
                Log.Write("exited");
                return ExitOk;
            }
        }

        /// <summary>
        /// Inside a packaged app, asks the Windows desktop to start this program again, outside it, with the
        /// same switches and the port and data folder on the command line (nothing set only in this process's
        /// environment reaches it). Returns false when this copy is not inside a package and should carry on.
        /// </summary>
        private static bool HandOverIfInPackage(bool noBrowser, bool reset, bool viaDesktop, out int exitCode)
        {
            exitCode = ExitOk;
            string family;
            string target = PackageContainer.RedirectTarget(out family);
            if (target == null) return false;
            string app = PackageContainer.Label(family);
            if (viaDesktop)
            {
                // Started through the desktop and still inside: refuse instead of going round in circles.
                MessageBox.Show(
                    "AI Bucket Monitor was started through the Windows desktop, but Windows still runs it inside " + app + ", where it would get a separate data folder.\r\n\r\nStart it from the Start menu or its desktop icon instead.",
                    AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                exitCode = ExitStillInPackage;
                return true;
            }
            List<string> lost = PackageContainer.SettingsLostByHandOver();
            if (lost.Count > 0)
            {
                MessageBox.Show(
                    "AI Bucket Monitor can't run inside " + app + ": Windows would give it a separate data folder there. It also can't hand the start to the Windows desktop, because the program the desktop starts would not get these settings: " + string.Join(", ", lost.ToArray()) + ".\r\n\r\nStart it from a terminal outside " + app + ", or clear those settings.",
                    AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                exitCode = 1;
                return true;
            }
            List<string> forward = new List<string>();
            if (reset) forward.Add("--reset-password");
            else if (noBrowser || AppEnv.NoBrowserRequested()) forward.Add("--no-browser");
            forward.Add("--port");
            forward.Add(AppEnv.Port.ToString(CultureInfo.InvariantCulture));
            if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("ABM_DATA_DIR")))
            {
                forward.Add("--data-dir");
                forward.Add(AppEnv.DataDir);
            }
            forward.Add("--via-desktop");
            StringBuilder line = new StringBuilder();
            foreach (string a in forward)
            {
                if (line.Length > 0) line.Append(' ');
                line.Append(PackageContainer.QuoteArg(a));
            }
            string problem = PackageContainer.StartViaDesktop(AppEnv.ExePath, line.ToString(), AppEnv.AppDir, 1);
            if (problem == null) return true;
            MessageBox.Show(
                "AI Bucket Monitor can't run inside " + app + ": Windows would give it a separate data folder there. The Windows desktop did not take over the start (" + problem + ").\r\n\r\nStart it from the Start menu or its desktop icon instead.",
                AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            exitCode = 1;
            return true;
        }

        /// <summary>--exit: stop the running copy and the server of this program folder; report what happened.</summary>
        private static int RunExitCommand(SingleInstance instance, bool explicitSettings)
        {
            bool wasRunning = false;
            if (!instance.IsFirst && explicitSettings && !instance.SameSettingsAsRunning)
            {
                // --exit with a port or data folder of its own asks for that copy only. A plain --exit (the
                // installer's, the uninstaller's, the Start menu's) still stops whatever runs from this folder.
                Log.Write("--exit: the running copy has a different port or data folder; left running");
                return ExitOtherSettingsRunning;
            }
            Launcher.StopRunning();
            if (!instance.IsFirst)
            {
                wasRunning = true;
                instance.SignalExit();
                bool gone = instance.WaitForFirstToEnd(60000);
                if (!gone)
                {
                    Log.Write("the running copy did not exit in time; ending it");
                    EndOtherCopies();
                    gone = instance.WaitForFirstToEnd(5000);
                }
                if (!gone) return ExitCouldNotStop;
            }
            else
            {
                // No tray is running. A server started from this folder by the launcher may still be.
                Server.StopAll("exit-command");
            }
            // A plain --exit (the installer's) ends every server of this program folder, whatever ABM_PORT or
            // ABM_DATA_DIR say; one given its own --port or --data-dir only that copy's.
            int left = Server.EndOwnNodeProcesses(!explicitSettings || AppEnv.IsDefaultConfig);
            if (left > 0) return ExitCouldNotStop;
            return wasRunning ? ExitStoppedRunningCopy : ExitOk;
        }

        /// <summary>Last resort for --exit: other processes of this very program file.</summary>
        private static void EndOtherCopies()
        {
            int me = Process.GetCurrentProcess().Id;
            foreach (Process p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(AppEnv.ExePath)))
            {
                try
                {
                    if (p.Id == me) continue;
                    if (!string.Equals(p.MainModule.FileName, AppEnv.ExePath, StringComparison.OrdinalIgnoreCase)) continue;
                    p.Kill();
                    p.WaitForExit(5000);
                }
                catch (Exception) { }
                finally { p.Dispose(); }
            }
        }

        /// <summary>--reset-password: the app's reset script in a console window (it asks questions).</summary>
        private static int RunPasswordReset()
        {
            if (!File.Exists(AppEnv.ResetScript))
            {
                MessageBox.Show("The password reset script is missing from " + AppEnv.ScriptsDir + ".", AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            if (!AppEnv.UsesBundledNode && AppEnv.NodeExe == null)
            {
                MessageBox.Show("Node.js was not found.", AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            try
            {
                Launcher.StartPowerShell(AppEnv.ResetScript, string.Empty, true);
                return ExitOk;
            }
            catch (Exception ex)
            {
                MessageBox.Show("Could not start the password reset: " + ex.Message, AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }
    }
}
