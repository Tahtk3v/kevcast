// Player updates pushed from the server, the way Acronis and PDQ do it: an administrator enters an account
// once (Settings → Player updates); the server connects to each screen with that account, copies the matching
// KevCast Player installer to it and installs it. The account stays on the server (encrypted with the server's
// secret key) and is never sent to screens.
//   Windows: WinRM (PowerShell remoting), with an account in the screen's local Administrators group, e.g.
//            DOMAIN\kevcast-admin. The server drives it with PowerShell (powershell.exe on a Windows server,
//            PowerShell 7 "pwsh" on Linux). Installs the MSI, or the .exe when the player was installed with it.
//   Linux / Raspberry Pi: SSH, with a user that may use sudo (or root). Installs the .deb.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

// KevCast-Player-0.9.3-win-x64.msi, KevCast-Player-0.9.3-linux-arm64.deb, …
const NAME = /^KevCast-Player-(\d+\.\d+\.\d+)-(win|linux|mac)-(x64|amd64|arm64|x86_64)\.(msi|exe|deb|dmg|AppImage)$/;
const parseInstaller = (file) => {
  const m = NAME.exec(path.basename(file));
  if (!m) return null;
  const arch = { amd64: 'x64', x86_64: 'x64' }[m[3]] || m[3];
  return { file: path.basename(file), version: m[1], platform: { win: 'win32', linux: 'linux', mac: 'darwin' }[m[2]], arch, type: m[4] };
};
const newer = (a, b) => { // a > b for x.y.z
  const pa = String(a).split('.').map(Number); const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

// Runs a PowerShell script on the server: powershell.exe on Windows, PowerShell 7 (pwsh) elsewhere.
function runPowerShell(script, { env = {}, stdin = '' } = {}) {
  const exe = process.env.KEVCAST_POWERSHELL || (process.platform === 'win32' ? 'powershell.exe' : 'pwsh');
  return new Promise((resolve, reject) => {
    const p = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { env: { ...process.env, ...env }, windowsHide: true });
    let out = ''; let err = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    p.on('error', reject);
    const timer = setTimeout(() => p.kill(), 20 * 60000);
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    p.stdin.end(stdin);
  });
}

