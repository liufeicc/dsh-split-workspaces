/**
 * 画布右下「实时面板」：一排会话小卡片 + 输入区 + 回答区。
 *
 * ## 布局规则（用户定的）
 *
 *   - 顶部：**只显示活跃会话**的小卡片，固定宽度，单行横向滚动；
 *   - 哪个会话收到或产出了新内容，就自动滚过去并选中它；
 *   - 鼠标移到内容区时**停止自动跟随**（你正在读，不要被抢走）；
 *   - 下面是两大块：上面是输入（它收到了什么），下面是回答（它说了什么）；
 *   - 回答**只在完整收到后**一次性显示，不做流式半截文本。
 *
 * ## 为什么只显示活跃会话
 *
 * 空闲会话没有输入输出可看，占着位置反而让卡片条要横向滚很久。它一旦开始跑，
 * 下一次轮询就会出现在条上。
 *
 * @module @local/dsh-split-workspaces/client.graph.live
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.live.js',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const h = React.createElement;

    /** 状态轮询间隔（毫秒）。 */
    const POLL_MS = 1500;

    /** 阶段排序：正在跑的排最前，空闲的排最后。 */
    const PHASE_ORDER = { running: 0, blocked: 1, paused: 2, idle: 3, cold: 4 };

    /**
     * 从状态表里挑出要显示的会话。
     *
     * @param cards - 画布卡片 `[{ id, label }]`。
     * @param states - `{ [id]: { phase } }`。
     * @returns 活跃会话数组，保持画布顺序。
     */
    function stripCards(cards) {
      if (!Array.isArray(cards)) return [];
      /*
       * **保持画布上的顺序，不重排**。
       *
       * 重排会让"有新消息的卡片"跳到第一个位置，卡片条频繁跳动、点错位置；
       * 现在的做法是位置固定，有新消息时把视图滚到它那里（见下面的 scrollIntoView）。
       */
      return cards.slice();
    }

    /**
     * 找出这一轮里「最后发生变化」的会话。
     *
     * 用 Host 给的 `updatedAt` 比较，而不是数组顺序：同一轮可能有两个会话都有更新，
     * 应该跟随真正更晚的那个。
     *
     * @param previous - 上一次的状态表。
     * @param next - 这一次的状态表。
     * @param cards - 画布卡片。
     * @returns 会话 id；没有变化时返回空串。
     */
    function latestChange(previous, next, cards) {
      let best = '';
      let bestAt = -Infinity;
      for (const card of Array.isArray(cards) ? cards : []) {
        const before = previous === null || previous === undefined ? undefined : previous[card.key];
        const after = next === null || next === undefined ? undefined : next[card.key];
        if (after === undefined) continue;
        const beforeRevision = before === undefined ? -1 : before.revision;
        if (after.revision === beforeRevision) continue;
        const at = Number.isFinite(after.updatedAt) ? after.updatedAt : 0;
        if (at >= bestAt) {
          bestAt = at;
          best = card.key;
        }
      }
      return best;
    }

    /**
     * 把文本里"被转义过的换行"还原成真换行。
     *
     * 有些消息（尤其是目标轮次模板）在写入时把换行存成了字面量 `\n`（反斜杠 + n），
     * Markdown 渲染前如果不再转回来，整段就会显示成一长行、还带着 `\n` 字样。
     *
     * @param text - 原始文本。
     * @returns 还原后的文本。
     */
    function unescapeNewlines(text) {
      return String(text ?? '')
        .replace(/\\r\\n/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t');
    }

    /**
     * 行内 Markdown：`code`、**粗体**、*斜体*、[链接](url)。
     *
     * 只用 React 元素拼装，不碰 innerHTML —— 模型输出里出现 HTML 时会被当成普通
     * 文本转义，不会执行。
     *
     * @param text - 一段行内文本。
     * @param keyPrefix - React key 前缀。
     * @returns 节点数组。
     */
    function renderInline(text, keyPrefix) {
      const source = String(text ?? '');
      const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/g;
      const nodes = [];
      let last = 0;
      let index = 0;
      let match;
      while ((match = pattern.exec(source)) !== null) {
        if (match.index > last) nodes.push(source.slice(last, match.index));
        const token = match[0];
        const key = keyPrefix + '-' + String(index);
        if (token.startsWith('`')) {
          nodes.push(h('code', { key, className: 'dshSplitWs_mdCode' }, token.slice(1, -1)));
        } else if (token.startsWith('**')) {
          nodes.push(h('strong', { key }, renderInline(token.slice(2, -2), key)));
        } else if (token.startsWith('*')) {
          nodes.push(h('em', { key }, renderInline(token.slice(1, -1), key)));
        } else {
          const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
          if (link === null) nodes.push(token);
          else nodes.push(h('a', { key, href: link[2], target: '_blank', rel: 'noreferrer noopener' }, link[1]));
        }
        last = match.index + token.length;
        index += 1;
      }
      if (last < source.length) nodes.push(source.slice(last));
      return nodes;
    }

    /**
     * 把一段 Markdown 渲染成 React 元素。
     *
     * 只覆盖模型输出里最常见的语法：标题、段落、列表、引用、代码块、表格、分隔线，
     * 加上行内的代码/粗体/斜体/链接。不够的部分按普通文本显示，不会丢内容。
     *
     * @param text - Markdown 原文。
     * @returns 元素数组。
     */
    function renderMarkdown(text) {
      const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
      const blocks = [];
      let index = 0;
      let key = 0;
      const push = (node) => {
        blocks.push(node);
        key += 1;
      };
      while (index < lines.length) {
        const line = lines[index];
        if (/^\s*$/.test(line)) {
          index += 1;
          continue;
        }
        /* 代码块：```lang ... ``` */
        const fence = /^\s*```(.*)$/.exec(line);
        if (fence !== null) {
          const body = [];
          index += 1;
          while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
            body.push(lines[index]);
            index += 1;
          }
          index += 1;
          push(h('pre', { key: 'pre-' + String(key), className: 'dshSplitWs_mdPre' },
            h('code', { key: 'code', className: 'dshSplitWs_mdCodeBlock' }, body.join('\n'))));
          continue;
        }
        /* 表格：表头 + 分隔行 */
        if (line.includes('|') && index + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[index + 1])) {
          const splitRow = (row) => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((cell) => cell.trim());
          const head = splitRow(line);
          index += 2;
          const rows = [];
          while (index < lines.length && lines[index].includes('|') && !/^\s*$/.test(lines[index])) {
            rows.push(splitRow(lines[index]));
            index += 1;
          }
          push(h('table', { key: 'table-' + String(key), className: 'dshSplitWs_mdTable' },
            h('thead', { key: 'head' }, h('tr', { key: 'row' }, head.map((cell, cellIndex) => h('th', { key: 'h' + String(cellIndex) }, renderInline(cell, 'th' + String(cellIndex)))))),
            h('tbody', { key: 'body' }, rows.map((row, rowIndex) => h('tr', { key: 'r' + String(rowIndex) },
              row.map((cell, cellIndex) => h('td', { key: 'd' + String(cellIndex) }, renderInline(cell, 'td' + String(rowIndex) + '-' + String(cellIndex)))))))));
          continue;
        }
        /* 标题 */
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading !== null) {
          const level = Math.min(4, heading[1].length);
          push(h('h' + String(level), { key: 'h-' + String(key), className: 'dshSplitWs_mdHeading' }, renderInline(heading[2], 'h' + String(key))));
          index += 1;
          continue;
        }
        /* 分隔线 */
        if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
          push(h('hr', { key: 'hr-' + String(key), className: 'dshSplitWs_mdHr' }));
          index += 1;
          continue;
        }
        /* 引用 */
        if (/^\s*>/.test(line)) {
          const body = [];
          while (index < lines.length && /^\s*>/.test(lines[index])) {
            body.push(lines[index].replace(/^\s*>\s?/, ''));
            index += 1;
          }
          push(h('blockquote', { key: 'q-' + String(key), className: 'dshSplitWs_mdQuote' }, renderMarkdown(body.join('\n'))));
          continue;
        }
        /* 列表：连续的 - / * / + 或 1. */
        const bullet = /^\s*[-*+]\s+/.test(line);
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        if (bullet || ordered) {
          const items = [];
          while (index < lines.length && (bullet
            ? /^\s*[-*+]\s+/.test(lines[index])
            : /^\s*\d+[.)]\s+/.test(lines[index]))) {
            items.push(lines[index].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''));
            index += 1;
          }
          const listKey = 'list-' + String(key);
          push(h(ordered ? 'ol' : 'ul', { key: listKey, className: 'dshSplitWs_mdList' },
            items.map((item, itemIndex) => h('li', { key: 'i' + String(itemIndex) }, renderInline(item, listKey + '-' + String(itemIndex))))));
          continue;
        }
        /* 段落：吃到空行或下一个块级标记 */
        const paragraph = [];
        while (index < lines.length
          && !/^\s*$/.test(lines[index])
          && !/^\s*(?:```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[index])
          && !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[index])) {
          paragraph.push(lines[index]);
          index += 1;
        }
        if (paragraph.length === 0) {
          push(h('p', { key: 'p-' + String(key) }, renderInline(line, 'p' + String(key))));
          index += 1;
          continue;
        }
        push(h('p', { key: 'p-' + String(key), className: 'dshSplitWs_mdPara' }, renderInline(paragraph.join('\n'), 'p' + String(key))));
      }
      return blocks;
    }

    /**
     * 一行的阶段文字。
     *
     * @param phase - 阶段。
     * @param t - 词典函数。
     * @returns 文案。
     */
    function phaseText(phase, t) {
      if (phase === 'running') return t('graph.live.running');
      if (phase === 'blocked') return t('graph.live.blocked');
      if (phase === 'paused') return t('graph.live.paused');
      if (phase === 'cold') return t('graph.live.cold');
      return t('graph.live.idle');
    }

    /**
     * 「多久之前」的简短说法。
     *
     * @param at - 毫秒时间戳。
     * @param now - 当前时间。
     * @returns `刚刚` / `3 分钟前` / `2 小时前`；无效时间返回空串。
     */
    function agoText(at, now) {
      if (!Number.isFinite(at)) return '';
      const diff = Math.max(0, (Number.isFinite(now) ? now : Date.now()) - at);
      const minutes = Math.floor(diff / 60000);
      if (minutes < 1) return '刚刚';
      if (minutes < 60) return String(minutes) + ' 分钟前';
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return String(hours) + ' 小时前';
      return String(Math.floor(hours / 24)) + ' 天前';
    }

    /**
     * 用 StPageFlip 做一次真实的书籍翻页。
     *
     * 为什么单独建 DOM：StPageFlip 会接管容器的结构（外层 wrapper、内层 block、
     * 它自己的阴影节点），卸载时还会 `block.remove()`。直接让它操作 React 渲染的
     * 节点，React 之后会找不到节点而报错。所以这里在 host 里临时建一个 stage，
     * 把两页内容**克隆**进去交给它，结束时整块移除。
     *
     * @param props - `{ from, to, onDone, t }`；from/to 是 {label, phase, ago, input, answer}。
     * @returns 元素。
     */
    function FlipBook(props) {
      const { from, to, onDone, t } = props;
      const hostRef = useRef(null);
      const sourceARef = useRef(null);
      const sourceBRef = useRef(null);
      const doneRef = useRef(false);

      useEffect(() => {
        const host = hostRef.current;
        const PageFlip = typeof window === 'undefined' ? undefined : window.St && window.St.PageFlip;
        const pageA = sourceARef.current;
        const pageB = sourceBRef.current;
        if (!host || !pageA || !pageB || typeof PageFlip !== 'function') {
          /*
           * 库没加载（代码块顺序、缓存）时直接结束，退回普通渲染 ——
           * 不能因为翻页组件缺失把面板卡住；同时在控制台留一条线索。
           */
          console.warn('[split-workspaces] 没有可用的 StPageFlip，跳过翻页动画');
          onDone();
          return undefined;
        }
        const finish = () => {
          if (doneRef.current) return;
          doneRef.current = true;
          if (stage.parentElement !== null) stage.parentElement.removeChild(stage);
          onDone();
        };
        /* 上一轮如果没清理干净，先移除，避免多个舞台叠在一起。 */
        const stale = host.querySelector('.dshSplitWs_pfStage');
        if (stale !== null) stale.remove();
        const stage = document.createElement('div');
        stage.className = 'dshSplitWs_pfStage';
        host.appendChild(stage);
        let book;
        try {
          const rect = host.getBoundingClientRect();
          const width = Math.max(160, Math.round(rect.width));
          const height = Math.max(120, Math.round(rect.height));
          book = new PageFlip(stage, {
            width,
            height,
            /*
             * size:'fixed' + usePortrait：块宽度小于 2×页宽时会走单页模式，
             * 这正是我们要的（双页并排看起来像打开的书，不是翻一张纸）。
             */
            size: 'fixed',
            minWidth: width,
            maxWidth: width,
            minHeight: height,
            maxHeight: height,
            showCover: false,
            usePortrait: true,
            drawShadow: true,
            flippingTime: 2000,
            maxShadowOpacity: 0.45,
            useMouseEvents: false,
            showPageCorners: false,
            disableFlipByClick: true,
            mobileScrollSupport: true,
          });
          /* 克隆的是页内容本身（父层是隐藏的 source，不能把隐藏也带进去）。 */
          const pageOne = pageA.firstElementChild;
          const pageTwo = pageB.firstElementChild;
          if (pageOne === null || pageTwo === null) {
            finish();
            return undefined;
          }
          book.loadFromHTML([pageOne.cloneNode(true), pageTwo.cloneNode(true)]);
          let started = false;
          book.on('changeState', (event) => {
            if (!started) return;
            if (event !== null && event !== undefined && event.data === 'read') finish();
          });
          /* 看门狗：某些浏览器/布局下 changeState 不回调，不能一直挂着。 */
          window.setTimeout(finish, 5200);
          window.setTimeout(() => {
            started = true;
            try {
              book.flipNext('top');
            } catch {
              finish();
            }
          }, 40);
        } catch {
          finish();
        }
        return () => {
          if (doneRef.current) return;
          doneRef.current = true;
          if (stage.parentElement !== null) stage.parentElement.removeChild(stage);
        };
      }, []);

      const renderPage = (page, key) => h('div', { key, className: 'dshSplitWs_pfPage' },
        h('div', { className: 'dshSplitWs_liveHead' },
          h('span', { className: 'dshSplitWs_liveTitle' }, page.label),
          h('span', { className: 'dshSplitWs_livePhase', 'data-phase': page.phase },
            phaseText(page.phase, t) + (page.ago === '' ? '' : ' · ' + page.ago))),
        h('div', { className: 'dshSplitWs_livePane dshSplitWs_liveInput' },
          h('span', { className: 'dshSplitWs_liveLabel' }, t('graph.live.input')),
          h('div', { className: 'dshSplitWs_liveText' },
            h('div', { className: 'dshSplitWs_md' }, renderMarkdown(unescapeNewlines(page.input))))),
        h('div', { className: 'dshSplitWs_livePane dshSplitWs_liveAnswer' },
          h('span', { className: 'dshSplitWs_liveLabel' }, t('graph.live.answer')),
          h('div', { className: 'dshSplitWs_liveText' },
            h('div', { className: 'dshSplitWs_md' }, renderMarkdown(unescapeNewlines(page.answer))))));

      return h('div', { className: 'dshSplitWs_pfHost', ref: hostRef },
        h('div', { key: 'a', className: 'dshSplitWs_pfSource', ref: sourceARef }, renderPage(from, 'pa')),
        h('div', { key: 'b', className: 'dshSplitWs_pfSource', ref: sourceBRef }, renderPage(to, 'pb')));
    }

    /**
     * 实时面板。
     *
     * @param props - `{ actions, cards, t }`。
     * @returns 元素。
     */
    function GraphLive(props) {
      const { actions, cards, t } = props;
      const [states, setStates] = useState(null);
      const [selected, setSelected] = useState('');
      const [content, setContent] = useState(null);
      const [failure, setFailure] = useState('');
      /*
       * 翻页动效：切换会话时，把「上一页」的内容快照留在 turn 里，让它在纸面上翻走，
       * 新内容在下面重新挂载、淡入。460ms 后清掉快照。
       */
      const [turn, setTurn] = useState(null);
      /*
       * 翻页方向：每次自动跟随时随机选一种。
       *   forward —— 旧页从书脊翻走，露出新页；
       *   reverse —— 新页从左侧折过来展开（相当于倒放）。
       * 方向必须在切换的同一批更新里定下来，body 挂载时才能带上正确的动画类。
       */
      const [flipDir, setFlipDir] = useState('forward');
      /*
       * 合上 / 打开：合上后整块被封面盖住，轮询也停下（相当于功能关闭）；
       * 选择记在 localStorage，刷新后保持。
       */
      const [closed, setClosed] = useState(() => {
        try {
          return window.localStorage.getItem('dsh.splitWorkspaces.liveClosed') === '1';
        } catch {
          return false;
        }
      });
      /*
       * 翻页排队：一次翻页没结束前又来了新的会话更新，不能打断当前动画，
       * 先入队，等这一页翻完再依次翻下一张。
       */
      const queueRef = useRef([]);
      const runningRef = useRef(false);
      const selectedRef = useRef('');
      const startTurnRef = useRef(null);
      const finishTurnRef = useRef(null);
      /* 上一页的内容：掀起来的那张纸上要印着它，不能是一片空白。 */
      const pageRef = useRef({ label: '', phase: 'idle', ago: '', input: '', answer: '' });
      const followingRef = useRef(true);
      const statesRef = useRef(null);
      const contentRef = useRef(null);

      /**
       * 开始一次翻页：盖旧页 + 切会话在同一批更新里完成，动画结束后处理队列。
       *
       * @param target - 目标会话 id。
       */
      const startTurn = (target) => {
        if (target === '' || target === selectedRef.current) return;
        runningRef.current = true;
        const dir = Math.random() < 0.5 ? 'reverse' : 'forward';
        setFlipDir(dir);
        setTurn({ dir, ...pageRef.current });
        setSelected(target);
        selectedRef.current = target;
      };
      /*
       * 一次翻页结束（StPageFlip 或降级路径都会回调到这里）：清掉翻页层，
       * 然后接着翻队列里的下一个。
       */
      const finishTurn = () => {
        setTurn(null);
        runningRef.current = false;
        const next = queueRef.current.shift();
        if (next !== undefined) startTurnRef.current(next);
      };
      finishTurnRef.current = finishTurn;
      startTurnRef.current = startTurn;
      selectedRef.current = selected;

      const ids = useMemo(() => (Array.isArray(cards) ? cards.map((card) => card.key) : []), [cards]);

      useEffect(() => {
        try {
          window.localStorage.setItem('dsh.splitWorkspaces.liveClosed', closed ? '1' : '0');
        } catch {
          /* 隐私模式禁用存储时忽略：功能照用，只是不记忆。 */
        }
      }, [closed]);

      const toggleCover = () => setClosed((value) => !value);
      /*
       * 能力探测：入口代码块与这个代码块**可能不是同一版本**（浏览器缓存、热更新、
       * Host 没重启）。缺方法时只让这一块显示提示，不能让它抛出异常把整个棋盘打空。
       */
      const supported = typeof actions?.readCardStates === 'function'
        && typeof actions?.readSessionContent === 'function';

      /* 状态轮询：拿到后选出「最后变化」的会话并跟随。 */
      useEffect(() => {
        let alive = true;
        let timer = null;
        if (!supported || closed) return undefined;
        const pull = () => {
          void Promise.resolve(actions.readCardStates(ids))
            .then((result) => {
              if (!alive) return;
              if (result === undefined || result === null || result.ok !== true) {
                const reason = result !== undefined && result !== null && typeof result.reason === 'string' ? result.reason : '';
                setFailure(reason);
                /*
                 * 打到控制台：渲染器日志会落进 `~/.dsh-desktop/app.log`，
                 * 排查「面板没反应」时能直接看到网关返回了什么。
                 */
                console.warn('[split-workspaces] readCardStates 失败：', reason);
                return;
              }
              const next = result.value?.cards ?? {};
              const changed = latestChange(statesRef.current, next, cards);
              statesRef.current = next;
              setStates(next);
              setFailure('');
              if (changed !== '' && followingRef.current) {
                if (runningRef.current) {
                  /* 正在翻页：排队，等当前这张翻完再翻它。 */
                  if (changed !== selectedRef.current && !queueRef.current.includes(changed)) {
                    queueRef.current.push(changed);
                  }
                } else {
                  startTurnRef.current(changed);
                }
              }
            })
            .catch(() => undefined)
            .finally(() => {
              if (alive) timer = setTimeout(pull, POLL_MS);
            });
        };
        pull();
        return () => {
          alive = false;
          if (timer !== null) clearTimeout(timer);
        };
      }, [actions, ids, cards, supported, closed]);

      /* 选中的会话如果掉出活跃列表，退回第一个活跃会话。 */
      const live = stripCards(cards);
      useEffect(() => {
        if (live.length === 0) {
          setSelected('');
          return;
        }
        if (selected === '' || !live.some((card) => card.key === selected)) setSelected(live[0].key);
      }, [live, selected]);

      /* 选中会话的内容：跟着 revision 变才重新拉。 */
      const revision = selected === '' || states === null ? 0 : (states[selected]?.revision ?? 0);
      useEffect(() => {
        if (!supported || closed || selected === '') {
          setContent(null);
          return undefined;
        }
        let alive = true;
        void Promise.resolve(actions.readSessionContent(selected))
          .then((result) => {
            if (!alive) return;
            if (result !== undefined && result !== null && result.ok === true) {
              setContent(result.value?.content ?? null);
            }
          })
          .catch(() => undefined);
        return () => { alive = false; };
      }, [actions, selected, revision, supported, closed]);


      /** 鼠标进内容区就停止跟随；离开恢复。 */
      const onEnterContent = useCallback(() => { followingRef.current = false; }, []);
      const onLeaveContent = useCallback(() => { followingRef.current = true; }, []);

      const current = live.find((card) => card.key === selected);
      const inputText = content?.input?.text ?? '';
      const answerText = content?.answer?.text ?? '';
      pageRef.current = {
        label: current === undefined ? '' : current.label,
        phase: states?.[selected]?.phase ?? 'idle',
        ago: states?.[selected]?.phase === 'idle' && agoText(states?.[selected]?.updatedAt, Date.now()) !== ''
          ? agoText(states[selected].updatedAt, Date.now())
          : '',
        input: inputText,
        answer: answerText,
      };

      if (!supported) {
        return h('div', { key: 'live-unsupported', className: 'dshSplitWs_live dshSplitWs_liveIdle' },
          h('div', { key: 'notice', className: 'dshSplitWs_liveEmpty' }, t('graph.live.unavailable')));
      }

      /*
       * 没有活跃会话时，把调用方给的「最近事件」当作兜底内容显示，
       * 而不是留一块空白。
       */
      if (live.length === 0) {
        /*
         * 兜底时也要说明「为什么没有卡片」：
         *   - 接口失败 → 显示失败原因（否则用户以为面板坏了）；
         *   - 接口正常 → 说明检查了多少个会话、当前没有正在跑的。
         */
        const notice = failure !== ''
          ? failure
          : states === null
            ? t('graph.live.loading')
            : t('graph.live.idleNotice', { count: String(Array.isArray(cards) ? cards.length : 0) });
        return h('div', { key: 'live-idle', className: 'dshSplitWs_live dshSplitWs_liveIdle' },
          h('div', { key: 'notice', className: 'dshSplitWs_liveNotice' }, notice),
          h('div', { key: 'empty', className: 'dshSplitWs_liveEmpty' }, t('graph.live.empty')));
      }

      /*
       * 顶部**不再渲染页签**（用户要求先不切换），只保留自动跟随：谁有新内容就选中谁，
       * 当前是谁写在下面的标题行里。
       */
      return h('div', { className: 'dshSplitWs_live', 'data-closed': closed ? 'true' : 'false' },
        failure === '' ? null : h('div', { key: 'fail', className: 'dshSplitWs_liveError' }, failure),
        h('div', {
          key: 'body-' + selected,
          className: 'dshSplitWs_liveBody',
          ref: contentRef,
          onMouseEnter: onEnterContent,
          onMouseLeave: onLeaveContent,
        },
          h('div', { key: 'head', className: 'dshSplitWs_liveHead' },
            h('span', { key: 'name', className: 'dshSplitWs_liveTitle' }, current === undefined ? '' : current.label),
            h('span', {
              key: 'phase',
              className: 'dshSplitWs_livePhase',
              'data-phase': states?.[selected]?.phase ?? 'idle',
            }, states?.[selected]?.phase === 'idle' && agoText(states?.[selected]?.updatedAt, Date.now()) !== ''
              ? phaseText('idle', t) + ' · ' + agoText(states[selected].updatedAt, Date.now())
              : phaseText(states?.[selected]?.phase, t)),
            h('button', {
              key: 'fold',
              type: 'button',
              className: 'dshSplitWs_liveFold',
              'data-closed': closed ? 'true' : 'false',
              title: closed ? t('graph.live.open') : t('graph.live.close'),
              'aria-label': closed ? t('graph.live.open') : t('graph.live.close'),
              onClick: toggleCover,
            })),
          h('div', { key: 'input', className: 'dshSplitWs_livePane dshSplitWs_liveInput' },
            h('span', { key: 'label', className: 'dshSplitWs_liveLabel' }, t('graph.live.input')),
            h('div', { key: 'text', className: 'dshSplitWs_liveText' },
              inputText === ''
                ? h('span', { className: 'dshSplitWs_liveMuted' }, t('graph.live.noInput'))
                : h('div', { className: 'dshSplitWs_md' }, renderMarkdown(unescapeNewlines(inputText))))),
          h('div', { key: 'answer', className: 'dshSplitWs_livePane dshSplitWs_liveAnswer' },
            h('span', { key: 'label', className: 'dshSplitWs_liveLabel' }, t('graph.live.answer')),
            h('div', { key: 'text', className: 'dshSplitWs_liveText' },
              answerText === ''
                ? h('span', { className: 'dshSplitWs_liveMuted' }, t('graph.live.noAnswer'))
                : h('div', { className: 'dshSplitWs_md' }, renderMarkdown(unescapeNewlines(answerText)))))),
        /*
         * 翻走的「上一页」：盖在纸面上、绕左侧书脊向右翻起。
         */
        /*
         * 翻页：交给 StPageFlip 做真实的书籍翻页（旧页翻走、露出新页）。
         * 缺库时 FlipBook 会立刻回调 onDone，退回普通切换，不会卡住。
         */
        turn === null ? null : h(FlipBook, {
          key: 'flip',
          from: turn,
          to: {
            label: current === undefined ? '' : current.label,
            phase: states?.[selected]?.phase ?? 'idle',
            ago: '',
            input: '',
            answer: '',
          },
          onDone: finishTurn,
          t,
        }),
        /*
         * 封面：合上时从左向右铺开盖住整块；点它就能重新打开。
         */
        h('div', { key: 'cover', className: 'dshSplitWs_liveCover', 'data-closed': closed ? 'true' : 'false' },
          h('div', { key: 'leaf', className: 'dshSplitWs_liveCoverLeaf' },
            h('button', {
              key: 'open',
              type: 'button',
              className: 'dshSplitWs_liveCoverOpen',
              title: t('graph.live.open'),
              onClick: () => setClosed(false),
            },
              h('span', { key: 'title', className: 'dshSplitWs_liveCoverTitle' }, t('graph.live.coverTitle')),
              h('span', { key: 'hint', className: 'dshSplitWs_liveCoverHint' }, t('graph.live.coverHint'))))),
        closed ? null : h('div', { key: 'rings', className: 'dshSplitWs_liveRings', 'aria-hidden': 'true' }));
    }

    return { GraphLive, FlipBook, stripCards, latestChange, phaseText, agoText, renderMarkdown, unescapeNewlines, POLL_MS };
  },
});
