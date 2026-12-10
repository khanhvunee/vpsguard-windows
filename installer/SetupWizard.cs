using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace VPSGuardSetup
{
    public class SetupForm : Form
    {
        private bool isVi = true;
        private TextBox txtPath;
        private NumericUpDown numPort;
        private CheckBox chkFirewall;
        private CheckBox chkAutoStart;
        private CheckBox chkShortcut;
        private CheckBox chkLaunch;
        private ProgressBar progressBar;
        private Label lblStatus;
        private Label lblTitle;
        private Label lblSub;
        private Label lblPath;
        private Label lblPort;
        private Button btnBrowse;
        private Button btnInstall;
        private Button btnClose;
        private Button btnLang;

        private readonly Color BgDark = Color.FromArgb(18, 25, 35);
        private readonly Color CardDark = Color.FromArgb(27, 37, 51);
        private readonly Color InputDark = Color.FromArgb(16, 23, 33);
        private readonly Color CyanAccent = Color.FromArgb(0, 166, 255);
        private readonly Color TextLight = Color.FromArgb(226, 232, 240);
        private readonly Color TextMuted = Color.FromArgb(127, 145, 168);

        public SetupForm()
        {
            Text = "VPSGUARD — Windows Setup Wizard";
            Size = new Size(540, 470);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = BgDark;
            ForeColor = TextLight;
            Font = new Font("Segoe UI", 9.5f);

            BuildUI();
            ApplyLang();
        }

        private void BuildUI()
        {
            var header = new Panel { Dock = DockStyle.Top, Height = 72, BackColor = CardDark, Padding = new Padding(18, 12, 18, 10) };
            lblTitle = new Label { Text = "VPSGUARD", Font = new Font("Segoe UI", 15f, FontStyle.Bold), ForeColor = CyanAccent, Location = new Point(18, 10), AutoSize = true };
            lblSub = new Label { ForeColor = TextMuted, Location = new Point(19, 40), AutoSize = true };
            btnLang = new Button { Text = "EN / VI", Size = new Size(74, 28), Location = new Point(435, 18), FlatStyle = FlatStyle.Flat, BackColor = InputDark, ForeColor = CyanAccent, Cursor = Cursors.Hand };
            btnLang.FlatAppearance.BorderColor = Color.FromArgb(46, 64, 87);
            btnLang.Click += (s, e) => { isVi = !isVi; ApplyLang(); };
            header.Controls.AddRange(new Control[] { lblTitle, lblSub, btnLang });
            Controls.Add(header);

            int y = 90;
            lblPath = new Label { Location = new Point(22, y), AutoSize = true, ForeColor = TextMuted };
            Controls.Add(lblPath);
            y += 22;

            txtPath = new TextBox
            {
                Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "VPSGuard"),
                Location = new Point(22, y),
                Size = new Size(400, 26),
                BackColor = InputDark,
                ForeColor = TextLight,
                BorderStyle = BorderStyle.FixedSingle
            };
            btnBrowse = new Button
            {
                Text = "...",
                Location = new Point(430, y - 1),
                Size = new Size(76, 27),
                FlatStyle = FlatStyle.Flat,
                BackColor = CardDark,
                ForeColor = TextLight,
                Cursor = Cursors.Hand
            };
            btnBrowse.FlatAppearance.BorderColor = Color.FromArgb(46, 64, 87);
            btnBrowse.Click += (s, e) =>
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.SelectedPath = txtPath.Text;
                    if (dlg.ShowDialog() == DialogResult.OK) txtPath.Text = Path.Combine(dlg.SelectedPath, "VPSGuard");
                }
            };
            Controls.AddRange(new Control[] { txtPath, btnBrowse });
            y += 40;

            lblPort = new Label { Location = new Point(22, y), AutoSize = true, ForeColor = TextMuted };
            Controls.Add(lblPort);
            numPort = new NumericUpDown
            {
                Minimum = 80,
                Maximum = 65535,
                Value = 3080,
                Location = new Point(22, y + 22),
                Size = new Size(120, 26),
                BackColor = InputDark,
                ForeColor = TextLight,
                BorderStyle = BorderStyle.FixedSingle
            };
            Controls.Add(numPort);
            y += 62;

            chkFirewall = new CheckBox { Checked = true, Location = new Point(22, y), AutoSize = true, ForeColor = TextLight };
            y += 28;
            chkAutoStart = new CheckBox { Checked = true, Location = new Point(22, y), AutoSize = true, ForeColor = TextLight };
            y += 28;
            chkShortcut = new CheckBox { Checked = true, Location = new Point(22, y), AutoSize = true, ForeColor = TextLight };
            y += 28;
            chkLaunch = new CheckBox { Checked = true, Location = new Point(22, y), AutoSize = true, ForeColor = TextLight };
            y += 38;
            Controls.AddRange(new Control[] { chkFirewall, chkAutoStart, chkShortcut, chkLaunch });

            progressBar = new ProgressBar { Location = new Point(22, y), Size = new Size(484, 18), Style = ProgressBarStyle.Continuous };
            y += 24;
            lblStatus = new Label { Location = new Point(22, y), Size = new Size(484, 22), ForeColor = TextMuted };
            Controls.AddRange(new Control[] { progressBar, lblStatus });

            btnClose = new Button
            {
                Location = new Point(304, 385),
                Size = new Size(92, 34),
                FlatStyle = FlatStyle.Flat,
                BackColor = CardDark,
                ForeColor = TextLight,
                Cursor = Cursors.Hand
            };
            btnClose.FlatAppearance.BorderColor = Color.FromArgb(46, 64, 87);
            btnClose.Click += (s, e) => Close();

            btnInstall = new Button
            {
                Location = new Point(404, 385),
                Size = new Size(102, 34),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(2, 132, 199),
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.Click += async (s, e) => await RunInstallAsync();

            Controls.AddRange(new Control[] { btnClose, btnInstall });
        }

        private void ApplyLang()
        {
            if (isVi)
            {
                lblSub.Text = "Trình cài đặt phần mềm giám sát & quản trị Windows VPS";
                lblPath.Text = "Thư mục cài đặt:";
                btnBrowse.Text = "Chọn...";
                lblPort.Text = "Cổng Web UI (Port):";
                chkFirewall.Text = "Mở cổng trong Windows Firewall để truy cập từ xa";
                chkAutoStart.Text = "Tự động khởi động ngầm cùng Windows (Scheduled Task SYSTEM)";
                chkShortcut.Text = "Tạo lối tắt ngoài Desktop & đăng ký gỡ cài đặt";
                chkLaunch.Text = "Khởi chạy VPSGuard và mở trình duyệt ngay sau khi cài";
                btnClose.Text = "Đóng";
                btnInstall.Text = "Cài đặt";
                if (progressBar.Value == 0) lblStatus.Text = "Sẵn sàng cài đặt (đã tích hợp sẵn Node.js, không cần cài thêm).";
            }
            else
            {
                lblSub.Text = "Windows VPS Real-Time Monitoring & Control Installer";
                lblPath.Text = "Install Directory:";
                btnBrowse.Text = "Browse...";
                lblPort.Text = "Web UI Port:";
                chkFirewall.Text = "Open port in Windows Firewall for remote access";
                chkAutoStart.Text = "Auto-start silently at Windows boot (SYSTEM Scheduled Task)";
                chkShortcut.Text = "Create Desktop shortcut & Add/Remove Programs uninstaller";
                chkLaunch.Text = "Launch VPSGuard and open browser after install";
                btnClose.Text = "Close";
                btnInstall.Text = "Install";
                if (progressBar.Value == 0) lblStatus.Text = "Ready to install (standalone bundle, Node.js included).";
            }
        }

        private void SetProgress(int pct, string msg)
        {
            if (InvokeRequired)
            {
                Invoke(new Action(() => SetProgress(pct, msg)));
                return;
            }
            progressBar.Value = Math.Max(0, Math.Min(100, pct));
            lblStatus.Text = msg;
        }

        private static string RunPs(string script)
        {
            var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -EncodedCommand " + encoded)
            {
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            using (var p = Process.Start(psi))
            {
                string outStr = p.StandardOutput.ReadToEnd();
                string errStr = p.StandardError.ReadToEnd();
                p.WaitForExit(30000);
                if (p.ExitCode != 0 && !string.IsNullOrWhiteSpace(errStr))
                    throw new Exception(errStr.Trim());
                return outStr.Trim();
            }
        }

        private static string GetLocalIPv4()
        {
            try
            {
                foreach (var ip in Dns.GetHostEntry(Dns.GetHostName()).AddressList)
                {
                    if (ip.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(ip))
                        return ip.ToString();
                }
            }
            catch { }
            return "127.0.0.1";
        }

        private async Task RunInstallAsync()
        {
            string installDir = txtPath.Text.Trim();
            int port = (int)numPort.Value;
            bool openFw = chkFirewall.Checked;
            bool autoStart = chkAutoStart.Checked;
            bool makeShortcut = chkShortcut.Checked;
            bool launchNow = chkLaunch.Checked;

            if (string.IsNullOrWhiteSpace(installDir)) return;

            btnInstall.Enabled = false;
            btnBrowse.Enabled = false;
            txtPath.Enabled = false;
            numPort.Enabled = false;

            try
            {
                await Task.Run(() =>
                {
                    SetProgress(10, isVi ? "Đang dừng tiến trình cũ (nếu có)..." : "Stopping existing service if running...");
                    try
                    {
                        RunPs("Stop-ScheduledTask -TaskName 'VPSGuardWindows' -ErrorAction SilentlyContinue; " +
                              "Stop-ScheduledTask -TaskName 'VPSGuardNX25' -ErrorAction SilentlyContinue; " +
                              "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*VPSGuard*' -or $_.ExecutablePath -like '" + installDir.Replace("'", "''") + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
                    }
                    catch { }

                    SetProgress(25, isVi ? "Đang giải nén ứng dụng..." : "Extracting application files...");
                    Directory.CreateDirectory(installDir);
                    string tempZip = Path.Combine(Path.GetTempPath(), "vpsguard_payload_" + Guid.NewGuid().ToString("N") + ".zip");
                    try
                    {
                        using (var resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("VPSGuard.payload.zip"))
                        {
                            if (resStream == null) throw new Exception("Embedded payload resource not found.");
                            using (var fs = File.Create(tempZip))
                                resStream.CopyTo(fs);
                        }
                        using (var archive = ZipFile.OpenRead(tempZip))
                        {
                            foreach (var entry in archive.Entries)
                            {
                                string destPath = Path.GetFullPath(Path.Combine(installDir, entry.FullName));
                                if (!destPath.StartsWith(Path.GetFullPath(installDir), StringComparison.OrdinalIgnoreCase)) continue;
                                if (string.IsNullOrEmpty(entry.Name))
                                {
                                    Directory.CreateDirectory(destPath);
                                    continue;
                                }
                                Directory.CreateDirectory(Path.GetDirectoryName(destPath));
                                entry.ExtractToFile(destPath, true);
                            }
                        }
                    }
                    finally
                    {
                        if (File.Exists(tempZip)) try { File.Delete(tempZip); } catch { }
                    }

                    SetProgress(55, isVi ? "Đang cấu hình cổng & dữ liệu..." : "Configuring port and settings...");
                    string dataDir = Path.Combine(installDir, "data");
                    Directory.CreateDirectory(dataDir);
                    string settingsPath = Path.Combine(dataDir, "settings.json");
                    RunPs(@"
$p = '" + settingsPath.Replace("'", "''") + @"';
if (Test-Path $p) {
  $obj = Get-Content $p -Raw | ConvertFrom-Json;
  $obj.port = " + port + @";
} else {
  $obj = @{ port = " + port + @"; host = '0.0.0.0'; panelName = 'VPSGUARD'; panelModel = 'WINDOWS'; defaultLang = '" + (isVi ? "vi" : "en") + @"' };
}
$obj | ConvertTo-Json -Depth 5 | Set-Content -Path $p -Encoding UTF8;
");

                    string nodeExe = Path.Combine(installDir, "node.exe");
                    string serverJs = Path.Combine(installDir, "server.js");
                    string startBat = Path.Combine(installDir, "start-vpsguard.bat");
                    File.WriteAllText(startBat, "@echo off\r\ncd /d \"%~dp0\"\r\n\"" + nodeExe + "\" \"" + serverJs + "\"\r\npause\r\n", Encoding.UTF8);

                    string uninstPs = Path.Combine(installDir, "uninstall.ps1");
                    File.WriteAllText(uninstPs, @"
$ErrorActionPreference = 'SilentlyContinue'
Stop-ScheduledTask -TaskName 'VPSGuardWindows'
Unregister-ScheduledTask -TaskName 'VPSGuardWindows' -Confirm:$false
Get-NetFirewallRule -DisplayName 'VPSGuard Web UI*' | Remove-NetFirewallRule
Get-CimInstance Win32_Process -Filter ""Name='node.exe'"" | Where-Object { $_.ExecutablePath -like '" + installDir.Replace("'", "''") + @"*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Remove-Item ""$([Environment]::GetFolderPath('Desktop'))\VPSGUARD.url"" -Force
Remove-Item 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\VPSGuardWindows' -Recurse -Force
Write-Host 'VPSGuard uninstalled. You may delete folder: " + installDir.Replace("'", "''") + @"'
", Encoding.UTF8);

                    string uninstBat = Path.Combine(installDir, "Uninstall-VPSGuard.bat");
                    File.WriteAllText(uninstBat, "@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File \"%~dp0uninstall.ps1\"\r\npause\r\n", Encoding.UTF8);

                    if (openFw)
                    {
                        SetProgress(70, isVi ? "Đang mở cổng Windows Firewall..." : "Opening Windows Firewall port...");
                        RunPs(@"
Get-NetFirewallRule -DisplayName 'VPSGuard Web UI*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName 'VPSGuard Web UI (" + port + @")' -Direction Inbound -Action Allow -Protocol TCP -LocalPort " + port + @" | Out-Null
");
                    }

                    if (autoStart)
                    {
                        SetProgress(82, isVi ? "Đang đăng ký tự khởi động cùng Windows..." : "Registering Windows startup task...");
                        RunPs(@"
$act = New-ScheduledTaskAction -Execute '" + nodeExe.Replace("'", "''") + @"' -Argument '""" + serverJs.Replace("'", "''") + @"""' -WorkingDirectory '" + installDir.Replace("'", "''") + @"'
$trig = New-ScheduledTaskTrigger -AtStartup
$prin = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'VPSGuardWindows' -Action $act -Trigger $trig -Principal $prin -Settings $set -Force | Out-Null
Start-ScheduledTask -TaskName 'VPSGuardWindows'
");
                    }
                    else if (launchNow)
                    {
                        Process.Start(new ProcessStartInfo(nodeExe, "\"" + serverJs + "\"")
                        {
                            WorkingDirectory = installDir,
                            CreateNoWindow = true,
                            UseShellExecute = false
                        });
                    }

                    if (makeShortcut)
                    {
                        SetProgress(92, isVi ? "Đang tạo Shortcut & Uninstaller..." : "Creating Desktop shortcut & Uninstaller...");
                        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                        File.WriteAllText(Path.Combine(desktop, "VPSGUARD.url"), "[InternetShortcut]\r\nURL=http://localhost:" + port + "\r\n");

                        using (var key = Registry.LocalMachine.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\VPSGuardWindows"))
                        {
                            key.SetValue("DisplayName", "VPSGUARD — Windows VPS Monitor");
                            key.SetValue("DisplayVersion", "1.0.0");
                            key.SetValue("Publisher", "VPSGUARD");
                            key.SetValue("InstallLocation", installDir);
                            key.SetValue("UninstallString", "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"" + uninstPs + "\"");
                        }
                    }

                    SetProgress(100, isVi ? "Cài đặt hoàn tất!" : "Installation complete!");
                });

                string ip = GetLocalIPv4();
                string localUrl = "http://localhost:" + port;
                string remoteUrl = "http://" + ip + ":" + port;

                if (launchNow)
                {
                    await Task.Delay(1200);
                    try { Process.Start(new ProcessStartInfo(localUrl) { UseShellExecute = true }); } catch { }
                }

                string doneMsg = isVi
                    ? "Cài đặt thành công!\n\nTruy cập nội bộ: " + localUrl + "\nTruy cập từ xa (IP VPS): " + remoteUrl + "\n\nLần đầu mở web bạn sẽ tạo tài khoản Admin bảo mật."
                    : "Installation successful!\n\nLocal URL: " + localUrl + "\nRemote URL: " + remoteUrl + "\n\nOpen the URL to create your Admin account.";

                MessageBox.Show(this, doneMsg, "VPSGUARD", MessageBoxButtons.OK, MessageBoxIcon.Information);
                Close();
            }
            catch (Exception ex)
            {
                SetProgress(0, "Error: " + ex.Message);
                MessageBox.Show(this, ex.Message, "Setup Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                btnInstall.Enabled = true;
                btnBrowse.Enabled = true;
                txtPath.Enabled = true;
                numPort.Enabled = true;
            }
        }
    }

    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }
}
