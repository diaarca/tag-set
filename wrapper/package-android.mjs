import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildInterface, run } from './packaging.mjs';

const [sdk, mode] = process.argv.slice(2);
if (!sdk || (mode !== undefined && mode !== '--release'))
  throw new Error('Usage: nix run .#android -- [--release]');

const release = mode === '--release';
const { version } = await buildInterface();
const [major, minor, patch] = version.split('.').map(Number);
const versionCode = major * 1_000_000 + minor * 1_000 + patch;
if (
  minor > 999 ||
  patch > 999 ||
  versionCode < 1 ||
  versionCode > 2_100_000_000
)
  throw new Error(
    'The package version cannot be represented as an Android version code.',
  );

const dist = resolve('dist/releases');
const tools = join(sdk, 'build-tools/36.0.0');
const platform = join(sdk, 'platforms/android-36/android.jar');
const minSdk = '26';
const output = join(
  dist,
  `TagSet-${version}-android${release ? '' : '-preview'}.apk`,
);
await mkdir(dist, { recursive: true });

async function signing() {
  if (release) {
    const { ANDROID_KEYSTORE, ANDROID_KEYSTORE_PASSWORD } = process.env;
    if (!ANDROID_KEYSTORE || !ANDROID_KEYSTORE_PASSWORD)
      throw new Error(
        'Set ANDROID_KEYSTORE and ANDROID_KEYSTORE_PASSWORD to sign the release.',
      );
    return { key: ANDROID_KEYSTORE, password: ANDROID_KEYSTORE_PASSWORD };
  }

  const dir = resolve('dist/android-preview-signing');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const key = join(dir, 'tagset.p12');
  const passwordFile = join(dir, 'password');
  try {
    await writeFile(passwordFile, randomBytes(24).toString('hex'), {
      mode: 0o600,
      flag: 'wx',
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const password = await readFile(passwordFile, 'utf8');
  if (!existsSync(key))
    run(
      'keytool',
      [
        '-genkeypair',
        '-keystore',
        key,
        '-storetype',
        'PKCS12',
        '-alias',
        'tagset',
        '-dname',
        'CN=TagSet Local Preview',
        '-keyalg',
        'RSA',
        '-keysize',
        '3072',
        '-validity',
        '10000',
        '-storepass:env',
        'ANDROID_KEYSTORE_PASSWORD',
      ],
      { env: { ...process.env, ANDROID_KEYSTORE_PASSWORD: password } },
    );
  return { key, password };
}

const stage = await mkdtemp(join(dist, '.android-'));
try {
  const assets = join(stage, 'assets');
  const classes = join(stage, 'classes');
  const icon = join(stage, 'res/drawable-nodpi/tagset.png');
  await mkdir(classes);
  await mkdir(join(stage, 'res/drawable-nodpi'), { recursive: true });
  await cp('wrapper/bundle', assets, { recursive: true });
  await cp('wrapper/bundle/icon.png', icon);
  await cp('wrapper/player-bridge.js', join(assets, 'player-bridge.js'));
  await cp('android/host.js', join(assets, 'host.js'));
  const html = await readFile(join(assets, 'index.html'), 'utf8');
  await writeFile(
    join(assets, 'index.html'),
    html.replace(
      '<script defer src="app.js">',
      '<script defer src="host.js"></script><script defer src="app.js">',
    ),
  );
  run(join(tools, 'aapt2'), [
    'compile',
    '-o',
    join(stage, 'resources.zip'),
    icon,
  ]);
  const unsigned = join(stage, 'unsigned.apk');
  run(join(tools, 'aapt2'), [
    'link',
    '-o',
    unsigned,
    '-I',
    platform,
    '--manifest',
    'android/AndroidManifest.xml',
    '--min-sdk-version',
    minSdk,
    '--target-sdk-version',
    '36',
    '--version-name',
    version,
    '--version-code',
    String(versionCode),
    ...(!release
      ? ['--rename-manifest-package', 'dev.diaarca.tagset.preview']
      : []),
    '-A',
    assets,
    join(stage, 'resources.zip'),
  ]);
  run('javac', [
    '--release',
    '17',
    '-classpath',
    platform,
    '-d',
    classes,
    'android/TagSetActivity.java',
    'android/YouTubeMusic.java',
  ]);
  const bytecode = join(stage, 'classes.jar');
  run('jar', ['cf', bytecode, '-C', classes, '.']);
  const dex = join(stage, 'classes.dex');
  run(join(tools, 'd8'), [
    '--lib',
    platform,
    '--min-api',
    minSdk,
    '--output',
    stage,
    bytecode,
  ]);
  run('zip', ['-j', unsigned, dex]);
  const aligned = join(stage, 'aligned.apk');
  run(join(tools, 'zipalign'), ['-f', '4', unsigned, aligned]);
  const signed = join(stage, 'signed.apk');
  const { key, password } = await signing();
  run(
    join(tools, 'apksigner'),
    [
      'sign',
      '--ks',
      key,
      '--ks-key-alias',
      'tagset',
      '--ks-pass',
      'env:ANDROID_KEYSTORE_PASSWORD',
      '--out',
      signed,
      aligned,
    ],
    { env: { ...process.env, ANDROID_KEYSTORE_PASSWORD: password } },
  );
  run(join(tools, 'apksigner'), ['verify', '--verbose', signed]);
  await rename(signed, output);
  console.log(output);
} finally {
  await rm(stage, { recursive: true, force: true });
}
