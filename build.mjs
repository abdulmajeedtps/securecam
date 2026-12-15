#!/usr/bin/env node
// HomeCam build script: produces every output into ./release
//
//   node build.mjs doctor        check what this computer can build
//   node build.mjs check         type-check the app and run the server/driver tests
//   node build.mjs web           browser / desktop app (served by the HomeCam server)
//   node build.mjs server        ready-to-run server package (.zip) incl. the web app
//   node build.mjs android       one APK for Android phones, tablets AND Android TV / Google TV
//   node build.mjs ios           iPhone / iPad (macOS + Xcode required)
//   node build.mjs tvos          Apple TV (macOS + Xcode required)
//   node build.mjs all           check + everything this computer can build (same as ./build.sh)
//
// Add --cloud to android / ios / tvos to build on Expo's servers instead (free Expo account,
// no Android SDK or Mac needed): the finished APK / IPA download link is printed at the end.
import { spawnSync, execSync } from 'node:child_process';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(ROOT, 'app');
const SERVER = path.join(ROOT, 'server');
const OUT = path.join(ROOT, 'release');
const VERSION = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const args = process.argv.slice(2);
const cloud = args.includes('--cloud');
const target = args.find((a) => !a.startsWith('--')) || 'help';

const env = (extra = {}) => ({ ...process.env, EXPO_NO_TELEMETRY: '1', CI: '1', ...extra });

function run(cmd, cmdArgs, opts = {}) {
  console.log(`\n> ${cmd} ${cmdArgs.join(' ')}`);
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', shell: isWin, ...opts });
  if (r.status !== 0) throw new Error(`"${cmd} ${cmdArgs.join(' ')}" failed (exit ${r.status})`);
}

// Runs a package binary through npm (works on Windows, macOS, Linux and WSL, where a
// Windows "npx" on the PATH would otherwise be picked up).
const npx = (cmdArgs, opts) => run('npm', ['exec', '--yes', '--', ...cmdArgs], opts);

