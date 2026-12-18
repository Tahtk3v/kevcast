// Player updates over SSH, against a fake SSH "screen" (ssh2's own server).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const ssh2 = require('ssh2');
const { createUpdates, parseInstaller } = require('../server/updates');

const { STATUS_CODE } = ssh2.utils.sftp;

/** A fake screen: checks the password, records commands (and their stdin) and uploaded files. */
function fakeScreen({ user, password, answer, hostKey = ssh2.utils.generateKeyPairSync('ed25519').private }) {
  const seen = { commands: [], stdin: [], files: {} };
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on('error', () => {}); // a client that refuses our key hangs up
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === user && ctx.password === password ? ctx.accept() : ctx.reject(['password'])));
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('exec', (acc, rej, info) => {
        const stream = acc();
        let command = info.command;
        const enc = /-EncodedCommand (\S+)/.exec(command);
        if (enc) command = Buffer.from(enc[1], 'base64').toString('utf16le');
        seen.commands.push(command);
        let input = '';
        stream.on('data', (b) => { input += b; });
        // Answer once the client has sent all its input (it closes stdin), like a real command that reads it.
        stream.once('end', () => {
          seen.stdin.push(input);
          const { out = '', code = 0 } = answer(command) || {};
          stream.write(out);
          stream.exit(code); stream.end();
        });
      });
      session.on('sftp', (acc) => {
        const sftp = acc();
        const handles = new Map();
        let n = 0;
        sftp.on('OPEN', (id, filename) => { const h = Buffer.alloc(4); h.writeUInt32BE(++n); handles.set(n, filename); seen.files[filename] = Buffer.alloc(0); sftp.handle(id, h); });
        sftp.on('WRITE', (id, h, offset, data) => { const f = handles.get(h.readUInt32BE(0)); seen.files[f] = Buffer.concat([seen.files[f], data]); sftp.status(id, STATUS_CODE.OK); });
        sftp.on('CLOSE', (id) => sftp.status(id, STATUS_CODE.OK));
        for (const ev of ['STAT', 'LSTAT', 'FSTAT']) sftp.on(ev, (id) => sftp.attrs(id, { mode: 0o100644, size: 0, uid: 0, gid: 0, atime: 0, mtime: 0 }));
      });
    }));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

/** A stand-in for PowerShell on the server: records what it gets and answers like the WinRM script. */
function fakePowerShell(answer) {
  const calls = [];
  const run = async (script, { env, stdin }) => { calls.push({ script, env, stdin }); return answer(env); };
  return { run, calls };
}

function setup({ powershell } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kevcast-upd-'));
  fs.writeFileSync(path.join(dataDir, 'secret.key'), crypto.randomBytes(32));
  const db = { data: { settings: {}, displays: [] }, save() {} };
  const updates = createUpdates({ dataDir, db, version: '0.9.3', userAgent: 'test', onChange() {}, ...(powershell ? { powershell } : {}) });
  const inst = path.join(dataDir, 'player-installers');
  for (const f of ['KevCast-Player-0.9.3-win-x64.msi', 'KevCast-Player-0.9.3-win-x64.exe', 'KevCast-Player-0.9.3-linux-arm64.deb', 'KevCast-Player-0.9.2-linux-arm64.deb']) fs.writeFileSync(path.join(inst, f), `installer ${f}`);
  return { dataDir, db, updates };
}

test('installer names', () => {
  assert.deepStrictEqual(parseInstaller('KevCast-Player-0.9.3-linux-amd64.deb'), { file: 'KevCast-Player-0.9.3-linux-amd64.deb', version: '0.9.3', platform: 'linux', arch: 'x64', type: 'deb' });
  assert.strictEqual(parseInstaller('KevCast-Studio-0.9.3-win-x64.msi'), null, 'only the Player');
  assert.strictEqual(parseInstaller('../evil-0.9.3.msi'), null);
});

test('the account is stored encrypted and never shown', () => {
  const { db, updates } = setup();
  const pub = updates.setAccounts({ windows: { user: 'CORP\\kevcast-admin', password: 'S3cret!pw' } });
  assert.deepStrictEqual(pub.windows, { user: 'CORP\\kevcast-admin', port: 5985, passwordSet: true, https: false, connectBy: 'name' });
  assert.ok(!JSON.stringify(db.data).includes('S3cret!pw'), 'no plain password in the database');
  // An empty password keeps the stored one; null removes the account.
  assert.strictEqual(updates.setAccounts({ windows: { user: 'CORP\\other', password: '' } }).windows.passwordSet, true);
  assert.strictEqual(updates.setAccounts({ windows: null }).windows.passwordSet, false);
});

