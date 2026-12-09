/**
 * DSH 聊天视图「轮次导航桥」补丁工具。
 *
 * ## 为什么需要
 *
 * 平铺窗格的标签栏（我们插件自己渲染）想放一排「一次问答一个方格」的导航条，
 * 但轮次数据活在平台 `dsh-client-ui-chat` 的 ChatView 里（`navigation.items()`、
 * `navigateToTurn`、按需加载）。插件拿不到这些闭包，所以给平台加一个极小的
 * 发布口：ChatView 把轮次导航数据注册到 `window.__dshTurnRailBridge`，
 * 插件订阅后自己画方格；平台自己的导航条不受影响（没有桥时行为完全不变）。
 *
 * ## 补丁做了什么
 *
 * 在 ChatView 的 return 之前插入一个 `useEffect`，把
 * `{ items, activeTurn, busyTurn, navigate, t }` 注册到全局桥，卸载时注销。
 *
 * ## 用法
 *
 * ```bash
 * node tools/dsh-turnrail-patch.mjs --check
 * node tools/dsh-turnrail-patch.mjs --apply    # 自动备份
 * node tools/dsh-turnrail-patch.mjs --revert
 * ```
 *
 * 补丁作用于客户端代码块，刷新页面即可生效；DSH 升级会覆盖，升级后重新 apply。
 *
 * @module dsh-split-workspaces/tools/dsh-turnrail-patch
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 补丁标记。 */
const MARKER = '[split-workspaces turn-rail bridge]';

/** 目标文件（相对 DSH 包目录）。 */
const RELATIVE = join('node_modules', '@deepseek-ai', 'dsh-client-ui-chat', 'lib', 'client.js');

/**
 * 找到全局安装的 DSH 包目录。
 *
 * @returns DSH 包目录绝对路径。
 */
function resolveDshPackage() {
  const fromEnv = process.env.DSH_PACKAGE_DIR;
  if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv;
  let root;
  try {
    root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('找不到 npm 全局目录；请设置 DSH_PACKAGE_DIR 指向 @deepseek-ai/dsh 目录');
  }
  return join(root, '@deepseek-ai', 'dsh');
}

/**
 * 给源码打补丁。
 *
 * @param source - 原始内容。
 * @returns 打补丁后的内容。
 */
function patchSource(source) {
  if (source.includes(MARKER)) return source;

  const anchor = 'const flowContext = (0, react.useMemo)(() => ({ motion: scroll.motion }), [scroll.motion]);';
  if (!source.includes(anchor)) throw new Error('找不到 ChatView 的 flowContext 锚点，DSH 版本可能已变化');

  const injected = `/* ${MARKER} 把轮次导航数据发布给外部宿主（平铺窗格的标签栏）；
   没有宿主时平台自己的导航条行为完全不变。 */
\t\t\t(0, react.useEffect)(() => {
\t\t\t\tconst bridge = typeof window === "undefined" ? void 0 : window.__dshTurnRailBridge;
\t\t\t\tif (bridge === void 0 || bridge === null || typeof bridge.register !== "function") return void 0;
\t\t\t\treturn bridge.register(sessionId, {
\t\t\t\t\titems: railItems,
\t\t\t\t\tactiveTurn: scroll.activeTurn,
\t\t\t\t\tbusyTurn: scroll.busyTurn,
\t\t\t\t\tnavigate: scroll.navigateToTurn,
\t\t\t\t\tt
\t\t\t\t});
\t\t\t}, [sessionId, railItems, scroll.activeTurn, scroll.busyTurn, scroll.navigateToTurn, t]);
${anchor}`;

  let patched = source.replace(anchor, injected);

  /*
   * 第二个补丁：单轮渲染。
   *
   * 平台点击未加载轮次时会把「从该轮到最新」的连续历史都取回来，界面上就会同时
   * 出现好几轮。平铺窗格只需要看到点击的那一轮，所以当桥上的 singleTurn 为真时，
   * 渲染层只放当前激活轮次的节点；数据仍按平台原逻辑加载，主对话不受影响。
   */
  const flowMarker = 'children: renderSlot("conversation.chat.flow", {';
  const singleTurnBlock = `const turnRailBridge = typeof window === "undefined" ? void 0 : window.__dshTurnRailBridge;
			const pinnedTurn = (0, react.useSyncExternalStore)(
				turnRailBridge === void 0 ? () => () => {} : turnRailBridge.subscribe,
				() => turnRailBridge?.getSelected?.(sessionId),
				() => void 0
			);
			/* 没有手动固定时，自动跟随最新的那一轮：新消息一进来就能看到。 */
			const latestTurn = order.length === 0 ? void 0 : nodeTurn(nodeStore.get(order[order.length - 1]));
			const visibleTurn = pinnedTurn !== void 0 ? pinnedTurn : latestTurn;
			const singleTurn = turnRailBridge?.isPane?.(sessionId) === true && visibleTurn !== void 0;
			/*
			 * 单轮过滤直接过滤 entries（含分组），而不是从 order 重建节点列表。
			 * 平台把「过程」折叠成 group 行；重建节点会让每一步都单独展开，
			 * 看起来就是「命令和思考变成多行」。
			 */
			const groupedStore = useConversation((snapshot) => snapshot?.views?.grouped?.("chat") ?? null);
			const singleTurnEntries = singleTurn
				? entries.filter((entry) => {
					if (entry.kind === "node") return nodeTurn(nodeStore.get(entry.key)) === visibleTurn;
					const members = groupedStore?.groupSource?.(entry.key)?.getSnapshot?.()?.members ?? [];
					return members.some((member) => nodeTurn(nodeStore.get(member.key)) === visibleTurn);
				})
				: entries;
			const flowEntries = singleTurn && singleTurnEntries.length === 0 ? entries : singleTurnEntries;
			${anchor}`;

  if (!patched.includes('entries: flowEntries,')) {
    const at = patched.indexOf(flowMarker);
    if (at === -1) throw new Error('找不到 conversation.chat.flow 渲染点，DSH 版本可能已变化');
    const head = patched.slice(0, at);
    const tail = patched.slice(at).replace('entries,', 'entries: flowEntries,');
    patched = head + tail;
    patched = patched.replace(anchor, singleTurnBlock);
  }

  return patched;
}