const has = (cmd, flag = '--version') => {
  try {
    execSync(`${cmd} ${flag}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

function androidHome() {
  const guess = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    isWin ? path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk') : null,
    isMac ? path.join(os.homedir(), 'Library', 'Android', 'sdk') : path.join(os.homedir(), 'Android', 'Sdk')];
  return guess.find((p) => p && fs.existsSync(p));
}

/** A full JDK (with javac, which Android builds need; a Java runtime alone is not enough). */
function javaHome() {
  const exe = isWin ? 'javac.exe' : 'javac';
  const ok = (p) => p && fs.existsSync(path.join(p, 'bin', exe));
  const local = path.join(os.homedir(), '.local', 'jdk');
  const guess = [process.env.JAVA_HOME,
    ...(fs.existsSync(local) ? fs.readdirSync(local).sort().reverse().map((d) => path.join(local, d)) : []),
    isMac ? '/Library/Java/JavaVirtualMachines' : null,
    path.join(os.homedir(), '.local', 'share', 'android-studio', 'jbr'), '/opt/android-studio/jbr',
    isWin ? 'C:\\Program Files\\Android\\Android Studio\\jbr' : null];
  const found = guess.find(ok);
  if (found) return found;
  try { // javac on the PATH: resolve its JDK folder
    const bin = execSync(isWin ? 'where javac' : 'command -v javac', { encoding: 'utf8', shell: true }).split(/\r?\n/)[0].trim();
    return path.dirname(path.dirname(fs.realpathSync(bin)));
  } catch {
    return undefined;
  }
}

function ensureInstalled(dir) {
  if (!fs.existsSync(path.join(dir, 'node_modules'))) run('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir });
}

function doctor() {
  const jdk = javaHome();
  const java = Boolean(jdk);
  const sdk = androidHome();
  const xcode = isMac && has('xcodebuild', '-version');
  const ok = (b) => (b ? '✓' : '✗');
  const [major] = process.versions.node.split('.').map(Number);
  console.log(`
HomeCam build check (${process.platform} ${process.arch})
  ${ok(major >= 20)} Node.js ${process.versions.node} (need 20+)
  ${ok(java)} Java JDK 17+ ${jdk || '(not found; install a JDK, e.g. Temurin 21)'}  needed for: android (local)
  ${ok(Boolean(sdk))} Android SDK ${sdk || '(not found; install Android Studio)'}
  ${ok(xcode)} Xcode                 needed for: ios, tvos (local, macOS only)

Without Java/Android SDK or a Mac, use cloud builds:  node build.mjs android --cloud
`);
  return { java, sdk, xcode };
}

// ---- targets ----------------------------------------------------------------------------

function check() {
  ensureInstalled(APP);
  run('node', [path.join('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'], { cwd: APP });
  console.log('✓ App type-check passed');
  ensureInstalled(SERVER);
  run('npm', ['test'], { cwd: SERVER });
  console.log('✓ Server and camera driver tests passed');
}

function buildWeb() {
  ensureInstalled(APP);
  fs.rmSync(path.join(APP, 'dist'), { recursive: true, force: true });
  npx(['expo', 'export', '--platform', 'web', '--output-dir', 'dist'], { cwd: APP, env: env() });
  console.log('\n✓ Web app built: app/dist (the server serves it at http://<server>:8080)');
}

// Small built-in zip writer (deflate), so no zip/tar tool is needed on any platform.
// Keeps the executable bit (start.sh) for Mac/Linux unzip.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf);
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipDir(srcParent, folderName, outFile) {
  const files = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(srcParent, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) files.push(r);
    }
  };
  walk(folderName);
  const chunks = [];
  const central = [];
  let offset = 0;
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const rel of files) {
    const full = path.join(srcParent, rel);
    const data = fs.readFileSync(full);
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const name = Buffer.from(rel.split(path.sep).join('/'), 'utf8');
    const crc = crc32(data);
    const mode = (fs.statSync(full).mode & 0o111) || rel.endsWith('.sh') ? 0o100755 : 0o100644;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE((3 << 8) | 20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10); cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE((mode << 16) >>> 0, 38); cen.writeUInt32LE(offset, 42);
    chunks.push(local, name, packed);
    central.push(cen, name);
    offset += local.length + name.length + packed.length;
  }
  const cenSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenSize, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(outFile, Buffer.concat([...chunks, ...central, end]));
}

function copy(src, dst, skip = []) {
  fs.cpSync(src, dst, {
    recursive: true,
    filter: (p) => !skip.some((s) => p.split(path.sep).includes(s)),
  });
}

function buildServer() {
  if (!fs.existsSync(path.join(APP, 'dist', 'index.html'))) buildWeb();
  const stage = path.join(OUT, '.stage');
  const name = 'HomeCam-server';
  const dir = path.join(stage, name);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  copy(SERVER, path.join(dir, 'server'), ['node_modules', 'data', 'bin', 'test']);
  copy(path.join(ROOT, 'core'), path.join(dir, 'core'));
  copy(path.join(APP, 'dist'), path.join(dir, 'app', 'dist'));
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(dir, 'README.md'));
  fs.writeFileSync(path.join(dir, 'start.bat'), [
    '@echo off', 'cd /d "%~dp0server"',
    'if not exist node_modules call npm install --omit=dev --no-audit --no-fund',
    'if not exist bin\\go2rtc.exe call npm run setup',
    'npm start', 'pause', '',
  ].join('\r\n'));
  fs.writeFileSync(path.join(dir, 'start.sh'), [
    '#!/bin/sh', 'set -e', 'cd "$(dirname "$0")/server"',
    '[ -d node_modules ] || npm install --omit=dev --no-audit --no-fund',
    '[ -x bin/go2rtc ] || npm run setup',
    'exec npm start', '',
  ].join('\n'), { mode: 0o755 });
  fs.mkdirSync(OUT, { recursive: true });
  const out = path.join(OUT, `HomeCam-server-${VERSION}.zip`);
  zipDir(stage, name, out);
  fs.rmSync(stage, { recursive: true, force: true });
  console.log(`\n✓ Server package: ${path.relative(ROOT, out)}  (unzip, then run start.bat on Windows or ./start.sh on Mac/Linux/WSL/Raspberry Pi)`);
}

function cloudBuild(profile, platform) {
  ensureInstalled(APP);
  console.log('\nCloud build on Expo servers. First time: you will be asked to log in / create a free Expo account.');
  npx(['eas-cli@latest', 'build', '--platform', platform, '--profile', profile, '--non-interactive', '--wait'], {
    cwd: APP, env: { ...env(), CI: '' },
  });
  console.log('\n✓ Cloud build finished; the download link is printed above (also at https://expo.dev).');
}

// Third-party native modules that need a small fix to build with the current Android tools.
// Applied on every build, because npm install restores the original files.
const VLC_VIEW = 'react-native-vlc-media-player/android/src/main/java/com/yuanzhou/vlc/vlcplayer/ReactVlcPlayerView.java';

function patchNativeDeps() {
  const fixes = [
    // Android Gradle Plugin 9 rejects 'proguard-android.txt' (minify is off in this module anyway).
    ['react-native-vlc-media-player/android/build.gradle', "getDefaultProguardFile('proguard-android.txt')", "getDefaultProguardFile('proguard-android-optimize.txt')"],
    // A refused RTSP login makes libVLC show a login dialog; the library ignores it, so the
    // player waits forever with the connection open. Dismiss it so the stream fails and retries.
    [VLC_VIEW, '// Handle login dialogs if needed', 'dialog.dismiss(); // HomeCam: fail instead of hanging'],
    // The library silently drops the last init/media option.
    [VLC_VIEW, 'i < options.size() - 1; i++', 'i < options.size(); i++'],
    // Players start muted before any audio exists, when getVolume() returns -1; "unmute" then
    // restored -1, so sound never came back. Only remember real volumes; unmute to 100 otherwise.
    [VLC_VIEW, 'this.preVolume = mMediaPlayer.getVolume();', 'int v = mMediaPlayer.getVolume(); if (v > 0) this.preVolume = v;'],
    [VLC_VIEW, 'mMediaPlayer.setVolume(this.preVolume);', 'mMediaPlayer.setVolume(this.preVolume > 0 ? this.preVolume : 100);'],
    // Views of closed players stay registered for app pause/resume and then touch a released
    // libVLC player ("can't get VLCObject instance"), crashing the app when it goes to the
    // background or a system dialog opens. Make those callbacks safe.
    ...['onHostPause', 'onHostResume', 'onHostDestroy'].map((m) => [VLC_VIEW, `public void ${m}() {`,
      `public void ${m}() { try { ${m}Unsafe(); } catch (Throwable t) { Log.w("HomeCam", "${m}", t); } }\n    private void ${m}Unsafe() {`]),
    // When the app goes to the background the library only pauses: the RTSP connection to every camera
    // stays open while another app is on screen (React can't remove the view until the app is visible
    // again). Close the stream instead; the player opens a fresh one when the app comes back.
    [VLC_VIEW, 'mMediaPlayer.pause();\n            // this.getHolder().setKeepScreenOn(false);',
      'stopPlayback(); // HomeCam: close the stream while in the background\n            // this.getHolder().setKeepScreenOn(false);'],
    // Every TCP connect, end and close in the app runs on a pool of only 2 threads, and a connect to an
    // address nobody uses blocks its thread for seconds. Searching the network for a camera that got a
    // new IP address then stalled every other connection (and the search itself) for minutes.
    ['react-native-tcp-socket/android/src/main/java/com/asterinet/react/tcpsocket/TcpSocketModule.java',
      'private static final int N_THREADS = 2;', 'private static final int N_THREADS = 32; // HomeCam: network search'],
  ];
  for (const [rel, from, to] of fixes) {
    const file = path.join(APP, 'node_modules', rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(from) && !text.includes(to)) {
      fs.writeFileSync(file, text.split(from).join(to));
      console.log(`  patched ${rel}`);
    }
  }
}

function buildAndroid() {
  if (cloud) return cloudBuild('apk', 'android');
  const { java, sdk } = doctor();
  if (!java || !sdk) throw new Error('Local Android build needs a Java 17+ JDK and the Android SDK (install Android Studio). Or run: node build.mjs android --cloud');
  const JAVA_HOME = javaHome();
  ensureInstalled(APP);
  patchNativeDeps();
  // EXPO_TV=1 adds the Android TV launcher + banner; the same APK still runs on phones.
  npx(['expo', 'prebuild', '--platform', 'android', '--clean', '--no-install'], { cwd: APP, env: env({ EXPO_TV: '1' }) });
  const gradle = isWin ? 'gradlew.bat' : './gradlew';
  // Only ARM builds: every phone, tablet and TV box, and a much smaller APK.
  run(gradle, ['assembleRelease', '-PreactNativeArchitectures=armeabi-v7a,arm64-v8a', '--no-daemon'], {
    cwd: path.join(APP, 'android'), env: env({ ANDROID_HOME: sdk, JAVA_HOME, PATH: `${path.join(JAVA_HOME, 'bin')}${path.delimiter}${process.env.PATH}`, EXPO_TV: '1' }),
  });
  const apk = path.join(APP, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  fs.mkdirSync(OUT, { recursive: true });
  const out = path.join(OUT, `HomeCam-${VERSION}.apk`);
  fs.copyFileSync(apk, out);
  console.log(`\n✓ APK: ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB). Install on phones and Android TV / Google TV.`);
}

function buildApple(tv) {
  if (cloud) return cloudBuild(tv ? 'tvos' : 'ios', 'ios');
  if (!isMac) throw new Error(`${tv ? 'Apple TV' : 'iPhone'} builds need a Mac with Xcode. From Windows/Linux run: node build.mjs ${tv ? 'tvos' : 'ios'} --cloud`);
  ensureInstalled(APP);
  const e = env(tv ? { EXPO_TV: '1' } : {});
  npx(['expo', 'prebuild', '--platform', 'ios', '--clean'], { cwd: APP, env: e });
  // Builds a Release app and installs it on the connected iPhone/Apple TV (or a simulator).
  // Xcode asks once for your Apple ID to sign it (a free Apple ID works for your own devices).
  npx(['expo', 'run:ios', '--configuration', 'Release', ...(args.includes('--device') ? ['--device'] : [])], { cwd: APP, env: e });
  console.log(`\n✓ ${tv ? 'Apple TV' : 'iOS'} app built and installed. For an .ipa to share, open app/ios in Xcode → Product → Archive.`);
}

function summary() {
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  const dirSize = (p) => fs.readdirSync(p, { withFileTypes: true })
    .reduce((n, e) => n + (e.isDirectory() ? dirSize(path.join(p, e.name)) : fs.statSync(path.join(p, e.name)).size), 0);
  console.log('\n════════ HomeCam build outputs ════════');
  const web = path.join(APP, 'dist');
  if (fs.existsSync(path.join(web, 'index.html'))) console.log(`  web app        app/dist  (${mb(dirSize(web))})`);
  if (fs.existsSync(OUT)) {
    for (const f of fs.readdirSync(OUT).filter((x) => !x.startsWith('.'))) console.log(`  release        release/${f}  (${mb(fs.statSync(path.join(OUT, f)).size)})`);
  }
  console.log('═══════════════════════════════════════');
}

const targets = {
  doctor,
  web: buildWeb,
  server: buildServer,
  android: buildAndroid,
  ios: () => buildApple(false),
  tvos: () => buildApple(true),
  check,
  all: () => {
    check();
    buildWeb();
    buildServer();
    const { java, sdk, xcode } = doctor();
    if (java && sdk) buildAndroid();
    else console.log('Skipping Android (no Java/Android SDK). Use: node build.mjs android --cloud');
    if (xcode) {
      buildApple(false);
      buildApple(true);
    } else console.log('Skipping iOS/tvOS (needs a Mac). Use: node build.mjs ios --cloud / tvos --cloud');
    summary();
  },
  help: () => console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')),
};

try {
  if (!targets[target]) throw new Error(`Unknown target "${target}". Run: node build.mjs help`);
  targets[target]();
} catch (e) {
  console.error(`\n✗ ${e.message}`);
  process.exit(1);
}
