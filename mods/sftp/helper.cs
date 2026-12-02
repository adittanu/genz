// sftp-helper: keeps SFTP sessions open for the Herdr "sftp" mod, so a folder opens without a new
// ssh login each time. The mod builds it once with the C# compiler that ships with Windows:
//   csc /nologo /optimize+ /r:System.Web.Extensions.dll /out:sftp-helper-<version>.exe helper.cs
//
//   sftp-helper.exe start <dir>   Print <dir>\helper.json ({port, token, pid, version}) of a helper that
//                                  answers, starting one in the background first when none does.
//   sftp-helper.exe serve <dir>   The helper: HTTP on 127.0.0.1, one POST with a JSON body per call.
//                                  It quits after 15 idle minutes with no transfer running.
//   SSH_ASKPASS                    With HSFTP_ASKPASS=1 set, ssh runs this exe to ask for a password: it
//                                  prints HSFTP_PW for a password prompt and refuses anything else.
//
// A session is the sftp of Git for Windows. Its output reaches a pipe line by line; the sftp.exe in
// Windows holds its output until it exits, so it can't serve a session. The connection itself is the
// Windows ssh.exe when there is one (-S), so ~/.ssh/config, known_hosts and the ssh-agent service apply.
// Each command is followed by a comment line, "# HSFTP <n>". sftp echoes every line it reads as
// "sftp> <line>", so the echo of the comment marks the end of the command's output. stdout and stderr
// share one pipe, so an error lands right after the command that caused it.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

public static class SftpHelper
{
    const string VERSION = "1";
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    static JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

    public static int Main(string[] args)
    {
        if (Environment.GetEnvironmentVariable("HSFTP_ASKPASS") == "1") return AskPass(args);
        if (args.Length >= 2 && args[0] == "start") return Start(args[1].TrimEnd('\\', '/'));
        if (args.Length >= 2 && args[0] == "serve") return Serve(args[1].TrimEnd('\\', '/'));
        Console.Error.WriteLine("usage: sftp-helper start|serve <dir>");
        return 2;
    }

    // ---- askpass ----

    static int AskPass(string[] args)
    {
        string prompt = args.Length > 0 ? args[0] : "";
        string pw = Environment.GetEnvironmentVariable("HSFTP_PW") ?? "";
        bool asksPassword = prompt.IndexOf("password", StringComparison.OrdinalIgnoreCase) >= 0
            && prompt.IndexOf("passphrase", StringComparison.OrdinalIgnoreCase) < 0;
        if (pw.Length == 0 || !asksPassword) return 1;
        byte[] b = Utf8.GetBytes(pw + "\n");
        using (Stream o = Console.OpenStandardOutput()) { o.Write(b, 0, b.Length); o.Flush(); }
        return 0;
    }

    // ---- start ----

    static int Start(string dir)
    {
        Directory.CreateDirectory(dir);
        string info = Path.Combine(dir, "helper.json");
        string text = Alive(info);
        if (text == null)
        {
            string exe = System.Reflection.Assembly.GetExecutingAssembly().Location;
            string cmd = "\"" + exe + "\" serve \"" + dir + "\"";
            if (!Native.Spawn(null, cmd, Native.DETACHED_PROCESS | Native.CREATE_NEW_PROCESS_GROUP | Native.CREATE_BREAKAWAY_FROM_JOB)
                && !Native.Spawn(null, cmd, Native.DETACHED_PROCESS | Native.CREATE_NEW_PROCESS_GROUP))
            {
                Console.Error.WriteLine("Couldn't start the SFTP helper.");
                return 1;
            }
            for (int i = 0; i < 100 && text == null; i++) { Thread.Sleep(50); text = Alive(info); }
        }
        if (text == null) { Console.Error.WriteLine("The SFTP helper didn't answer."); return 1; }
        Console.Out.Write(text);
        return 0;
    }

    // helper.json's text when its helper is this version and answers a ping.
    static string Alive(string info)
    {
        try
        {
            string text = File.ReadAllText(info);
            var d = Json.Deserialize<Dictionary<string, object>>(text);
            if (Str(d, "version") != VERSION) return null;
            int port = Convert.ToInt32(d["port"]);
            string body = Json.Serialize(new Dictionary<string, object> { { "token", Str(d, "token") }, { "op", "ping" } });
            using (var c = new TcpClient())
            {
                var ar = c.BeginConnect(IPAddress.Loopback, port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(1000)) return null;
                c.EndConnect(ar);
                c.ReceiveTimeout = 2000;
                var s = c.GetStream();
                byte[] b = Utf8.GetBytes(body);
                byte[] h = Encoding.ASCII.GetBytes("POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: " + b.Length + "\r\nConnection: close\r\n\r\n");
                s.Write(h, 0, h.Length);
                s.Write(b, 0, b.Length);
                string reply = new StreamReader(s, Utf8).ReadToEnd();
                return reply.Contains("\"ok\":true") ? text : null;
            }
        }
        catch { return null; }
    }

    // ---- serve ----

    static string Dir, Token, SelfExe;
    static long LastUse = DateTime.UtcNow.Ticks;
    static readonly Dictionary<string, Session> Sessions = new Dictionary<string, Session>();