/**
 * 从最近备份还原。
 *
 * @param file - 目标文件。
 * @returns 使用的备份路径；没有备份时 null。
 */
function revertFromBackup(file) {
  const dir = dirname(file);
  const backups = readdirSync(dir)
    .filter((name) => name.startsWith('client.js.bak-'))
    .sort()
    .reverse();
  if (backups.length === 0) return null;
  const backup = join(dir, backups[0]);
  copyFileSync(backup, file);
  return backup;
}


/** controller 客户端块（历史窗口补丁的目标）。 */
const CONTROLLER_RELATIVE = join('node_modules', '@deepseek-ai', 'dsh-api-session-controller', 'lib', 'client.js');

/** 历史窗口补丁标记。 */
const WINDOW_MARKER = '[split-workspaces history-window]';

/**
 * 历史窗口补丁：首屏只拉最近几轮。
 *
 * 平台首次打开会话时按「至少 50 条消息 + 2 轮」拉一页，短消息会话会带出很多轮。
 * 改成「至少 10 条消息 + 3 轮」；其余历史仍可用轮次方框按需加载。
 *
 * @param source - 原始内容。
 * @returns 打补丁后的内容。
 */
function patchControllerSource(source) {
  if (source.includes(WINDOW_MARKER)) return source;
  const anchor = 'const HISTORY_PAGE_OPTIONS = {\n\t\t\tmaxMessages: 500,\n\t\t\tturnWindow: {\n\t\t\t\tminMessages: 50,\n\t\t\t\tminTurns: 2\n\t\t\t}\n\t\t};';
  if (!source.includes(anchor)) throw new Error('找不到 HISTORY_PAGE_OPTIONS，DSH 版本可能已变化');
  const replaced = anchor
    .replace('minMessages: 50', 'minMessages: 10')
    .replace('minTurns: 2', 'minTurns: 3');
  return source.replace(anchor, `/* ${WINDOW_MARKER} 首屏只拉最近几轮 */\n\t\t${replaced}`);
}

/**
 * 历史窗口补丁的还原：只认带 window 标记的备份。
 *
 * @param file - controller 目标文件。
 * @returns 使用的备份路径；没有时 null。
 */
function revertController(file) {
  const dir = dirname(file);
  const backups = readdirSync(dir)
    .filter((name) => name.startsWith('client.js.win-bak-'))
    .sort()
    .reverse();
  if (backups.length === 0) return null;
  const backup = join(dir, backups[0]);
  copyFileSync(backup, file);
  return backup;
}

/** 命令行入口。 */
function main() {
  const mode = process.argv[2] ?? '--check';
  const dshDir = resolveDshPackage();
  const file = join(dshDir, RELATIVE);
  if (!existsSync(file)) throw new Error('找不到目标文件：' + file);
  const source = readFileSync(file, 'utf8');
  const patched = source.includes(MARKER);

  if (mode === '--check') {
    console.log(JSON.stringify({ file, patched }, null, 2));
    return;
  }
  if (mode === '--revert') {
    const backup = revertFromBackup(file);
    console.log(backup === null ? '没有骨架补丁备份可还原' : '桥补丁已还原自 ' + backup);
    const controller = join(dshDir, CONTROLLER_RELATIVE);
    if (existsSync(controller)) {
      const windowBackup = revertController(controller);
      console.log(windowBackup === null ? '没有历史窗口补丁备份' : '历史窗口补丁已还原自 ' + windowBackup);
    }
    return;
  }
  if (mode !== '--apply') throw new Error('用法：--check | --apply | --revert');
  if (patched) {
    console.log('已经打过补丁，无需重复处理');
    return;
  }
  const backup = file + '.bak-' + new Date().toISOString().replace(/[:.]/gu, '-');
  copyFileSync(file, backup);
  writeFileSync(file, patchSource(source), 'utf8');
  console.log('已打补丁，备份在 ' + backup);

  /* 历史窗口补丁：作用于另一个包，打失败不影响上面的桥补丁。 */
  const controller = join(dshDir, CONTROLLER_RELATIVE);
  if (existsSync(controller)) {
    const controllerSource = readFileSync(controller, 'utf8');
    if (!controllerSource.includes(WINDOW_MARKER)) {
      const controllerBackup = controller + '.win-bak-' + new Date().toISOString().replace(/[:.]/gu, '-');
      copyFileSync(controller, controllerBackup);
      writeFileSync(controller, patchControllerSource(controllerSource), 'utf8');
      console.log('历史窗口补丁已打，备份在 ' + controllerBackup);
    } else {
      console.log('历史窗口补丁已存在');
    }
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();

export { patchControllerSource, patchSource, resolveDshPackage };
