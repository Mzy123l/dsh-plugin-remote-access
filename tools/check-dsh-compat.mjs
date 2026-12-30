// check-dsh-compat.mjs —— 用本机 DSH 0.4 自己的校验器检查插件的版本声明与 0.4 适配。
//
// 为什么要有它：dshmarket 展示「此插件支持的 DSH 版本」靠 package.json 的
// `engines.dsh`；DSH 安装/启动时用的是同一套 semver 判定（含 prerelease）。
// 这里直接 import 安装目录里的 dsh-app-boot 与 dsh-plugin-market-index，
// 用**真**校验器跑一遍，而不是在测试里另写一份近似实现。
//
// 用法：DSH_HARNESS="<DSH 安装目录>" node tools/check-dsh-compat.mjs
//       app.asar 布局需要 Electron 的 ASAR 读取能力：
//       DSH_HARNESS="<DSH 安装目录>" ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" tools/check-dsh-compat.mjs
//
// 支持两种安装形态：resources/app/dsh（解包）与 resources/app.asar/dsh（打包）。
// 普通 node 读不了 app.asar，遇到这种布局而读不到时会打印 SKIP 并以 0 退出。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const results = [];
const check = (name, ok, extra = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '   ' + extra : ''}`);

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

/** 找 DSH 运行时目录（解包或 app.asar；后者需要 Electron 运行的 ASAR 支持）。 */
function findRuntime() {
  // 只认环境变量：DSH 的安装位置因机器而异，写死路径对别人没有意义。
  const harnesses = [process.env.DSH_HARNESS].filter(Boolean);
  for (const harness of harnesses) {
    for (const relative of ['resources/app/dsh', 'resources/app.asar/dsh']) {
      const appDsh = path.join(harness, ...relative.split('/'));
      if (fs.existsSync(path.join(appDsh, 'node_modules', '@deepseek-ai', 'dsh-app-boot'))) return appDsh;
    }
  }
  return null;
}

const runtime = findRuntime();
if (runtime === null) {
  console.log('SKIP 找不到 DSH 运行时（把 DSH_HARNESS 指向安装目录；app.asar 布局请用 Electron 运行本脚本）');
  process.exit(0);
}

const appBoot = await import(pathToFileURL(path.join(runtime, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')).href);
const marketIndex = await import(pathToFileURL(path.join(runtime, 'node_modules', '@deepseek-ai', 'dsh-plugin-market-index', 'lib', 'index.js')).href);
const semver = (await import(pathToFileURL(path.join(runtime, 'node_modules', 'semver', 'index.js')).href)).default;

const runtimeVersion = appBoot.getDshRuntimeVersion();
const range = manifest.engines?.dsh;
check('package.json 声明了 engines.dsh', typeof range === 'string' && range.trim() !== '', String(range ?? '(缺失)'));
check('engines.dsh 是合法的 SemVer 范围', typeof range === 'string' && semver.validRange(range) !== null, String(range));
check(
  `engines.dsh 覆盖当前运行时 ${runtimeVersion}`,
  typeof range === 'string' && appBoot.evaluatePluginCompatibility(manifest) === undefined,
  JSON.stringify(appBoot.evaluatePluginCompatibility(manifest) ?? null),
);
check(
  'engines.dsh 覆盖将来的 0.4 稳定版',
  typeof range === 'string' && semver.satisfies('0.4.0', range, { includePrerelease: true }),
  String(range),
);
check(
  'engines.dsh 明确排除 0.3.0-rc.5 与 0.3.0（这一版只适配 0.4.0-rc.2+）',
  typeof range === 'string' &&
    !semver.satisfies('0.3.0-rc.5', range, { includePrerelease: true }) &&
    !semver.satisfies('0.3.0', range, { includePrerelease: true }),
  String(range),
);

// dshmarket 索引里 version 的 engines 字段由同一个校验器读；这里造一条最小的索引验证形状
let marketOk = false;
let marketExtra = '';
try {
  const doc = {
    format: 1,
    title: { en: 'compat check' },
    plugins: [
      {
        name: manifest.name,
        title: { en: manifest.meta?.title ?? manifest.name },
        versions: [
          {
            version: manifest.version,
            publishTimestamp: 1_760_000_000,
            source: { type: 'npm' },
            engines: { dsh: range },
          },
        ],
      },
    ],
  };
  const parsed = marketIndex.parseMarketIndex(doc, 'https://example.com/index.json');
  marketOk = parsed.plugins[0].versions[0].engines.dsh === range;
  marketExtra = JSON.stringify(parsed.plugins[0].versions[0].engines);
} catch (error) {
  marketExtra = String(error?.message ?? error);
}
check('dshmarket 索引格式接受这个版本声明', marketOk, marketExtra);

// 清单/资源的最低要求（0.3 的 plugin manager 会读这些）
check('声明了 dsh.bundle.patch', typeof manifest.dsh?.bundle?.patch === 'string', String(manifest.dsh?.bundle?.patch));
check(
  'bundle patch 文件存在',
  typeof manifest.dsh?.bundle?.patch === 'string' && fs.existsSync(path.join(root, manifest.dsh.bundle.patch)),
  String(manifest.dsh?.bundle?.patch),
);
check('声明了 web 客户端面', manifest.dsh?.client?.platform === 'web', String(manifest.dsh?.client?.platform));
check('导出了 ./client', manifest.exports?.['./client'] === './client.js', String(manifest.exports?.['./client']));
check('导出了 locale/*.json', manifest.exports?.['./locale/*.json'] !== undefined, String(manifest.exports?.['./locale/*.json']));
check('存在中文/英文展示文本', ['zh', 'en'].every((lang) => fs.existsSync(path.join(root, 'locale', `${lang}.json`))));
check('存在插件图标', fs.existsSync(path.join(root, manifest.icon ?? 'icon.svg')), String(manifest.icon));

// base 行里已经有 `id: remote-access`（@deepseek-ai/dsh-api-remote-access）。
// loader 行 id 必须全局唯一；插件行重名会让官方的 remoteAccess 服务不挂载，
// 桌面壳启动时 settings/describe 失败。这里直接拿官方 patch 对表。
const patchFile = path.join(root, manifest.dsh?.bundle?.patch ?? 'cordis.patch.yml');
const patchText = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
const pluginRow = /-\s+id:\s*([^\s#]+)\s*\n\s+name:\s*'dsh-plugin-remote-access'/.exec(patchText);
const officialIds = new Set();
for (const bundle of ['dsh-base', 'dsh-web-app']) {
  const file = path.join(runtime, 'node_modules', '@deepseek-ai', bundle, 'cordis.patch.yml');
  if (!fs.existsSync(file)) continue;
  for (const match of fs.readFileSync(file, 'utf8').matchAll(/^\s*-\s+id:\s*([^\s#]+)/gm)) officialIds.add(match[1]);
}
check('bundle patch 找得到插件行 id', pluginRow !== null, String(pluginRow?.[1] ?? '(未找到)'));
check(
  '插件行 id 不与官方行重名',
  pluginRow !== null && !officialIds.has(pluginRow[1]),
  `${String(pluginRow?.[1] ?? '?')} vs 官方 ${officialIds.has(pluginRow?.[1] ?? '') ? '有重名' : '无重名'}`,
);

// ---- DSH 0.4 适配的静态回归检查 ----
const patchActive = patchText.replace(/^#.*$/gm, '');
const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const indexCode = stripComments(indexSource);

check(
  '不再禁用自适应目录选择器 directory-picker（0.3 下会重复注册服务）',
  !/^\s*-\s+id:\s*directory-picker\s*$/m.test(patchActive),
);
check(
  '不再插入 web-app 已常驻注册的目录选择器后端/表面',
  !/directory-picker-browse|ui-directory-picker-browse/.test(patchActive),
);
check(
  'connection.trustedHosts 写入非回环保留域名，让自适应目录选择器解析为 browse',
  /id:\s*connection\b[\s\S]{0,260}trustedHosts:\s*[\r\n]+\s*-\s*['"]?dsh-remote-access\.invalid['"]?/.test(patchActive),
);
check(
  'bundle patch 不含安装校验不认的 !!js 标签',
  !/!!js\b/.test(patchActive),
);
check('不再调用 0.3 已移除的 connection.authenticatedUrl', !/authenticatedUrl/.test(indexCode));
check('通过 webserver/entry-url 取当前进程的带票入口', /\['webserver\/entry-url'\]/.test(indexCode) || indexCode.includes("'webserver/entry-url'"));
check('本插件注册的 WebServer 路由显式声明 auth: \'required\'', (indexCode.match(/auth:\s*'required'/g) ?? []).length >= 2);

// 0.4 的官方 patch 里仍然有本插件覆盖的两行（connection 的 trustedHosts、workspace-files 的分页参数）；
// 官方改名/删行时这里会先失败，而不是等到安装后才发现补丁静默不生效。
const officialRows = new Map();
for (const bundle of ['dsh-base', 'dsh-web-app']) {
  const file = path.join(runtime, 'node_modules', '@deepseek-ai', bundle, 'cordis.patch.yml');
  if (!fs.existsSync(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/^\s*-\s+id:\s*([^\s#]+)\s*\n\s+name:\s*['"]?([^'"\s#]+)['"]?/gm)) {
    officialRows.set(match[1], match[2]);
  }
}
const patchedIds = [...patchActive.matchAll(/^\s*-\s+id:\s*([^\s#]+)\s*$/gm)].map((match) => match[1]);
check(
  'bundle patch 覆盖的官方行在 0.4 官方 patch 里仍然存在（connection / workspace-files）',
  ['connection', 'workspace-files'].every((id) => patchedIds.includes(id) && officialRows.has(id)),
  patchedIds.join(', '),
);

console.log(results.join('\n'));
const failed = results.filter((line) => line.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
