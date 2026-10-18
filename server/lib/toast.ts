import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { POWERSHELL, windowsPowerShellEnv } from './exec.ts';
import { log } from './log.ts';

// A Windows desktop notification (toast) through Windows PowerShell's own toast support. The
// text travels in environment variables, never inside the script, so it can't change what runs.
// Used when the tray app isn't there to show the notification itself.

// Windows PowerShell's registered application id: the one id every Windows machine has that
// is allowed to show toasts without installing anything.
const POWERSHELL_AUMID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
  $title = [Security.SecurityElement]::Escape($env:ABM_TOAST_TITLE)
  $body = [Security.SecurityElement]::Escape($env:ABM_TOAST_BODY)
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$title</text><text>$body</text></binding></visual></toast>")
  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:ABM_TOAST_AUMID).Show($toast)
} catch {
  exit 1
}
`;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Shows a desktop notification on this PC. Resolves to whether Windows accepted it. */
export function desktopToast(title: string, body: string): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], {
      cwd: homedir(),
      env: windowsPowerShellEnv({
        ABM_TOAST_TITLE: clip(title, 120),
        ABM_TOAST_BODY: clip(body, 300),
        ABM_TOAST_AUMID: process.env.ABM_TOAST_AUMID || POWERSHELL_AUMID,
      }),
      windowsHide: true,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => child.kill(), 15000);
    child.on('error', (err) => {
      clearTimeout(timer);
      log.warn(`desktop notification failed: ${err.message}`);
      resolve(false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}