    static int Serve(string dir)
    {
        Dir = dir;
        Directory.CreateDirectory(dir);
        SelfExe = System.Reflection.Assembly.GetExecutingAssembly().Location;
        Token = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        Native.SetHandleInformation(listener.Server.Handle, Native.HANDLE_FLAG_INHERIT, 0);
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        string info = Json.Serialize(new Dictionary<string, object> {
            { "port", port }, { "token", Token }, { "pid", Process.GetCurrentProcess().Id }, { "version", VERSION } });
        string file = Path.Combine(dir, "helper.json"), tmp = file + ".tmp";
        File.WriteAllText(tmp, info);
        if (File.Exists(file)) File.Delete(file);
        File.Move(tmp, file);

        var reaper = new Thread(Reap) { IsBackground = true };
        reaper.Start();
        for (;;)
        {
            TcpClient c;
            try { c = listener.AcceptTcpClient(); } catch { break; }
            Native.SetHandleInformation(c.Client.Handle, Native.HANDLE_FLAG_INHERIT, 0);
            ThreadPool.QueueUserWorkItem(Handle, c);
        }
        return 0;
    }

    static void Touch() { Interlocked.Exchange(ref LastUse, DateTime.UtcNow.Ticks); }

    // A session nobody asked anything for 10 minutes is closed (a tab whose close never arrived: a
    // reload, a crash, Herdr killed); a tab that comes back opens it again. The helper quits after 15
    // idle minutes, unless a transfer is still going. Closing a session ends its sftp and ssh (each
    // runs in a job that dies with it).
    static void Reap()
    {
        for (;;)
        {
            Thread.Sleep(15000);
            var stale = new List<Session>();
            lock (Sessions)
            {
                foreach (var id in new List<string>(Sessions.Keys))
                {
                    var s = Sessions[id];
                    if (s.Busy() || (DateTime.UtcNow - s.LastUse).TotalMinutes < 10) continue;
                    Sessions.Remove(id);
                    stale.Add(s);
                }
            }
            foreach (var s in stale) s.Close();
            var idle = TimeSpan.FromTicks(DateTime.UtcNow.Ticks - Interlocked.Read(ref LastUse));
            bool busy = false;
            lock (Sessions) foreach (var s in Sessions.Values) if (s.Busy()) busy = true;
            if (idle.TotalMinutes >= 15 && !busy)
            {
                lock (Sessions) foreach (var s in Sessions.Values) s.Close();
                Environment.Exit(0);
            }
        }
    }

