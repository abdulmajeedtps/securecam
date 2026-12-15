// Downloads the go2rtc streaming engine for this computer into ./bin and checks for ffmpeg.
// Usage: npm run setup
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin');
const BASE = 'https://github.com/AlexxIT/go2rtc/releases/latest/download/';

const ASSETS = {
  'win32-x64': 'go2rtc_win64.zip',
  'win32-ia32': 'go2rtc_win32.zip',
  'win32-arm64': 'go2rtc_win_arm64.zip',
  'darwin-x64': 'go2rtc_darwin_amd64.tar.gz',
  'darwin-arm64': 'go2rtc_darwin_arm64.tar.gz',
  'linux-x64': 'go2rtc_linux_amd64',
  'linux-arm64': 'go2rtc_linux_arm64',
  'linux-arm': 'go2rtc_linux_arm',
  'linux-ia32': 'go2rtc_linux_i386',
};

async function download(name, dest) {
  const r = await fetch(BASE + name);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${name}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}

function unzip(zip, dir) {
  if (process.platform === 'win32') {
    execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -Path '${zip}' -DestinationPath '${dir}'`]);
  } else {
    execFileSync('unzip', ['-o', zip, '-d', dir]);
  }
}

async function main() {
  fs.mkdirSync(BIN, { recursive: true });
  const key = `${process.platform}-${process.arch}`;
  const asset = ASSETS[key];
  if (!asset) throw new Error(`No go2rtc build for ${key}. Download it manually from https://github.com/AlexxIT/go2rtc/releases into ${BIN}`);
  const exe = path.join(BIN, process.platform === 'win32' ? 'go2rtc.exe' : 'go2rtc');

  console.log(`Downloading go2rtc (${asset})...`);
  if (asset.endsWith('.zip')) {
    const zip = path.join(BIN, asset);
    await download(asset, zip);
    unzip(zip, BIN); // contains go2rtc.exe
    fs.rmSync(zip);
  } else if (asset.endsWith('.tar.gz')) {
    const tgz = path.join(BIN, asset);
    await download(asset, tgz);
    execFileSync('tar', ['-xzf', tgz, '-C', BIN]); // contains go2rtc
    fs.rmSync(tgz);
  } else {
    await download(asset, exe);
  }
  if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
  console.log(`go2rtc saved to ${exe}`);

  let ffmpeg = false;
  for (const c of [process.env.FFMPEG_PATH, 'ffmpeg'].filter(Boolean)) {
    try { execFileSync(c, ['-version'], { stdio: 'ignore' }); ffmpeg = true; break; } catch { /* try next */ }
  }
  if (!ffmpeg) {
    try { await import('ffmpeg-static'); ffmpeg = true; } catch { /* not installed */ }
  }
  if (ffmpeg) console.log('ffmpeg found.');
  else {
    console.log('\nffmpeg not found. Install it (needed for snapshots, audio and recording):');
    console.log('  Windows:  winget install Gyan.FFmpeg     (then open a new terminal)');
    console.log('  macOS:    brew install ffmpeg');
    console.log('  Ubuntu/WSL/Raspberry Pi:  sudo apt install ffmpeg');
    console.log('  or:       npm install ffmpeg-static');
  }
  console.log('\nDone. Start the server with: npm start');
}

main().catch((e) => {
  console.error(`Setup failed: ${e.message}`);
  process.exit(1);
});