test('a Windows screen is updated over WinRM by its computer name, with the password on stdin', async () => {
  const ps = fakePowerShell(() => ({ code: 0, out: 'KC:probe:admin=True;msi=True\nKC:done:KevCast-Player-0.9.3-win-x64.msi\n', err: '' }));
  const { updates } = setup({ powershell: ps.run });
  updates.setAccounts({ windows: { user: 'CORP\\kevcast-admin', password: 'S3cret!' } });
  const d = { id: 'w1', ip: '::ffff:10.0.0.5', app: { platform: 'win32', arch: 'x64', version: '0.9.2', hostname: 'SCREEN-LOBBY' } };
  await updates.updateDisplay(d);
  assert.strictEqual(d.update.state, 'restarting', d.update.error);
  const { env, stdin, script } = ps.calls[0];
  assert.deepStrictEqual([env.KC_HOST, env.KC_USER, env.KC_PORT, env.KC_HTTPS, env.KC_RESTART], ['SCREEN-LOBBY', 'CORP\\kevcast-admin', '5985', '0', '1']);
  assert.match(env.KC_MSI, /KevCast-Player-0\.9\.3-win-x64\.msi$/);
  assert.match(env.KC_EXE, /KevCast-Player-0\.9\.3-win-x64\.exe$/);
  assert.strictEqual(stdin, 'S3cret!\n');
  assert.ok(!Object.values(env).includes('S3cret!'), 'the password is not in the environment');
  assert.match(script, /New-PSSession/);
  assert.match(script, /Copy-Item .* -ToSession \$s/);
  assert.match(script, /KevCast\\Player/, 'moves screens installed with KevCast-Setup to the separate Player');
  // By IP address over HTTPS when chosen; no restart.
  updates.setAccounts({ windows: { user: 'CORP\\kevcast-admin', password: '', https: true, connectBy: 'address' } });
  d.app.version = '0.9.2';
  await updates.updateDisplay(d, { restart: false });
  assert.deepStrictEqual([ps.calls[1].env.KC_HOST, ps.calls[1].env.KC_PORT, ps.calls[1].env.KC_HTTPS, ps.calls[1].env.KC_RESTART], ['10.0.0.5', '5986', '1', '0']);
  assert.strictEqual(ps.calls[1].stdin, 'S3cret!\n', 'the stored password is kept');
  assert.strictEqual(d.update.state, 'installed');
  // Up to date: nothing to do.
  d.app.version = '0.9.3';
  await updates.updateDisplay(d);
  assert.strictEqual(d.update.state, 'current');
  assert.strictEqual(ps.calls.length, 2);
});

test('WinRM errors are explained', async () => {
  let answer;
  const ps = fakePowerShell(() => answer);
  const { updates } = setup({ powershell: ps.run });
  updates.setAccounts({ windows: { user: 'admin', password: 'pw' } });
  const d = { id: 'w2', ip: '10.0.0.6', app: { platform: 'win32', arch: 'x64', version: '0.9.2', hostname: 'SCREEN-2' } };
  const cases = [
    ['KC:connect-failed:Connecting to remote server SCREEN-2 failed with the following error message : Access is denied.', /Logging in to SCREEN-2 as admin failed/],
    ['KC:connect-failed:The WinRM client cannot process the request ... add the destination computer to the TrustedHosts configuration setting', /TrustedHosts/],
    ['KC:connect-failed:WinRM cannot complete the operation. Verify that the specified computer name is valid', /Is WinRM on \(Enable-PSRemoting\)/],
    ['KC:connect-failed:This parameter set requires WSMan, and no supported WSMan client library was found.', /Install-Module PSWSMan/],
    ['KC:probe:admin=False;msi=True', /not an administrator/],
    ['KC:probe:admin=True;msi=True\nKC:install:installer exit code 1603', /Installing failed on the screen: installer exit code 1603/],
  ];
  for (const [out, expected] of cases) {
    answer = { code: 2, out: out + '\n', err: '' };
    await updates.updateDisplay(d);
    assert.strictEqual(d.update.state, 'failed');
    assert.match(d.update.error, expected);
  }
});

test('the WinRM script is valid PowerShell (when pwsh is available)', { skip: !process.env.KEVCAST_TEST_PWSH && 'set KEVCAST_TEST_PWSH to a pwsh binary' }, () => {
  const { WINRM_SCRIPT } = require('../server/updates');
  const file = path.join(os.tmpdir(), `kevcast-winrm-${process.pid}.ps1`);
  fs.writeFileSync(file, WINRM_SCRIPT);
  const out = require('child_process').execFileSync(process.env.KEVCAST_TEST_PWSH, ['-NoProfile', '-Command',
    `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file}',[ref]$t,[ref]$e);$e.Count`]).toString().trim();
  fs.rmSync(file);
  assert.strictEqual(out, '0');
});

