// Janela do kubepainel no Windows: inicia o servidor embutido e mostra a interface no WebView2 (Edge).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Kubepainel
{
    static class Program
    {
        [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);

        [STAThread]
        static void Main()
        {
            using (var open = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\Kubepainel.Abrir"))
            using (new Mutex(true, @"Local\Kubepainel", out bool first))
            {
                if (!first) // já está aberto: só traz a janela de volta
                {
                    AllowSetForegroundWindow(-1);
                    open.Set();
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(open));
            }
        }
    }

    sealed class MainForm : Form
    {
        static readonly string Base = AppDomain.CurrentDomain.BaseDirectory;
        static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Kubepainel");
        static readonly string LogPath = Path.Combine(Data, "servidor.log");
        // Só para o teste do build: grava o resultado neste arquivo e encerra.
        static readonly string Smoke = Environment.GetEnvironmentVariable("KUBEPAINEL_SMOKE");

        WebView2 web;
        readonly object logLock = new object();
        Process server;
        Uri origin;
        string key = ""; // o servidor só atende quem a apresenta
        bool quitting, ready;
        List<DateTime> crashes = new List<DateTime>();

        public MainForm(EventWaitHandle open)
        {
            Text = "Kubepainel";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(1440, 900);
            MinimumSize = new Size(720, 480);
            StartPosition = FormStartPosition.CenterScreen;
            ThreadPool.RegisterWaitForSingleObject(open, (s, t) => OnUi(ShowAgain), null, Timeout.Infinite, false);
            Load += async (s, e) =>
            {
                Rectangle area = Screen.FromControl(this).WorkingArea;
                if (Width > area.Width || Height > area.Height) WindowState = FormWindowState.Maximized;
                if (!await OpenWeb()) return;
                ready = true;
                StartServer();
            };
        }

        /// Cria o componente que mostra a página; se ele cair, é chamado de novo, sem tocar no servidor.
        async Task<bool> OpenWeb()
        {
            try
            {
                if (web != null) { Controls.Remove(web); web.Dispose(); }
                web = new WebView2 { Dock = DockStyle.Fill };
                Controls.Add(web);
                Directory.CreateDirectory(Data);
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Data, "WebView2"));
                await web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                if (Ask("Falta o WebView2 da Microsoft", "É o componente do Edge que mostra a tela do Kubepainel. Abrir a página de download?")) OpenOutside("https://developer.microsoft.com/microsoft-edge/webview2/");
                Quit();
                return false;
            }
            catch (Exception x) { Fail("Não consegui abrir a janela", x.Message, null); return false; }
            SetupWeb();
            return true;
        }

        void ShowPage()
        {
            if (origin != null) web.CoreWebView2.Navigate(origin.GetLeftPart(UriPartial.Authority) + "/#key=" + key);
        }

        void OnUi(Action action)
        {
            try { if (IsHandleCreated && !IsDisposed) BeginInvoke(action); } catch (InvalidOperationException) { } // a janela fechou no meio
        }

        void ShowAgain()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }

        // ---------- página ----------

        void SetupWeb()
        {
            CoreWebView2 core = web.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.DocumentTitleChanged += (s, e) => Text = string.IsNullOrEmpty(core.DocumentTitle) ? "Kubepainel" : core.DocumentTitle;
            core.NavigationStarting += (s, e) =>
            {
                if (Inside(e.Uri)) return;
                e.Cancel = true;
                OpenOutside(e.Uri);
            };
            core.NewWindowRequested += (s, e) => { e.Handled = true; OpenOutside(e.Uri); }; // links de port-forward
            core.ProcessFailed += OnPageCrash;
            core.NavigationCompleted += (s, e) =>
            {
                if (Smoke == null || origin == null) return;
                File.WriteAllText(Smoke, e.IsSuccess ? "ok" : "falhou: " + e.WebErrorStatus);
                OnUi(Quit); // fora do evento do próprio WebView2
            };
        }

        bool Inside(string uri)
        {
            if (uri == "about:blank" || (origin != null && uri.StartsWith("blob:" + origin.GetLeftPart(UriPartial.Authority) + "/", StringComparison.Ordinal))) return true;
            return Uri.TryCreate(uri, UriKind.Absolute, out Uri u) && origin != null && u.Scheme == origin.Scheme && u.Authority == origin.Authority;
        }

        static void OpenOutside(string uri)
        {
            if (!Uri.TryCreate(uri, UriKind.Absolute, out Uri u) || (u.Scheme != "http" && u.Scheme != "https")) return;
            try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); } catch (Exception) { } // sem navegador padrão
        }

        // Recarrega sozinho, mas não para sempre: 3 quedas em um minuto viram aviso.
        void OnPageCrash(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            // Caiu o navegador inteiro: o componente não serve mais e precisa ser recriado. O servidor e o que está em memória continuam.
            bool whole = e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited;
            if (!whole && e.ProcessFailedKind != CoreWebView2ProcessFailedKind.RenderProcessExited) return;
            Action again = async () => { if (!whole) web.Reload(); else if (await OpenWeb()) ShowPage(); };
            crashes = crashes.Where(t => t > DateTime.UtcNow.AddMinutes(-1)).Concat(new[] { DateTime.UtcNow }).ToList();
            OnUi(() =>
            {
                if (crashes.Count < 3) { again(); return; }
                crashes.Clear();
                Fail("A página do Kubepainel parou várias vezes", "Atualizar o Windows e o driver de vídeo costuma resolver.", again);
            });
        }

        // ---------- servidor ----------

        void StartServer()
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            // Instalações recentes nem sempre entram no PATH de quem já estava com a sessão aberta.
            string path = string.Join(";", new[] { Environment.GetEnvironmentVariable("PATH"), Path.Combine(local, @"Microsoft\WinGet\Links"),
                @"C:\ProgramData\chocolatey\bin", Path.Combine(home, @"scoop\shims"), Path.Combine(home, @".krew\bin"), @"C:\Program Files\Docker\Docker\resources\bin" }.Where(p => !string.IsNullOrEmpty(p)));
            if (!path.Split(';').Any(HasKubectl))
            {
                Fail("Não encontrei o kubectl", "Instale com \"winget install Kubernetes.kubectl\" e tente de novo.", StartServer);
                return;
            }
            var info = new ProcessStartInfo(Path.Combine(Base, "node.exe"), "\"" + Path.Combine(Base, "server", "server.mjs") + "\"")
            {
                WorkingDirectory = home, UseShellExecute = false, CreateNoWindow = true,
                // O stdin aberto liga os dois: se esta janela cair, o servidor encerra.
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            };
            info.EnvironmentVariables["PATH"] = path;
            info.EnvironmentVariables["KUBEPAINEL_APP"] = "1";
            info.EnvironmentVariables.Remove("PORT");
            info.EnvironmentVariables["NoDefaultCurrentDirectoryInExePath"] = "1"; // kubectl só do PATH, nunca da pasta atual
            var p = new Process { StartInfo = info, EnableRaisingEvents = true };
            p.OutputDataReceived += (s, e) =>
            {
                Match m = Regex.Match(e.Data ?? "", @"(http://127\.0\.0\.1:\d+)/#key=(\w+)");
                if (m.Success) OnUi(() => { origin = new Uri(m.Groups[1].Value); key = m.Groups[2].Value; ShowPage(); });
            };
            p.ErrorDataReceived += (s, e) => Log(e.Data);
            p.Exited += (s, e) => OnUi(() =>
            {
                if (quitting || server != p) return;
                origin = null;
                Fail("O servidor do Kubepainel parou", "Veja os detalhes em " + LogPath, StartServer);
            });
            try
            {
                File.WriteAllText(LogPath, "");
                p.Start();
            }
            catch (Exception x) { Fail("Não consegui iniciar o Kubepainel", x.Message, StartServer); return; }
            server = p;
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
        }

        static bool HasKubectl(string dir)
        {
            try { return dir.Trim() != "" && File.Exists(Path.Combine(dir.Trim().Trim('"'), "kubectl.exe")); } catch (ArgumentException) { return false; }
        }

        void Log(string line)
        {
            if (line == null) return;
            lock (logLock) { try { File.AppendAllText(LogPath, line + Environment.NewLine); } catch (IOException) { } }
        }

        void StopServer()
        {
            quitting = true;
            if (server == null) return;
            try
            {
                if (server.HasExited) return;
                server.StandardInput.Close(); // o servidor encerra proxies e port-forwards
                if (!server.WaitForExit(3000)) server.Kill();
            }
            catch (Exception x) when (x is InvalidOperationException || x is IOException || x is System.ComponentModel.Win32Exception) { } // já tinha saído
        }

        /// -1 quando o servidor não respondeu: na dúvida, pergunta antes de encerrar.
        int Count(string what)
        {
            if (origin == null) return 0;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(new Uri(origin, "/api/" + what));
                req.Headers["X-Kubepainel"] = key;
                req.Proxy = null; // nunca pelo proxy da rede
                req.Timeout = req.ReadWriteTimeout = 2000;
                using (var res = req.GetResponse())
                using (var text = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                {
                    var list = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(text.ReadToEnd()) as object[];
                    return list == null ? 0 : list.Length;
                }
            }
            catch (Exception x) when (x is WebException || x is IOException || x is ArgumentException || x is InvalidOperationException) { return -1; }
        }

        // ---------- fechar ----------

        void Quit()
        {
            quitting = true;
            Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!quitting && ready && e.CloseReason == CloseReason.UserClosing)
            {
                int forwards = Count("forwards"), pending = Count("pending");
                var what = new List<string>();
                if (forwards > 0) what.Add(forwards == 1 ? "1 port-forward em uso" : forwards + " port-forwards em uso");
                if (pending > 0) what.Add(pending == 1 ? "1 alteração não aplicada" : pending + " alterações não aplicadas");
                if (pending < 0) what.Add("talvez alterações não aplicadas (o servidor não respondeu)");
                if (what.Count > 0)
                {
                    DialogResult answer = MessageBox.Show(this, "Há " + string.Join(" e ", what) + ".\n\nManter o Kubepainel em segundo plano?\n\n"
                        + "Sim: fecha só a janela. Abra o Kubepainel de novo para voltar.\nNão: encerra tudo" + (pending != 0 ? " e perde o que está em memória" : "") + ".",
                        "Kubepainel", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
                    if (answer != DialogResult.No)
                    {
                        e.Cancel = true;
                        if (answer == DialogResult.Yes) Hide();
                        return;
                    }
                }
            }
            base.OnFormClosing(e);
            if (!e.Cancel) StopServer();
        }

        bool Ask(string title, string detail)
        {
            if (Smoke != null) { File.WriteAllText(Smoke, "falhou: " + title + ". " + detail); return false; } // no teste ninguém responde
            return MessageBox.Show(this, title + ".\n\n" + detail, "Kubepainel", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes;
        }

        void Fail(string title, string detail, Action retry)
        {
            if (Smoke != null) File.WriteAllText(Smoke, "falhou: " + title + ". " + detail);
            else if (retry != null)
            {
                if (MessageBox.Show(this, title + ".\n\n" + detail, "Kubepainel", MessageBoxButtons.RetryCancel, MessageBoxIcon.Warning) == DialogResult.Retry) { retry(); return; }
            }
            else MessageBox.Show(this, title + ".\n\n" + detail, "Kubepainel", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            Quit();
        }
    }
}