// Connects to the screen ($env:KC_HOST) with WinRM, checks the account, copies the installer and installs it.
// Reports with lines "KC:<what>:<detail>". The installer type follows how the player was installed.
const WINRM_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Say($what, $detail) { [Console]::Out.WriteLine('KC:' + $what + ':' + $detail) }
try {
  $pw = ConvertTo-SecureString ([Console]::In.ReadLine()) -AsPlainText -Force
  $cred = New-Object System.Management.Automation.PSCredential($env:KC_USER, $pw)
  $o = @{ ComputerName = $env:KC_HOST; Credential = $cred; Port = [int]$env:KC_PORT }
  if ($env:KC_HTTPS -eq '1') { $o.UseSSL = $true; $o.SessionOption = New-PSSessionOption -SkipCACheck -SkipCNCheck }
  $s = New-PSSession @o
} catch { Say 'connect-failed' $_.Exception.Message; exit 2 }
try {
  $probe = Invoke-Command -Session $s -ScriptBlock {
    $p = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like 'KevCast Player*' } | Select-Object -First 1
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    'admin=' + $admin + ';msi=' + [bool]($p -and $p.WindowsInstaller -eq 1)
  }
  Say 'probe' $probe
  if ($probe -match 'admin=False') { exit 3 }
  $file = $env:KC_EXE
  if (($probe -match 'msi=True' -and $env:KC_MSI) -or -not $file) { $file = $env:KC_MSI }
  $name = Split-Path $file -Leaf
  Copy-Item -Path $file -Destination ('C:\Windows\Temp\' + $name) -ToSession $s
  $result = Invoke-Command -Session $s -ArgumentList $name, ($env:KC_RESTART -eq '1') -ScriptBlock {
    param($name, $restart)
    $path = 'C:\Windows\Temp\' + $name
    Stop-Process -Name 'KevCast Player' -Force -ErrorAction SilentlyContinue
    Start-Sleep 2
    if ($name -like '*.msi') {
      $code = (Start-Process msiexec.exe -ArgumentList '/i', ('"' + $path + '"'), '/qn', '/norestart' -Wait -PassThru).ExitCode
      if ($code -eq 3010) { $code = 0 }
    } else {
      $code = (Start-Process $path -ArgumentList '/S' -Wait -PassThru).ExitCode
    }
    Remove-Item $path -Force -ErrorAction SilentlyContinue
    if ($code -ne 0) { return 'installer exit code ' + $code }
    # Installed earlier with the combined KevCast-Setup (C:\Program Files\KevCast\Player)? Then the separate Player
    # installer just put a new copy in C:\Program Files\KevCast Player: remove the old copy and its shortcuts, and
    # start the new one at sign-in for every user, as KevCast-Setup did.
    $new = Join-Path $env:ProgramFiles 'KevCast Player\KevCast Player.exe'
    $old = Join-Path $env:ProgramFiles 'KevCast\Player'
    if ((Test-Path $new) -and (Test-Path (Join-Path $old 'KevCast Player.exe'))) {
      Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue
      Remove-Item (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\KevCast\KevCast Player.lnk'), (Join-Path $env:PUBLIC 'Desktop\KevCast Player.lnk') -Force -ErrorAction SilentlyContinue
      Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' -Name 'KevCast Player' -Value ('"' + $new + '"')
    }
    if ($restart) {
      shutdown.exe /r /t 20 /c 'KevCast Player was updated; restarting' | Out-Null
    } else {
      # Start the player again in the signed-in user's session (an interactive task needs no password).
      $u = (Get-CimInstance Win32_ComputerSystem).UserName
      $exe = Join-Path $env:ProgramFiles 'KevCast Player\KevCast Player.exe'
      if ($u -and (Test-Path $exe)) {
        $pr = New-ScheduledTaskPrincipal -UserId $u -LogonType Interactive
        Register-ScheduledTask -TaskName 'KevCast Player start' -Action (New-ScheduledTaskAction -Execute $exe) -Principal $pr -Force | Out-Null
        Start-ScheduledTask -TaskName 'KevCast Player start'; Start-Sleep 5
        Unregister-ScheduledTask -TaskName 'KevCast Player start' -Confirm:$false
      }
    }
    'ok'
  }
  if ($result -ne 'ok') { Say 'install' $result; exit 5 }
  Say 'done' $name
} catch { Say 'failed' $_.Exception.Message; exit 6 }
finally { if ($s) { Remove-PSSession $s } }
`;

function createUpdates({ dataDir, db, version, userAgent, onChange, powershell = runPowerShell }) {
  const dir = path.join(dataDir, 'player-installers');
  fs.mkdirSync(dir, { recursive: true });

  // --- the account, encrypted at rest ------------------------------------------------------------------
  const keyFile = path.join(dataDir, 'secret.key');
  const key = () => crypto.createHash('sha256').update('kevcast-update-account:').update(fs.readFileSync(keyFile)).digest();
  const seal = (text) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
  };
  const open = (sealed) => {
    const [iv, tag, enc] = String(sealed).split('.').map((s) => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  };
  const settings = () => (db.data.settings.playerUpdates ||= { accounts: {}, hostKeys: {} });
  /** Accounts without passwords, for the Web Studio. */
  function publicAccounts() {
    const a = settings().accounts;
    const pub = (x, port) => ({ user: x?.user || '', port: x?.port || port, passwordSet: !!x?.password });
    return {
      windows: { ...pub(a.windows, 5985), https: !!a.windows?.https, connectBy: a.windows?.connectBy || 'name' },
      linux: pub(a.linux, 22),
    };
  }
  /** { windows?: { user, password?, port? }, linux?: … }; an empty password keeps the stored one, null clears the account. */
  function setAccounts(body) {
    const a = settings().accounts;
    for (const os of ['windows', 'linux']) {
      if (!(os in (body || {}))) continue;
      const v = body[os];
      if (!v || !String(v.user || '').trim()) { delete a[os]; continue; }
      const old = a[os] || {};
      const win = os === 'windows';
      a[os] = {
        user: String(v.user).trim().slice(0, 200),
        port: Math.max(1, Math.min(65535, Number(v.port) || (win ? (v.https ? 5986 : 5985) : 22))),
        password: v.password ? seal(v.password) : old.password || null,
        // WinRM over HTTPS (5986) or HTTP (5985, encrypted by Kerberos/NTLM anyway); reach the screen by its
        // computer name (Kerberos, in a domain) or by its IP address (needs HTTPS or TrustedHosts on the server).
        ...(win ? { https: !!v.https, connectBy: v.connectBy === 'address' ? 'address' : 'name' } : {}),
      };
    }
    db.save('settings');
    return publicAccounts();
  }
  const accountFor = (platform) => {
    const a = settings().accounts[platform === 'win32' ? 'windows' : 'linux'];
    return a && a.password ? { ...a, port: a.port || (platform === 'win32' ? 5985 : 22), password: open(a.password) } : null;
  };

  // --- installers ----------------------------------------------------------------------------------------
  function installers() {
    return fs.readdirSync(dir).map((f) => {
      const p = parseInstaller(f);
      return p && { ...p, size: fs.statSync(path.join(dir, f)).size };
    }).filter(Boolean).sort((a, b) => (newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : a.file.localeCompare(b.file)));
  }
  /** Keep an uploaded file (multer temp file) if its name is a KevCast Player installer. */
  function addUpload(tmpPath, originalName) {
    const p = parseInstaller(originalName);
    if (!p) { fs.rmSync(tmpPath, { force: true }); return null; }
    fs.renameSync(tmpPath, path.join(dir, p.file));
    return p;
  }
  function remove(file) {
    if (!parseInstaller(file)) return false;
    fs.rmSync(path.join(dir, path.basename(file)), { force: true });
    return true;
  }
  /** Download the Player installers screens can be updated with (Windows .msi/.exe, Linux .deb) from GitHub. */
  async function downloadFromGitHub(tag = 'latest', repo = 'Tahtk3v/kevcast') {
    const url = tag === 'latest' ? `https://api.github.com/repos/${repo}/releases/latest` : `https://api.github.com/repos/${repo}/releases/tags/${tag.startsWith('v') ? tag : 'v' + tag}`;
    const headers = { 'User-Agent': userAgent, Accept: 'application/vnd.github+json' };
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${tag === 'latest' ? 'the latest release' : tag}`);
    const rel = await res.json();
    const wanted = (rel.assets || []).filter((a) => { const p = parseInstaller(a.name); return p && ['msi', 'exe', 'deb'].includes(p.type); });
    if (!wanted.length) throw new Error(`Release ${rel.tag_name} has no Player installers`);
    const got = [];
    for (const a of wanted) {
      const target = path.join(dir, a.name);
      if (fs.existsSync(target) && fs.statSync(target).size === a.size) { got.push(a.name); continue; }
      const r = await fetch(a.browser_download_url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(15 * 60000) });
      if (!r.ok) throw new Error(`Downloading ${a.name} failed (${r.status})`);
      const tmp = target + '.part';
      fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
      fs.renameSync(tmp, target);
      got.push(a.name);
    }
    return { version: rel.tag_name.replace(/^v/, ''), files: got };
  }

  // --- pushing an update to a screen over SSH --------------------------------------------------------------
  /** What a screen runs: what the Player reported, else what its user agent says ("KevCastPlayer/0.9.2 (win32; NAME)"). */
  function appOf(d) {
    if (d.app && d.app.platform) return d.app;
    const m = /KevCastPlayer\/(\d+\.\d+\.\d+) \((win32|linux|darwin); ([^)]+)\)/.exec(d.userAgent || '');
    return m ? { version: m[1], platform: m[2], arch: null, hostname: m[3].trim() } : { ...(d.app || {}) };
  }
  /** Where to reach a screen: its last address (IPv4-mapped IPv6 turned into IPv4). */
  const hostOf = (d) => String(d.ip || '').replace(/^::ffff:/, '');
  /** The installer for this screen, for a version ('latest' = newest available). */
  function pick(app, wantVersion, type) {
    const list = installers().filter((i) => i.platform === app.platform && i.arch === (app.arch || 'x64') && (!type || i.type === type));
    const v = wantVersion && wantVersion !== 'latest' ? wantVersion : list[0]?.version;
    return list.filter((i) => i.version === v);
  }

  const running = new Map(); // displayId -> promise
  function setState(d, patch) {
    d.update = { ...(d.update || {}), ...patch, at: new Date().toISOString() };
    db.save('displays');
    onChange(d);
  }

  /** Update one screen. Resolves when done; the outcome is stored in d.update. */
  /** `assume`: { platform, arch } for screens whose system is unknown (chosen in the Update players dialog). */
  function updateDisplay(d, { version: wantVersion = 'latest', restart = true, assume = null, ssh = require('ssh2') } = {}) {
    if (running.has(d.id)) return running.get(d.id);
    const job = (async () => {
      const known = appOf(d);
      const app = known.platform ? { ...known, arch: known.arch || (assume?.platform === known.platform ? assume.arch : null) || 'x64' } : assume ? { ...known, ...assume } : known;
      const platform = app.platform;
      const fail = (error) => setState(d, { state: 'failed', error });
      try {
        if (!platform) return fail('This screen\'s system is unknown. In Update players, choose what to treat such screens as (e.g. Windows). Screens in a web browser can\'t be updated this way');
        if (!['win32', 'linux'].includes(platform)) return fail('Updating macOS screens from the server isn\'t supported yet');
        const account = accountFor(platform);
        if (!account) return fail(platform === 'win32' ? 'Enter the account for Windows screens under Settings → Player updates' : 'Enter the account for Linux screens under Settings → Player updates');
        const choices = pick(app, wantVersion);
        if (!choices.length) return fail(`No KevCast Player ${wantVersion === 'latest' ? '' : wantVersion + ' '}installer for ${platform === 'win32' ? 'Windows' : 'Linux'} ${app.arch} on the server`);
        const target = choices[0].version;
        if (app.version && !newer(target, app.version) && wantVersion === 'latest') return setState(d, { state: 'current', version: app.version, error: null });
        const host = platform === 'win32' && account.connectBy !== 'address' && app.hostname ? app.hostname : hostOf(d);
        if (!host) return fail('The screen\'s address is unknown');
        setState(d, { state: 'connecting', version: target, error: null });
        if (platform === 'win32') await updateWindows(host, account, choices, restart);
        else await withSsh(ssh, host, account, d, (s) => updateLinux(s, account, choices, d, restart));
        setState(d, { state: restart || platform === 'linux' ? 'restarting' : 'installed', version: target, error: null });
      } catch (e) {
        fail(e.message || String(e));
      }
    })().finally(() => running.delete(d.id));
    running.set(d.id, job);
    return job;
  }

  /** Connect, remember the screen's host key on first use and refuse a changed one. */
  function withSsh(ssh, host, account, d, work) {
    return new Promise((resolve, reject) => {
      const conn = new ssh.Client();
      const known = settings().hostKeys[d.id];
      let hostKey = null;
      let keyChanged = false;
      const done = (err) => { conn.end(); if (err) reject(err); else resolve(); };
      conn.on('ready', async () => {
        if (!known) { settings().hostKeys[d.id] = hostKey; db.save('settings'); }
        try { await work(sessionApi(conn, account)); done(); } catch (e) { done(e); }
      });
      conn.on('error', (e) => reject(new Error(
        e.level === 'client-authentication' ? `Logging in as ${account.user} failed: check the user name and password` :
        e.code === 'ECONNREFUSED' ? `No SSH server on ${host}:${account.port}. Windows: turn on OpenSSH Server; Linux: install openssh-server` :
        keyChanged ? `The screen's SSH key changed since the last update (reinstalled?). Use "Forget SSH key" on the screen if that's expected` :
        `Can't reach ${host}:${account.port} (${e.message})`)));
      conn.connect({
        host, port: account.port, username: account.user, password: account.password, readyTimeout: 20000,
        tryKeyboard: true,
        hostVerifier: (keyBuf) => {
          hostKey = crypto.createHash('sha256').update(keyBuf).digest('base64');
          if (known && known !== hostKey) { keyChanged = true; return false; }
          return true;
        },
      });
      conn.on('keyboard-interactive', (name, instr, lang, prompts, finish) => finish(prompts.map(() => account.password)));
    });
  }

  /** exec / upload helpers on a connection. */
  function sessionApi(conn, account) {
    const exec = (command, { stdin } = {}) => new Promise((resolve, reject) => {
      conn.exec(command, (err, stream) => {
        if (err) return reject(err);
        let out = ''; let errOut = '';
        stream.on('data', (b) => { out += b; });
        stream.stderr.on('data', (b) => { errOut += b; });
        stream.on('close', (code) => resolve({ code, out, err: errOut }));
        if (stdin !== undefined) stream.end(stdin); else stream.end();
      });
    });
    const upload = (local, remote) => new Promise((resolve, reject) => {
      conn.sftp((err, sftp) => {
        if (err) return reject(new Error(`File transfer (SFTP) isn't available on the screen: ${err.message}`));
        sftp.fastPut(local, remote, (e) => { sftp.end(); if (e) reject(new Error(`Uploading the installer failed: ${e.message}`)); else resolve(); });
      });
    });
    return { exec, upload, account };
  }

  // Windows: WinRM (PowerShell remoting) from the server, like PDQ. The password goes to PowerShell on stdin,
  // everything else in environment variables, so nothing secret is on a command line.
  async function updateWindows(host, account, choices, restart) {
    const file = (type) => { const c = choices.find((x) => x.type === type); return c ? path.join(dir, c.file) : ''; };
    if (!file('msi') && !file('exe')) throw new Error('No Windows installer (.msi or .exe) for this version on the server');
    let r;
    try {
      r = await powershell(WINRM_SCRIPT, {
        env: { KC_HOST: host, KC_USER: account.user, KC_PORT: String(account.port), KC_HTTPS: account.https ? '1' : '0', KC_MSI: file('msi'), KC_EXE: file('exe'), KC_RESTART: restart ? '1' : '0' },
        stdin: account.password + '\n',
      });
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error(process.platform === 'win32' ? 'PowerShell was not found on the server' : 'Updating Windows screens from a Linux server needs PowerShell 7 (pwsh) with the PSWSMan module on the server');
      throw e;
    }
    const said = {};
    for (const m of r.out.matchAll(/^KC:([a-z-]+):(.*)$/gm)) said[m[1]] = m[2].trim();
    if (r.code === 0 && said.done !== undefined) return;
    const why = said['connect-failed'] || said.failed || (r.err || r.out).trim();
    if (said['connect-failed'] !== undefined) {
      if (/access is denied|logon failure|user name or password/i.test(why)) throw new Error(`Logging in to ${host} as ${account.user} failed: check the user name and password`);
      if (/WSMan client library/i.test(why)) throw new Error('PowerShell on this Linux server has no WinRM support yet. Install it once with: pwsh -Command "Install-Module PSWSMan -Force; Install-WSMan" (as root)');
      if (/TrustedHosts/i.test(why)) throw new Error(`Windows won't connect to ${host} by IP address without HTTPS or a TrustedHosts entry on the KevCast server. Connect by computer name (in a domain), turn on HTTPS, or add the screens to TrustedHosts (see the docs)`);
      throw new Error(`Can't connect to ${host} with WinRM (port ${account.port}). Is WinRM on (Enable-PSRemoting) and the firewall open from the server? ${why.slice(0, 200)}`);
    }
    if (/admin=False/i.test(said.probe || '')) throw new Error(`${account.user} is not an administrator on this screen (a domain account in the screen's local Administrators group is easiest; a local account also needs LocalAccountTokenFilterPolicy)`);
    if (said.install) throw new Error(`Installing failed on the screen: ${said.install}`);
    throw new Error(`Updating over WinRM failed: ${why.slice(0, 300)}`);
  }

  // Linux / Raspberry Pi: the .deb with sudo (the password goes to sudo on stdin, never on the command line).
  async function updateLinux(s, account, choices, d, restart) {
    const inst = choices.find((c) => c.type === 'deb');
    if (!inst) throw new Error('No .deb installer for this version on the server');
    const asRoot = account.user === 'root';
    const sudo = (cmd) => (asRoot ? cmd : `sudo -S -p '' sh -c '${cmd}'`);
    const pass = asRoot ? undefined : account.password + '\n';
    const probe = await s.exec(sudo('dpkg -s kevcast-player >/dev/null 2>&1 && echo deb || echo other'), { stdin: pass });
    if (probe.code !== 0 || !/deb|other/.test(probe.out)) throw new Error(`${account.user} can't use sudo on this screen: ${(probe.err || probe.out).trim().slice(0, 200)}`);
    if (/other/.test(probe.out)) throw new Error('KevCast Player is not installed from the .deb on this screen (AppImage?); update it by hand');
    const remote = `/tmp/${inst.file}`;
    await s.upload(path.join(dir, inst.file), remote);
    const r = await s.exec(sudo(`(apt-get install -y ${remote} || dpkg -i ${remote}) >/tmp/kevcast-update.log 2>&1; c=$?; rm -f ${remote}; exit $c`), { stdin: pass });
    if (r.code !== 0) throw new Error('Installing the .deb failed on the screen (see /tmp/kevcast-update.log there)');
    // The player runs in the desktop session and can't be restarted from here: Linux screens always restart.
    await s.exec(sudo('nohup sh -c "sleep 5; reboot" >/dev/null 2>&1 &'), { stdin: pass });
  }

  /** Forget a screen's SSH key (after reinstalling it). */
  function forgetHostKey(id) { delete settings().hostKeys[id]; db.save('settings'); }

  return { appOf, publicAccounts, setAccounts, installers, addUpload, remove, downloadFromGitHub, updateDisplay, forgetHostKey, running, parseInstaller, newer };
}

module.exports = { createUpdates, parseInstaller, WINRM_SCRIPT, runPowerShell };