test('a Linux screen is updated with sudo (password on stdin) and restarts', async () => {
  const { updates } = setup();
  const scr = await fakeScreen({ user: 'pi', password: 'raspberry!', answer: (c) => (c.includes('dpkg -s') ? { out: 'deb\n' } : {}) });
  try {
    updates.setAccounts({ linux: { user: 'pi', password: 'raspberry!', port: scr.port } });
    const d = { id: 'p1', ip: '127.0.0.1', app: { platform: 'linux', arch: 'arm64', version: '0.9.2' } };
    await updates.updateDisplay(d);
    assert.strictEqual(d.update.state, 'restarting', d.update.error);
    assert.ok(scr.seen.files['/tmp/KevCast-Player-0.9.3-linux-arm64.deb']);
    assert.ok(scr.seen.commands.every((c) => c.startsWith("sudo -S -p ''")));
    assert.ok(scr.seen.commands.every((c) => !c.includes('raspberry!')), 'the password is never on a command line');
    assert.ok(scr.seen.stdin.every((s) => s === 'raspberry!\n'));
    assert.match(scr.seen.commands[1], /apt-get install -y \/tmp\/KevCast-Player-0\.9\.3-linux-arm64\.deb/);
    assert.match(scr.seen.commands[2], /reboot/);
    // A specific version can be chosen.
    d.app.version = '0.9.3';
    await updates.updateDisplay(d, { version: '0.9.2' });
    assert.ok(scr.seen.files['/tmp/KevCast-Player-0.9.2-linux-arm64.deb']);
  } finally { scr.server.close(); }
});

test('SSH errors are explained: no account, wrong password, no sudo, changed key, unsupported screens', async () => {
  const { updates } = setup();
  let sudoOk = false;
  const scr = await fakeScreen({ user: 'pi', password: 'right', answer: (c) => (c.includes('dpkg -s') ? (sudoOk ? { out: 'deb\n' } : { code: 1, out: 'Sorry, user pi may not run sudo' }) : {}) });
  try {
    const d = { id: 'p3', ip: '127.0.0.1', app: { platform: 'linux', arch: 'arm64', version: '0.9.2' } };
    await updates.updateDisplay(d);
    assert.match(d.update.error, /account for Linux screens/);
    updates.setAccounts({ linux: { user: 'pi', password: 'wrong', port: scr.port } });
    await updates.updateDisplay(d);
    assert.match(d.update.error, /Logging in as pi failed/);
    updates.setAccounts({ linux: { user: 'pi', password: 'right', port: scr.port } });
    await updates.updateDisplay(d);
    assert.match(d.update.error, /can't use sudo/);
    sudoOk = true;
    // The screen's key is remembered; another key (another machine at that address) is refused.
    const other = await fakeScreen({ user: 'pi', password: 'right', answer: () => ({ out: 'deb\n' }) });
    try {
      updates.setAccounts({ linux: { user: 'pi', password: 'right', port: other.port } });
      await updates.updateDisplay(d);
      assert.match(d.update.error, /SSH key changed/);
      assert.strictEqual(other.seen.commands.length, 0);
      updates.forgetHostKey('p3');
      await updates.updateDisplay(d);
      assert.strictEqual(d.update.state, 'restarting', d.update.error);
    } finally { other.server.close(); }
    const mac = { id: 'm1', ip: '127.0.0.1', app: { platform: 'darwin', arch: 'arm64' } };
    await updates.updateDisplay(mac);
    assert.match(mac.update.error, /macOS/);
    const browser = { id: 'b1', ip: '127.0.0.1' };
    await updates.updateDisplay(browser);
    assert.match(browser.update.error, /system is unknown/);
  } finally { scr.server.close(); }
});

test('screens that did not report their system: the user agent, or what the administrator chooses', async () => {
  const ps = fakePowerShell(() => ({ code: 0, out: 'KC:probe:admin=True;msi=True\nKC:done:x\n', err: '' }));
  const { updates } = setup({ powershell: ps.run });
  updates.setAccounts({ windows: { user: 'CORP\\kevcast-admin', password: 'pw' } });
  // The Player app's user agent names its version, system and computer.
  const ua = { id: 'u1', ip: '10.0.0.9', userAgent: 'Mozilla/5.0 Chrome/140 KevCastPlayer/0.9.1 (win32; SCREEN-HALL)' };
  assert.deepStrictEqual(updates.appOf(ua), { version: '0.9.1', platform: 'win32', arch: null, hostname: 'SCREEN-HALL' });
  await updates.updateDisplay(ua);
  assert.strictEqual(ua.update.state, 'restarting', ua.update.error);
  assert.strictEqual(ps.calls[0].env.KC_HOST, 'SCREEN-HALL');
  // Nothing known at all: skipped unless the administrator says what it is.
  const unknown = { id: 'u2', ip: '10.0.0.10', userAgent: 'KevCastPlayer' };
  await updates.updateDisplay(unknown);
  assert.match(unknown.update.error, /system is unknown/);
  await updates.updateDisplay(unknown, { assume: { platform: 'win32', arch: 'x64' } });
  assert.strictEqual(unknown.update.state, 'restarting', unknown.update.error);
  assert.strictEqual(ps.calls[1].env.KC_HOST, '10.0.0.10', 'no computer name known: its IP address');
  // A screen that did report keeps its own system, whatever is assumed.
  const known = { id: 'u3', ip: '10.0.0.11', app: { platform: 'linux', arch: 'arm64', version: '0.9.2' } };
  await updates.updateDisplay(known, { assume: { platform: 'win32', arch: 'x64' } });
  assert.match(known.update.error, /account for Linux screens/);
});
