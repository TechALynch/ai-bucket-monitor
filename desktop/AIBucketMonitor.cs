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
//                      from this folder could not be stopped.
//   --reset-password   run the admin-password reset in a console window
//
// Environment (the same ones the server and the PowerShell launcher honour):
//   ABM_DATA_DIR       data folder (default %LOCALAPPDATA%\AIBucketMonitor)
//   ABM_PORT           server port (default 4829)
//   ABM_NO_BROWSER=1   never open a browser (testing)

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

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

        private static string ReadDataDir()
        {
            string raw = Environment.GetEnvironmentVariable("ABM_DATA_DIR");
            if (!string.IsNullOrEmpty(raw))
            {
                try { return Path.GetFullPath(Path.Combine(AppDir, raw)); }
                catch (Exception) { }
            }
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(local, "AIBucketMonitor");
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
        /// server's runtime files away, which is not this copy's to do.
        /// </summary>
        public static void StopAll()
        {
            lock (StartGate)
            {
                bool somethingThere;
                if (AppEnv.UsesBundledNode)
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
                }
                if (!somethingThere) return;

                // 1. The shutdown endpoint, for a server that has just proved it is this account's. This is
                //    quick and lets the server close its database cleanly.
                if (Probe() == ServerState.Ours)
                {
                    string token = ReadToken();
                    if (token.Length > 0)
                    {
                        Http.Request("POST", "/api/internal/shutdown", token, "{}", 5000);
                        for (int i = 0; i < 40 && Probe() != ServerState.Down; i++) Thread.Sleep(200);
                    }
                }

                // 2. Still there: the app's own stop script, which ends only a process it can verify is this
                //    app's server. (The process of a server that has just answered its last request may take
                //    a moment to leave, so it is given a couple of seconds first.)
                string bundled = AppEnv.UsesBundledNode ? Path.GetFullPath(AppEnv.BundledNode) : null;
                for (int i = 0; i < 10 && bundled != null && CountOwnNode(bundled) > 0; i++) Thread.Sleep(200);
                bool stillThere = Probe() != ServerState.Down || (bundled != null && CountOwnNode(bundled) > 0);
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
        /// process). Returns how many are still running afterwards.
        /// </summary>
        public static int EndOwnNodeProcesses()
        {
            if (!File.Exists(AppEnv.BundledNode)) return 0;
            string mine = Path.GetFullPath(AppEnv.BundledNode);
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
        /// <summary>
        /// Starts one of the app's scripts with Windows PowerShell. An installed copy has no Node.js on the
        /// PATH, so the folder of the bundled node.exe is put first for this process only: the scripts
        /// find "node" there.
        /// </summary>
        public static Process StartPowerShell(string script, string scriptArgs, bool visibleConsole)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = Path.Combine(Environment.SystemDirectory, Path.Combine("WindowsPowerShell", Path.Combine("v1.0", "powershell.exe")));
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass" + (visibleConsole ? string.Empty : " -WindowStyle Hidden")
                + " -File \"" + script + "\"" + (string.IsNullOrEmpty(scriptArgs) ? string.Empty : " " + scriptArgs);
            psi.WorkingDirectory = AppEnv.AppDir;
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
            string args = "-Port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + " -Quiet -NoPause";
            if (noBrowser || AppEnv.NoBrowserRequested()) args += " -NoBrowser";
            try
            {
                using (Process p = StartPowerShell(AppEnv.StartScript, args, false))
                {
                    if (p == null) return -1;
                    if (!p.WaitForExit(180000))
                    {
                        Log.Write("the launcher is still running after 3 minutes; leaving it");
                        return -2;
                    }
                    Log.Write("launcher finished with exit code " + p.ExitCode.ToString(CultureInfo.InvariantCulture));
                    return p.ExitCode;
                }
            }
            catch (Exception ex)
            {
                Log.Write("could not run the launcher: " + ex.Message);
                return -1;
            }
        }
    }

    // ------------------------------------------------------------------------------------------
    // One running copy per program folder, found by a named mutex; the second copy talks to the
    // first through two named events.
    // ------------------------------------------------------------------------------------------
    internal sealed class SingleInstance : IDisposable
    {
        private readonly Mutex mutex;
        private readonly EventWaitHandle openEvent;
        private readonly EventWaitHandle exitEvent;
        private readonly bool owner;
        private bool released;

        public SingleInstance()
        {
            string key;
            using (SHA256 sha = SHA256.Create())
            {
                byte[] h = sha.ComputeHash(Encoding.UTF8.GetBytes(AppEnv.ExePath.ToLowerInvariant()));
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 8; i++) sb.Append(h[i].ToString("x2", CultureInfo.InvariantCulture));
                key = sb.ToString();
            }
            string name = "Local\\AIBucketMonitor." + key;
            // Events first: a second copy that starts right after the mutex exists must find them.
            openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".open");
            exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".exit");
            bool created;
            mutex = new Mutex(true, name + ".mutex", out created);
            owner = created;
        }

        /// <summary>True when this process is the running copy.</summary>
        public bool IsFirst { get { return owner; } }

        public void SignalOpen() { openEvent.Set(); }
        public void SignalExit() { exitEvent.Set(); }

        public void Listen(Action onOpen, Action onExit)
        {
            ThreadPool.RegisterWaitForSingleObject(openEvent, delegate(object state, bool timedOut) { if (!timedOut) onOpen(); }, null, Timeout.Infinite, false);
            ThreadPool.RegisterWaitForSingleObject(exitEvent, delegate(object state, bool timedOut) { if (!timedOut) onExit(); }, null, Timeout.Infinite, false);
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
            openEvent.Close();
            exitEvent.Close();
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
            exitItem.Click += delegate { ExitApplication(); };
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
            tray.Text = Clip(AppEnv.Product + " - starting...");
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
            try { ui.Post(delegate { ExitApplication(); }, null); }
            catch (Exception) { /* the message loop is already gone: this copy is exiting */ }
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
            if (s.Starting) text = AppEnv.Product + " - starting...";
            else if (s.State == ServerState.Ours && s.HaveSummary)
            {
                if (s.Paused) text = AppEnv.Product + " - paused";
                else if (s.Total == 0) text = AppEnv.Product + " - no providers on";
                else text = AppEnv.Product + " - " + s.Live.ToString(CultureInfo.InvariantCulture) + " of " + s.Total.ToString(CultureInfo.InvariantCulture) + " providers live";
            }
            else if (s.State == ServerState.Ours) text = AppEnv.Product + " - running";
            else if (s.State == ServerState.Down) text = AppEnv.Product + " - server not running";
            else if (s.State == ServerState.Foreign) text = AppEnv.Product + " - port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + " is in use";
            else text = AppEnv.Product + " - checking the server";
            text = Clip(text);
            if (text != lastLoggedStatus)
            {
                lastLoggedStatus = text;
                Log.Write("status: " + text);
            }
            tray.Text = text;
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
                + "Not affiliated with Anthropic, OpenAI or Google.\r\n\r\n"
                + "It runs only on this PC, reads each provider's own tools, and sends nothing to analytics services.\r\n"
                + "Closing the browser tab does not stop monitoring; use Exit in the tray menu for that.\r\n\r\n"
                + "Dashboard: http://127.0.0.1:" + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + "\r\n"
                + "Data folder: " + AppEnv.DataDir + "\r\n"
                + "Program folder: " + AppEnv.AppDir;
            MessageBox.Show(text, "About " + AppEnv.Product, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private void ExitApplication()
        {
            if (exiting) return;
            exiting = true;
            tray.Text = Clip(AppEnv.Product + " - stopping...");
            pollTimer.Stop();
            noticeTimer.Stop();
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    Log.Write("exit requested: stopping the server");
                    Server.StopAll();
                    Server.EndOwnNodeProcesses();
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

        [STAThread]
        private static int Main(string[] args)
        {
            bool exit = false;
            bool noBrowser = false;
            bool reset = false;
            foreach (string a in args)
            {
                string arg = a.Trim().ToLowerInvariant();
                if (arg == "--exit" || arg == "--stop") exit = true;
                else if (arg == "--no-browser") noBrowser = true;
                else if (arg == "--reset-password") reset = true;
            }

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

            if (reset) return RunPasswordReset();

            using (SingleInstance instance = new SingleInstance())
            {
                if (exit) return RunExitCommand(instance);

                if (!instance.IsFirst)
                {
                    // Already running: ask that copy to open the dashboard (unless this was an autostart).
                    if (!noBrowser) instance.SignalOpen();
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
                instance.Listen(context.RequestOpen, context.RequestExit);
                Log.Write("started (version " + AppEnv.Version + ", port " + AppEnv.Port.ToString(CultureInfo.InvariantCulture) + ")");
                Application.Run(context);
                Log.Write("exited");
                return ExitOk;
            }
        }

        /// <summary>--exit: stop the running copy and the server of this program folder; report what happened.</summary>
        private static int RunExitCommand(SingleInstance instance)
        {
            bool wasRunning = false;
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
                Server.StopAll();
            }
            int left = Server.EndOwnNodeProcesses();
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