    static void Handle(object o)
    {
        var c = (TcpClient)o;
        try
        {
            c.ReceiveTimeout = 15000;
            var s = c.GetStream();
            var head = new StringBuilder();
            while (!head.ToString().EndsWith("\r\n\r\n"))
            {
                int b = s.ReadByte();
                if (b < 0 || head.Length > 16384) return;
                head.Append((char)b);
            }
            var m = Regex.Match(head.ToString(), @"content-length:\s*(\d+)", RegexOptions.IgnoreCase);
            int len = m.Success ? int.Parse(m.Groups[1].Value) : 0;
            byte[] body = new byte[len];
            for (int at = 0; at < len;)
            {
                int n = s.Read(body, at, len - at);
                if (n <= 0) return;
                at += n;
            }
            object result;
            try
            {
                var req = Json.Deserialize<Dictionary<string, object>>(Utf8.GetString(body));
                if (req == null || Str(req, "token") != Token) result = Fail("bad-token", "Wrong token.");
                else { Touch(); result = Dispatch(req); Touch(); }
            }
            catch (Exception e) { result = Fail("error", e.Message); }
            byte[] outb = Utf8.GetBytes(Json.Serialize(result));
            byte[] h = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + outb.Length + "\r\nConnection: close\r\n\r\n");
            s.Write(h, 0, h.Length);
            s.Write(outb, 0, outb.Length);
            s.Flush();
        }
        catch { }
        finally { try { c.Close(); } catch { } }
    }

    static object Dispatch(Dictionary<string, object> req)
    {
        string op = Str(req, "op");
        if (op == "ping") return Ok();
        string id = Str(req, "id");
        if (op == "open") return Open(id, req);
        Session s;
        lock (Sessions) Sessions.TryGetValue(id, out s);
        if (op == "close")
        {
            if (s != null) { lock (Sessions) Sessions.Remove(id); s.Close(); }
            return Ok();
        }
        if (s == null) return Fail("no-session", "No such session.");
        s.LastUse = DateTime.UtcNow;
        try
        {
            switch (op)
            {
                case "list": return s.List(Str(req, "path"));
                case "mkdir": return s.Simple("mkdir " + Q(Str(req, "path")));
                case "rename": return s.Simple("rename " + Q(Str(req, "from")) + " " + Q(Str(req, "to")));
                case "remove": return s.Remove(Items(req, "items"));
                case "get": return s.Get(Items(req, "items"), Str(req, "dir"));
                case "put": return s.Put(Strs(req, "paths"), Str(req, "dir"));
                case "jobs": return s.Jobs();
                case "cancel": return s.Cancel(Str(req, "job"));
                case "dismiss": return s.Dismiss(Str(req, "job"));
            }
        }
        catch (SessionLost e) { return Fail("lost", e.Message); }
        catch (TimeoutException) { return Fail("timeout", "The server took too long to answer."); }
        return Fail("error", "Unknown op " + op);
    }

    // Open (or keep) a session and wait up to 8 s for it. A slower login answers "connecting";
    // the mod asks again.
    static object Open(string id, Dictionary<string, object> req)
    {
        var cfg = new Config {
            Target = Str(req, "target"), Port = Str(req, "port"), Identity = Str(req, "identity"),
            Password = Str(req, "password"), Direct = Str(req, "direct")
        };
        Session s;
        lock (Sessions)
        {
            Sessions.TryGetValue(id, out s);
            if (s != null && (s.Cfg.Key() != cfg.Key() || s.State == "failed"))
            {
                Sessions.Remove(id);
                s.Close();
                s = null;
            }
            if (s == null)
            {
                s = new Session(cfg);
                Sessions[id] = s;
                s.Connect();
            }
        }
        s.LastUse = DateTime.UtcNow;
        s.Ready.WaitOne(8000);
        var r = Ok();
        r["state"] = s.State;
        r["home"] = s.Home;
        if (s.State == "failed") { r["ok"] = false; r["code"] = "connect"; r["error"] = s.Error; }
        return r;
    }

    // ---- sessions ----

    class Config
    {
        public string Target, Port, Identity, Password, Direct;
        public string Key() { return Target + "\n" + Port + "\n" + Identity + "\n" + Password + "\n" + Direct; }
    }

    class SessionLost : Exception { public SessionLost(string m) : base(m) { } }

    class Job
    {
        public string Id, Kind, Name, Remote, Local, Error = "";
        public bool Dir;
        public long Total = -1, Done = 0, Count = 0;
        public string State = "queued"; // queued, running, done, failed, cancelled
        public long Finished;
        public DateTime NextProbe = DateTime.MinValue;
    }

    class Session
    {
        public Config Cfg;
        public string State = "connecting", Error = "", Home = "";
        public ManualResetEvent Ready = new ManualResetEvent(false);
        public DateTime LastUse = DateTime.UtcNow;
        Proc browse, xfer;
        readonly object browseLock = new object();
        readonly List<Job> jobs = new List<Job>();
        readonly Queue<Job> queue = new Queue<Job>();
        Thread worker;
        Job running;
        int jobSeq;
        bool closed;

        public Session(Config cfg) { Cfg = cfg; }

        public bool Busy() { lock (jobs) return running != null || queue.Count > 0; }

        public void Connect()
        {
            var t = new Thread(() =>
            {
                try
                {
                    Proc p = Proc.Open(Cfg);
                    lock (browseLock) browse = p;
                    Home = p.Home;
                    State = "ready";
                }
                catch (Exception e) { Error = e.Message; State = "failed"; }
                Ready.Set();
            }) { IsBackground = true };
            t.Start();
        }

        // The browsing connection; one that dropped (a sleep, a network change) is opened again once.
        Proc Browse()
        {
            if (State != "ready") throw new SessionLost(State == "failed" ? Error : "Still connecting.");
            lock (browseLock)
            {
                if (browse != null && !browse.Exited) return browse;
                if (closed) throw new SessionLost("Closed.");
                try { browse = Proc.Open(Cfg); }
                catch (Exception e) { throw new SessionLost("The connection dropped and couldn't be opened again: " + e.Message); }
                return browse;
            }
        }

        public Dictionary<string, object> List(string path)
        {
            lock (browseLock)
            {
                Proc p = Browse();
                string cd = p.Run("cd " + Q(path), 30000);
                if (cd.Trim().Length > 0) return Fail("cd", Clean(cd));
                string pwd = p.Run("pwd", 10000);
                var pm = Regex.Match(pwd, @"Remote working directory: (.*)");
                string at = pm.Success ? pm.Groups[1].Value.TrimEnd('\r') : path;
                string ls = p.Run("ls -lan", 180000);
                var errors = new StringBuilder();
                var entries = ParseList(ls, errors);
                var r = Ok();
                r["path"] = at;
                r["entries"] = entries;
                if (errors.Length > 0 && entries.Count == 0) { r["ok"] = false; r["code"] = "ls"; r["error"] = errors.ToString().Trim(); }
                return r;
            }
        }

        // A command that prints nothing when it works (mkdir, rename, rmdir).
        public Dictionary<string, object> Simple(string cmd)
        {
            string r;
            lock (browseLock) r = Browse().Run(cmd, 30000);
            return r.Trim().Length > 0 ? Fail("op", Clean(r)) : Ok();
        }

        // Files go at once; a folder becomes a job that empties it first.
        public Dictionary<string, object> Remove(List<Dictionary<string, object>> items)
        {
            var errors = new List<string>();
            var ids = new ArrayList();
            foreach (var it in items)
            {
                string path = Str(it, "path");
                if (Bool(it, "dir")) { ids.Add(Enqueue(new Job { Kind = "delete", Name = Base(path), Remote = path, Dir = true })); continue; }
                string r;
                lock (browseLock) r = Browse().Run("rm " + Q(path), 30000);
                string bad = Unexpected(r, "Removing ");
                if (bad.Length > 0) errors.Add(bad);
            }
            var res = Ok();
            res["jobs"] = ids;
            if (errors.Count > 0) { res["ok"] = false; res["code"] = "op"; res["error"] = string.Join("\n", errors.ToArray()); }
            return res;
        }

        public Dictionary<string, object> Get(List<Dictionary<string, object>> items, string dir)
        {
            dir = Path.GetFullPath(dir);
            Directory.CreateDirectory(dir);
            var ids = new ArrayList();
            var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var it in items)
            {
                string remote = Str(it, "path");
                bool isDir = Bool(it, "dir");
                string local = Unique(Path.Combine(dir, SafeName(Base(remote))), taken);
                taken.Add(local);
                long size = it.ContainsKey("size") && it["size"] != null ? Convert.ToInt64(it["size"]) : -1;
                ids.Add(Enqueue(new Job { Kind = "get", Name = Base(remote), Remote = remote, Local = local, Dir = isDir, Total = isDir ? -1 : size }));
            }
            var r = Ok();
            r["jobs"] = ids;
            return r;
        }

        public Dictionary<string, object> Put(List<string> paths, string dir)
        {
            var ids = new ArrayList();
            foreach (string local in paths)
            {
                bool isDir = Directory.Exists(local);
                if (!isDir && !File.Exists(local)) continue;
                string name = Path.GetFileName(local.TrimEnd('\\', '/'));
                string remote = dir.TrimEnd('/') + "/" + name;
                ids.Add(Enqueue(new Job { Kind = "put", Name = name, Remote = remote, Local = local, Dir = isDir, Total = isDir ? DirSize(local) : new FileInfo(local).Length }));
            }
            var r = Ok();
            r["jobs"] = ids;
            return r;
        }

        string Enqueue(Job j)
        {
            lock (jobs)
            {
                j.Id = (++jobSeq).ToString();
                jobs.Add(j);
                queue.Enqueue(j);
                if (worker == null || !worker.IsAlive)
                {
                    worker = new Thread(Work) { IsBackground = true };
                    worker.Start();
                }
            }
            return j.Id;
        }

        void Work()
        {
            for (;;)
            {
                Job j;
                lock (jobs)
                {
                    if (queue.Count == 0 || closed) { running = null; return; }
                    j = queue.Dequeue();
                    if (j.State != "queued") continue;
                    j.State = "running";
                    running = j;
                }
                try
                {
                    if (xfer == null || xfer.Exited) xfer = Proc.Open(Cfg);
                    if (j.Kind == "get")
                    {
                        string r = xfer.Run("get " + (j.Dir ? "-r " : "") + Q(j.Remote) + " " + Q(j.Local.Replace('\\', '/')), 0);
                        string bad = Unexpected(r, "Fetching ", "Retrieving ", "Entering ");
                        if (bad.Length > 0) throw new Exception(bad);
                    }
                    else if (j.Kind == "put")
                    {
                        string r = xfer.Run("put " + (j.Dir ? "-r " : "") + Q(j.Local.Replace('\\', '/')) + " " + Q(j.Remote), 0);
                        string bad = Unexpected(r, "Uploading ", "Entering ");
                        if (bad.Length > 0) throw new Exception(bad);
                    }
                    else if (j.Kind == "delete") RemoveTree(xfer, j.Remote, j);
                    lock (jobs) { if (j.State == "running") j.State = "done"; }
                }
                catch (Exception e)
                {
                    lock (jobs)
                    {
                        if (j.State == "running") { j.State = "failed"; j.Error = e is SessionLost ? "The connection dropped." : e.Message; }
                    }
                }
                j.Finished = DateTime.UtcNow.Ticks;
                if (j.State == "done" && j.Kind == "get") j.Done = j.Dir ? DirSize(j.Local) : FileLen(j.Local);
                if (j.State == "done" && j.Kind == "put") j.Done = j.Total;
                if (j.State == "cancelled" && j.Kind == "get" && !j.Dir) { try { File.Delete(j.Local); } catch { } }
            }
        }

        // sftp can't remove a folder that has anything in it, so empty it first, depth first.
        void RemoveTree(Proc p, string path, Job j)
        {
            string cd = p.Run("cd " + Q(path), 30000);
            if (cd.Trim().Length > 0) throw new Exception(Clean(cd));
            var errors = new StringBuilder();
            var entries = ParseList(p.Run("ls -lan", 180000), errors);
            foreach (var e in entries)
            {
                if (j.State != "running") return;
                string name = (string)e["name"];
                string full = path.TrimEnd('/') + "/" + name;
                if ((string)e["type"] == "d") RemoveTree(p, full, j);
                else
                {
                    string bad = Unexpected(p.Run("rm " + Q(full), 30000), "Removing ");
                    if (bad.Length > 0) throw new Exception(bad);
                    j.Count++;
                }
            }
            string rd = p.Run("rmdir " + Q(path), 30000);
            if (rd.Trim().Length > 0) throw new Exception(Clean(rd));
            j.Count++;
        }

        public Dictionary<string, object> Jobs()
        {
            var list = new ArrayList();
            lock (jobs)
            {
                foreach (var j in jobs)
                {
                    if (j.State == "running") Progress(j);
                    list.Add(new Dictionary<string, object> {
                        { "id", j.Id }, { "kind", j.Kind }, { "name", j.Name }, { "remote", j.Remote }, { "local", j.Local ?? "" },
                        { "dir", j.Dir }, { "state", j.State }, { "done", j.Done }, { "total", j.Total }, { "count", j.Count }, { "error", j.Error } });
                }
            }
            var r = Ok();
            r["jobs"] = list;
            return r;
        }

        // Downloads: what has reached the disk. Uploads of one file: its size on the server, asked at
        // most once a second on the browsing connection (skipped while that is busy).
        void Progress(Job j)
        {
            if (j.Kind == "get") { j.Done = j.Dir ? DirSize(j.Local) : FileLen(j.Local); return; }
            if (j.Kind != "put" || j.Dir || DateTime.UtcNow < j.NextProbe) return;
            j.NextProbe = DateTime.UtcNow.AddSeconds(1);
            if (!Monitor.TryEnter(browseLock)) return;
            try
            {
                if (browse == null || browse.Exited) return;
                var errors = new StringBuilder();
                var e = ParseList(browse.Run("ls -lan " + Q(j.Remote), 5000), errors);
                if (e.Count == 1) j.Done = Convert.ToInt64(e[0]["size"]);
            }
            catch { }
            finally { Monitor.Exit(browseLock); }
        }

        public Dictionary<string, object> Cancel(string id)
        {
            Job hit = null;
            lock (jobs)
            {
                foreach (var j in jobs) if (j.Id == id) hit = j;
                if (hit == null || (hit.State != "queued" && hit.State != "running")) return Ok();
                bool wasRunning = hit.State == "running";
                hit.State = "cancelled";
                if (!wasRunning) return Ok();
            }
            // The transfer connection is the job's: end it, and the next job opens a new one.
            Proc x = xfer;
            if (x != null) x.Kill();
            if (hit.Kind == "put" && !hit.Dir)
            {
                try { lock (browseLock) Browse().Run("rm " + Q(hit.Remote), 30000); } catch { }
            }
            return Ok();
        }

        public Dictionary<string, object> Dismiss(string id)
        {
            lock (jobs) jobs.RemoveAll(j => (id == "" || j.Id == id) && j.State != "queued" && j.State != "running");
            return Ok();
        }

        public void Close()
        {
            closed = true;
            lock (jobs) { foreach (var j in jobs) if (j.State == "queued" || j.State == "running") j.State = "cancelled"; queue.Clear(); }
            Proc b = browse, x = xfer;
            if (b != null) b.Kill();
            if (x != null) x.Kill();
        }
    }

    // ---- one sftp process ----

    class Proc
    {
        IntPtr job, process;
        FileStream input;
        readonly StringBuilder buf = new StringBuilder();
        readonly object runLock = new object();
        int seq;
        public volatile bool Exited;
        public string Home = "";

        public static Proc Open(Config cfg)
        {
            string sftp = FindSftp();
            if (sftp == null) throw new Exception("needs-git: SFTP needs Git for Windows; its sftp is the one that works in the background.");
            var args = new List<string>();
            var env = new Dictionary<string, string>();
            env["LC_ALL"] = "C.UTF-8";
            if (!string.IsNullOrEmpty(cfg.Direct)) { args.Add("-D"); args.Add(cfg.Direct); }
            else
            {
                string ssh = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "OpenSSH", "ssh.exe");
                if (File.Exists(ssh)) { args.Add("-S"); args.Add(ssh); }
                foreach (string o in new[] { "StrictHostKeyChecking=accept-new", "NumberOfPasswordPrompts=1", "ConnectTimeout=15", "ServerAliveInterval=20", "ServerAliveCountMax=3" })
                { args.Add("-o"); args.Add(o); }
                if (string.IsNullOrEmpty(cfg.Password)) { args.Add("-o"); args.Add("BatchMode=yes"); }
                else
                {
                    env["SSH_ASKPASS"] = SelfExe;
                    env["SSH_ASKPASS_REQUIRE"] = "force";
                    env["HSFTP_ASKPASS"] = "1";
                    env["HSFTP_PW"] = cfg.Password;
                }
                if (!string.IsNullOrEmpty(cfg.Port) && cfg.Port != "22") { args.Add("-P"); args.Add(cfg.Port); }
                if (!string.IsNullOrEmpty(cfg.Identity)) { args.Add("-i"); args.Add(cfg.Identity); }
                args.Add(cfg.Target);
            }
            var p = new Proc();
            p.Spawn(sftp, args, env);
            string r;
            try { r = p.Run("pwd", 45000); }
            catch (SessionLost e) { throw new Exception(Clean(e.Message)); }
            catch (TimeoutException) { p.Kill(); throw new Exception("timeout: The server didn't answer."); }
            var m = Regex.Match(r, @"Remote working directory: (.*)");
            if (!m.Success) { p.Kill(); throw new Exception(Clean(r)); }
            p.Home = m.Groups[1].Value.TrimEnd('\r');
            return p;
        }

        void Spawn(string exe, List<string> args, Dictionary<string, string> extraEnv)
        {
            var cmd = new StringBuilder(QuoteArg(exe));
            foreach (string a in args) cmd.Append(' ').Append(QuoteArg(a));
            var env = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (DictionaryEntry e in Environment.GetEnvironmentVariables()) env[(string)e.Key] = (string)e.Value;
            foreach (var kv in extraEnv) env[kv.Key] = kv.Value;
            var block = new StringBuilder();
            foreach (var kv in env) block.Append(kv.Key).Append('=').Append(kv.Value).Append('\0');
            block.Append('\0');
            IntPtr inRead, inWrite, outRead, outWrite;
            job = Native.KillOnCloseJob();
            lock (Native.SpawnLock)
            {
                Native.Pipe(out inRead, out inWrite, true);
                Native.Pipe(out outRead, out outWrite, false);
                try { process = Native.SpawnWithPipes(cmd.ToString(), block.ToString(), inRead, outWrite, job); }
                finally { Native.CloseHandle(inRead); Native.CloseHandle(outWrite); }
            }
            input = new FileStream(new SafeFileHandle(inWrite, true), FileAccess.Write, 4096);
            var output = new FileStream(new SafeFileHandle(outRead, true), FileAccess.Read, 4096);
            var reader = new Thread(() => Read(output)) { IsBackground = true };
            reader.Start();
        }

        void Read(FileStream output)
        {
            var dec = Utf8.GetDecoder();
            byte[] b = new byte[16384];
            char[] ch = new char[16384 + 4];
            try
            {
                for (;;)
                {
                    int n = output.Read(b, 0, b.Length);
                    if (n <= 0) break;
                    int c = dec.GetChars(b, 0, n, ch, 0);
                    lock (buf)
                    {
                        for (int i = 0; i < c; i++) if (ch[i] != '\r') buf.Append(ch[i]);
                        Monitor.PulseAll(buf);
                    }
                }
            }
            catch { }
            lock (buf) { Exited = true; Monitor.PulseAll(buf); }
            try { output.Close(); input.Close(); } catch { }
            if (process != IntPtr.Zero) { Native.CloseHandle(process); process = IntPtr.Zero; }
        }

        // Send one command and return what it printed (without the echo of the command itself).
        // timeout 0: no limit.
        public string Run(string cmd, int timeout)
        {
            lock (runLock)
            {
                if (Exited) throw new SessionLost(Tail());
                int n = ++seq;
                string marker = "sftp> # HSFTP " + n + "\n";
                int start;
                lock (buf) start = buf.Length;
                try
                {
                    byte[] b = Utf8.GetBytes(cmd + "\n# HSFTP " + n + "\n");
                    input.Write(b, 0, b.Length);
                    input.Flush();
                }
                catch { Kill(); throw new SessionLost(Tail()); }
                DateTime end = timeout > 0 ? DateTime.UtcNow.AddMilliseconds(timeout) : DateTime.MaxValue;
                lock (buf)
                {
                    int scan = start;
                    for (;;)
                    {
                        int at = IndexOf(buf, marker, scan);
                        if (at >= 0)
                        {
                            string region = buf.ToString(start, at - start);
                            buf.Remove(0, at + marker.Length);
                            return StripEcho(region, cmd);
                        }
                        scan = Math.Max(start, buf.Length - marker.Length);
                        if (Exited) throw new SessionLost(buf.ToString(start, buf.Length - start));
                        if (timeout <= 0) Monitor.Wait(buf);
                        else
                        {
                            int left = (int)(end - DateTime.UtcNow).TotalMilliseconds;
                            if (left <= 0) { Kill(); throw new TimeoutException(); }
                            Monitor.Wait(buf, left);
                        }
                    }
                }
            }
        }

        string Tail() { lock (buf) return buf.Length > 2000 ? buf.ToString(buf.Length - 2000, 2000) : buf.ToString(); }

        public void Kill()
        {
            Exited = true;
            if (job != IntPtr.Zero) { Native.TerminateJobObject(job, 1); }
            lock (buf) Monitor.PulseAll(buf);
        }

        static int IndexOf(StringBuilder sb, string s, int from)
        {
            if (from < 0) from = 0;
            int last = sb.Length - s.Length;
            for (int i = from; i <= last; i++)
            {
                if (sb[i] != s[0] || (i > 0 && sb[i - 1] != '\n')) continue;
                int k = 1;
                while (k < s.Length && sb[i + k] == s[k]) k++;
                if (k == s.Length) return i;
            }
            return -1;
        }

        static string StripEcho(string region, string cmd)
        {
            string echo = "sftp> " + cmd + "\n";
            int at = region.IndexOf(echo, StringComparison.Ordinal);
            if (at >= 0) return region.Remove(at, echo.Length);
            at = region.IndexOf("sftp> ", StringComparison.Ordinal);
            if (at < 0) return region;
            int nl = region.IndexOf('\n', at);
            return nl < 0 ? region.Remove(at) : region.Remove(at, nl - at + 1);
        }
    }

    // ---- parsing ----

    static readonly Regex LsLine = new Regex(
        @"^([-dlcbpsD?])([-rwxsStTlL?]{9})\S*\s+\S+\s+\S+\s+\S+\s+(\d+)\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{1,2}:\d{2}|\d{4}) (.*)$");
    static readonly string[] Months = { "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" };

    // "ls -lan" lines, formatted by sftp itself (-n), so every server gives the same layout.
    static List<Dictionary<string, object>> ParseList(string text, StringBuilder errors)
    {
        var list = new List<Dictionary<string, object>>();
        foreach (string line in text.Split('\n'))
        {
            if (line.Length == 0) continue;
            var m = LsLine.Match(line);
            if (!m.Success) { errors.AppendLine(line); continue; }
            string name = m.Groups[7].Value;
            if (name == "." || name == "..") continue;
            int slash = name.LastIndexOf('/');
            if (slash >= 0 && slash < name.Length - 1) name = name.Substring(slash + 1); // "ls <path>" prints the path
            string t = m.Groups[1].Value;
            list.Add(new Dictionary<string, object> {
                { "name", name },
                { "type", t == "d" ? "d" : t == "l" ? "l" : t == "-" ? "f" : "o" },
                { "size", long.Parse(m.Groups[3].Value) },
                { "perm", m.Groups[1].Value + m.Groups[2].Value },
                { "mtime", Mtime(m.Groups[4].Value, m.Groups[5].Value, m.Groups[6].Value) } });
        }
        return list;
    }

    // Local time in ms. A time of day means within the last six months (this year, or last).
    static long Mtime(string mon, string day, string timeOrYear)
    {
        try
        {
            int month = Array.IndexOf(Months, mon) + 1;
            int d = int.Parse(day);
            DateTime now = DateTime.Now, t;
            if (timeOrYear.Contains(":"))
            {
                string[] hm = timeOrYear.Split(':');
                t = new DateTime(now.Year, month, d, int.Parse(hm[0]), int.Parse(hm[1]), 0, DateTimeKind.Local);
                if (t > now.AddDays(2)) t = t.AddYears(-1);
            }
            else t = new DateTime(int.Parse(timeOrYear), month, d, 0, 0, 0, DateTimeKind.Local);
            return (long)(t.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }
        catch { return 0; }
    }

    // Lines other than sftp's own progress notes ("Fetching …", "Removing …").
    static string Unexpected(string text, params string[] fine)
    {
        var bad = new StringBuilder();
        foreach (string line in text.Split('\n'))
        {
            if (line.Trim().Length == 0) continue;
            bool ok = false;
            foreach (string f in fine) if (line.StartsWith(f, StringComparison.Ordinal)) ok = true;
            if (!ok) bad.AppendLine(line);
        }
        return Clean(bad.ToString());
    }

    // The lines worth showing from a login or command that went wrong.
    static string Clean(string text)
    {
        var keep = new List<string>();
        foreach (string raw in text.Replace("\r", "").Split('\n'))
        {
            string line = raw.Trim();
            if (line.Length == 0 || line.StartsWith("sftp> ") || line.StartsWith("Connected to ") || line.StartsWith("Attached to ")) continue;
            keep.Add(line);
        }
        if (keep.Count > 6) keep = keep.GetRange(keep.Count - 6, 6);
        return string.Join("\n", keep.ToArray());
    }

    // ---- small things ----

    // A path for an sftp command line. Inside double quotes sftp takes * ? [ ] literally (it escapes them
    // itself before globbing), so only quotes and backslashes need a backslash.
    static string Q(string p)
    {
        var sb = new StringBuilder("\"");
        foreach (char ch in p ?? "")
        {
            if (ch == '"' || ch == '\\') sb.Append('\\');
            sb.Append(ch);
        }
        return sb.Append('"').ToString();
    }

    static string Base(string path)
    {
        string p = (path ?? "").TrimEnd('/');
        int at = p.LastIndexOf('/');
        return at >= 0 ? p.Substring(at + 1) : p;
    }

    // A remote name made safe for a Windows folder.
    static string SafeName(string name)
    {
        var sb = new StringBuilder();
        foreach (char ch in name) sb.Append("<>:\"/\\|?*".IndexOf(ch) >= 0 || ch < 32 ? '_' : ch);
        string s = sb.ToString().TrimEnd('.', ' ');
        return s.Length == 0 ? "download" : s;
    }

    // "report.pdf" when free, else "report (1).pdf", "report (2).pdf", …
    static string Unique(string path, HashSet<string> taken)
    {
        if (!File.Exists(path) && !Directory.Exists(path) && !taken.Contains(path)) return path;
        string dir = Path.GetDirectoryName(path), name = Path.GetFileNameWithoutExtension(path), ext = Path.GetExtension(path);
        for (int i = 1; ; i++)
        {
            string p = Path.Combine(dir, name + " (" + i + ")" + ext);
            if (!File.Exists(p) && !Directory.Exists(p) && !taken.Contains(p)) return p;
        }
    }

    static long FileLen(string p) { try { return File.Exists(p) ? new FileInfo(p).Length : 0; } catch { return 0; } }

    static long DirSize(string p)
    {
        long n = 0;
        try
        {
            if (!Directory.Exists(p)) return 0;
            foreach (string f in Directory.EnumerateFiles(p, "*", SearchOption.AllDirectories)) n += FileLen(f);
        }
        catch { }
        return n;
    }

    static string FindSftp()
    {
        var roots = new List<string>();
        foreach (string v in new[] { "ProgramW6432", "ProgramFiles", "ProgramFiles(x86)" })
        {
            string pf = Environment.GetEnvironmentVariable(v);
            if (!string.IsNullOrEmpty(pf)) roots.Add(Path.Combine(pf, "Git"));
        }
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        roots.Add(Path.Combine(local, "Programs", "Git"));
        roots.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "scoop", "apps", "git", "current"));
        foreach (string dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try
            {
                if (dir.Length == 0 || !File.Exists(Path.Combine(dir, "git.exe"))) continue;
                roots.Add(Path.GetFullPath(Path.Combine(dir, "..")));
                roots.Add(Path.GetFullPath(Path.Combine(dir, "..", "..")));
            }
            catch { }
        }
        foreach (string r in roots)
        {
            string s = Path.Combine(r, "usr", "bin", "sftp.exe");
            if (File.Exists(s)) return s;
        }
        return null;
    }

    static string QuoteArg(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
        var sb = new StringBuilder("\"");
        int slashes = 0;
        foreach (char ch in a)
        {
            if (ch == '\\') { slashes++; continue; }
            if (ch == '"') { sb.Append('\\', slashes * 2 + 1); sb.Append('"'); slashes = 0; continue; }
            sb.Append('\\', slashes); slashes = 0; sb.Append(ch);
        }
        sb.Append('\\', slashes * 2);
        return sb.Append('"').ToString();
    }

    static Dictionary<string, object> Ok() { return new Dictionary<string, object> { { "ok", true } }; }
    static Dictionary<string, object> Fail(string code, string error)
    {
        return new Dictionary<string, object> { { "ok", false }, { "code", code }, { "error", error } };
    }
    static string Str(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : ""; }
    static bool Bool(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v is bool && (bool)v; }
    static List<string> Strs(Dictionary<string, object> d, string k)
    {
        var list = new List<string>();
        object v;
        if (d.TryGetValue(k, out v) && v is IEnumerable && !(v is string)) foreach (object o in (IEnumerable)v) if (o != null) list.Add(Convert.ToString(o));
        return list;
    }
    static List<Dictionary<string, object>> Items(Dictionary<string, object> d, string k)
    {
        var list = new List<Dictionary<string, object>>();
        object v;
        if (d.TryGetValue(k, out v) && v is IEnumerable && !(v is string))
            foreach (object o in (IEnumerable)v) { var x = o as Dictionary<string, object>; if (x != null) list.Add(x); }
        return list;
    }

    // ---- Win32 ----

    static class Native
    {
        public const uint DETACHED_PROCESS = 0x8, CREATE_NEW_PROCESS_GROUP = 0x200, CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
        const uint CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400, CREATE_NO_WINDOW = 0x08000000, EXTENDED_STARTUPINFO_PRESENT = 0x80000;
        public const int HANDLE_FLAG_INHERIT = 1;
        const int STARTF_USESTDHANDLES = 0x100;
        static readonly IntPtr PROC_THREAD_ATTRIBUTE_HANDLE_LIST = (IntPtr)0x20002;
        public static readonly object SpawnLock = new object();

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO
        {
            public int cb; public string lpReserved, lpDesktop, lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
        [StructLayout(LayoutKind.Sequential)]
        struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
        [StructLayout(LayoutKind.Sequential)]
        struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }
        [StructLayout(LayoutKind.Sequential)]
        struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
            public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public IO_COUNTERS Io;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool CreatePipe(out IntPtr r, out IntPtr w, ref SECURITY_ATTRIBUTES sa, int size);
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr retSize);
        [DllImport("kernel32.dll")]
        static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int size);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool TerminateJobObject(IntPtr job, uint code);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern uint ResumeThread(IntPtr thread);

        // Our end of a pipe is never inherited; the child's end is, but only by the child it is given to.
        public static void Pipe(out IntPtr read, out IntPtr write, bool childReads)
        {
            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = 1 };
            if (!CreatePipe(out read, out write, ref sa, 0)) throw new Exception("CreatePipe failed");
            SetHandleInformation(childReads ? write : read, HANDLE_FLAG_INHERIT, 0);
        }

        public static IntPtr KillOnCloseJob()
        {
            IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
            return job;
        }

        // A hidden child whose stdin is `stdin` and whose stdout and stderr are both `output`. Only those
        // two handles are inherited (a handle list), so other sessions' pipes and sockets stay ours.
        public static IntPtr SpawnWithPipes(string cmd, string env, IntPtr stdin, IntPtr output, IntPtr job)
        {
            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            IntPtr list = Marshal.AllocHGlobal(size);
            IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size * 2);
            IntPtr envp = Marshal.StringToHGlobalUni(env);
            try
            {
                if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) throw new Exception("InitializeProcThreadAttributeList failed");
                Marshal.WriteIntPtr(handles, 0, stdin);
                Marshal.WriteIntPtr(handles, IntPtr.Size, output);
                if (!UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, (IntPtr)(IntPtr.Size * 2), IntPtr.Zero, IntPtr.Zero))
                    throw new Exception("UpdateProcThreadAttribute failed");
                var si = new STARTUPINFOEX();
                si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
                si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                si.StartupInfo.hStdInput = stdin;
                si.StartupInfo.hStdOutput = output;
                si.StartupInfo.hStdError = output;
                si.lpAttributeList = list;
                PROCESS_INFORMATION pi;
                if (!CreateProcessW(null, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, true,
                    CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT, envp, null, ref si, out pi))
                    throw new Exception("Couldn't start sftp (error " + Marshal.GetLastWin32Error() + ")");
                AssignProcessToJobObject(job, pi.hProcess);
                ResumeThread(pi.hThread);
                CloseHandle(pi.hThread);
                return pi.hProcess;
            }
            finally
            {
                DeleteProcThreadAttributeList(list);
                Marshal.FreeHGlobal(list);
                Marshal.FreeHGlobal(handles);
                Marshal.FreeHGlobal(envp);
            }
        }

        public static bool Spawn(string app, string cmd, uint flags)
        {
            var si = new STARTUPINFOEX();
            si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            PROCESS_INFORMATION pi;
            if (!CreateProcessW(app, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, null, ref si, out pi)) return false;
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return true;
        }
    }
}
