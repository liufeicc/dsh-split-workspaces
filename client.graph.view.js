/**
 * 任务分派画布的整块板：卡片、箭头、拖拽连线、右侧栏。
 *
 * 图标、选择器、弹层、右栏尺寸、边几何分别拆在独立块，由入口组装成
 * `{ icons, picker, dialogs, railState, geometry }` 注入到 `props`。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.view.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.view.js',
  factory(require) {
    const React = require('react');
    const { memo, useCallback, useEffect, useMemo, useRef, useState } = React;
    const h = React.createElement;
    /**
     * 设计模式的整块画布。
     *
     * @param props.cards - 卡片数组 `[{ key, label, workspaceTitle, running, inPane }]`，
     *   `key` 就是会话 id（由调用方按「当前铺开的工作区里的真实会话」算好）。
     * @param props.edges - 边数组，两端都是会话 id。
     * @param props.layout - `{ items, width, height }`（由调用方用模型算好，避免这里再依赖模型块）。
     * @param props.graph - 模型块（只用 `validateEdge` 与 `sameBindings` 之外的纯函数）。
     * @param props.actions - `{ addEdge, removeEdge, setNote, openPane }`。
     * @param props.t - 翻译函数。
     * @param props.css - class 名表。
     * @param props.cx - class 拼接工具。
     * @param props.degraded - 绑定服务没就绪时为真，画布顶部给一行说明。
     */
    const GraphBoard = memo(function GraphBoard(props) {
      const rail = props.rail;
      const { cards: cardList, states, edges, layout, graph, actions, pickerGroups, t, css, cx, degraded, diagnostic, videoViewerAvailable, onOpenVideoViewer, imageEditorAvailable, onOpenImageEditor, icons, picker, dialogs, railState, geometry } = props;
      // 右侧栏尺寸/折叠与边几何由入口分别装载后注入；两者都是纯工具或局部偏好。
      const { railCollapsed, setRailCollapsed, railWidth, railResizing, beginRailResize } = railState.useRailResize();
      const { renderRailFrame } = railState;
      const { edgeGeometry } = geometry;
      /*
       * 图标、选择器、弹层由入口组装后注入（三个子块不能互相 require）。
       * 这里一次性解构成具名符号，下面几百行渲染代码就不必到处写 `icons.xxx`。
       */
      const { accentFor, agentGlyph, stateBadges, renameIcon, workNoteIcon, SESSION_DRAG_MIME } = icons;
      const { GraphPicker } = picker;
      const { GraphRenameDialog, GraphWorkNoteDialog } = dialogs;
      const canvasRef = useRef(null);
      /**
       * 真正负责滚动的容器（`graphScroll`，`overflow:auto`）。
       *
       * 不能拿 `canvasRef` 代替：它指向里面的 `graphCanvas` 内容层，那一层的
       * `scrollTop` 永远是 0。自动滚动必须改这个容器的 `scrollLeft` / `scrollTop`。
       */
      const scrollRef = useRef(null);
      /** 正在拉的那条线：`{ from, x, y }`，`x` / `y` 是画布坐标。 */
      const [drag, setDrag] = useState(null);
      /**
       * 拖拽期间的原始指针位置（视口坐标）。自动滚动循环每帧都要用它算速度，
       * 所以不能只存在 state 里 —— state 是画布坐标，且更新是异步的。
       */
      const pointerRef = useRef({ x: 0, y: 0, valid: false });
      /**
       * 与 `drag` 同步的引用。自动滚动每帧都要读最新端点，不能依赖 effect 闭包里
       * 捕获的旧 `drag`；`onUp` 也从这里拿起点，避免 effect 因每次 pointermove
       * 重建监听（那会让 rAF 反复取消/重启）。
       */
      const dragRef = useRef(null);
      /** 自动滚动循环的 rAF id；拖拽结束/取消时停掉。 */
      const autoScrollRef = useRef(null);
      /** 上一次被拒绝的原因码；下一次成功连边或换手势时清掉。 */
      const [rejectCode, setRejectCode] = useState(null);
      /** 正在编辑说明的那条边 `{ from, to }`；null 表示没有在编辑。 */
      const [editing, setEditing] = useState(null);
      /**
       * 正在改名的目标 `{ sessionId, title }`；null 表示弹层关着。
       *
       * 卡片与左侧选择器共用这一份状态：两处点铅笔打开的是同一个弹层，
       * 输入、校验与错误提示只有一套。
       */
      const [renameTarget, setRenameTarget] = useState(null);
      /**
       * 工作说明弹层的目标：`{ sessionId, title }`。
       *
       * 与改名弹层分开：一个是改显示名，一个是写长期规则；两者可以同时存在，
       * 但同一时刻只打开一个。
       */
      const [workNoteTarget, setWorkNoteTarget] = useState(null);
      const openWorkNote = useCallback((sessionId, title) => {
        if (typeof sessionId !== 'string' || sessionId === '') return;
        setEditing(null);
        setRejectCode(null);
        setWorkNoteTarget({ sessionId, title: typeof title === 'string' && title !== '' ? title : sessionId });
      }, []);
      const closeWorkNote = useCallback(() => setWorkNoteTarget(null), []);
      const openRename = useCallback((sessionId, title) => {
        if (typeof sessionId !== 'string' || sessionId === '') return;
        setEditing(null);
        setRejectCode(null);
        setRenameTarget({
          sessionId,
          title: typeof title === 'string' ? title : '',
        });
      }, []);
      const closeRename = useCallback(() => setRenameTarget(null), []);
      /** 当前部署/宿主是否支持改名；不支持时整块图标不渲染，而不是留一个点了没反应的按钮。 */
      const canRename = typeof actions.renameSession === 'function';
      /** 编辑中的说明草稿。 */
      const [draft, setDraft] = useState('');
      /** 左侧会话正被拖到画布上方；用来给画布加一圈高亮。 */
      const [dropActive, setDropActive] = useState(false);
      /** 左侧「会话节点」栏是否收起；收起后画布占满，左上角保留一个展开按钮。 */
      const [pickerCollapsed, setPickerCollapsed] = useState(false);
      const itemsByKey = useMemo(() => {
        const index = new Map();
        for (const item of layout.items) index.set(item.key, item);
        return index;
      }, [layout]);
      /** 画布坐标：把视口坐标减去内容层在视口里的位置，再补上滚动容器的偏移。 */
      const toCanvas = useCallback((event) => {
        const canvas = canvasRef.current;
        if (canvas === null) return { x: 0, y: 0 };
        const scroll = scrollRef.current;
        const rect = canvas.getBoundingClientRect();
        return {
          x: event.clientX - rect.left + (scroll === null ? 0 : scroll.scrollLeft),
          y: event.clientY - rect.top + (scroll === null ? 0 : scroll.scrollTop),
        };
      }, []);
      const onPortDown = useCallback((event, paneKey) => {
        event.preventDefault();
        event.stopPropagation();
        setRejectCode(null);
        const point = toCanvas(event);
        pointerRef.current = { x: event.clientX, y: event.clientY, valid: true };
        dragRef.current = { from: paneKey, x: point.x, y: point.y };
        setDrag(dragRef.current);
      }, [toCanvas]);

      /*
       * 从左侧选择器拖会话到画布。
       *
       * 只接受本选择器写的私有 MIME（外加 text/plain 兜底），不接任何一段外部文本：
       * 画布上出现的每一张卡片都必须对应一个真实会话 id，否则布局里查不到它，
       * 用户会看到一张拖不动的空卡。
       */
      const onDragOver = useCallback((event) => {
        const types = event.dataTransfer === undefined || event.dataTransfer === null
          ? []
          : Array.from(event.dataTransfer.types ?? []);
        if (!types.includes(SESSION_DRAG_MIME) && !types.includes('text/plain')) return;
        event.preventDefault();
        if (event.dataTransfer !== undefined && event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy';
        setDropActive(true);
      }, []);
      const onDragLeave = useCallback((event) => {
        // 在画布内部的子元素之间移动也会触发 dragleave，不能因此把高亮撤掉。
        if (event.relatedTarget !== null && event.relatedTarget !== undefined && event.currentTarget.contains(event.relatedTarget)) return;
        setDropActive(false);
      }, []);
      const onDrop = useCallback((event) => {
        event.preventDefault();
        setDropActive(false);
        const transfer = event.dataTransfer;
        if (transfer === undefined || transfer === null) return;
        const id = transfer.getData(SESSION_DRAG_MIME) || transfer.getData('text/plain');
        if (typeof id !== 'string' || id === '') return;
        actions.stageSession(id);
      }, [actions]);

      /*
       * 拖动期间的监听挂在 window 上，而不是画布节点上：指针一旦移出画布（用户往往
       * 正是拖到边缘那张卡片上），画布自己就收不到 move / up 了，拖动会卡在半路。
       */
      /** 是否正在拉线；用它做 effect 依赖，避免每次 pointermove 都重挂监听。 */
      const dragging = drag !== null;
      useEffect(() => {
        if (!dragging) return undefined;
        const onMove = (event) => {
          pointerRef.current = { x: event.clientX, y: event.clientY, valid: true };
          const point = toCanvas(event);
          if (dragRef.current === null) return;
          dragRef.current = { ...dragRef.current, x: point.x, y: point.y };
          setDrag(dragRef.current);
        };
        const finish = (event) => {
          const current = dragRef.current;
          dragRef.current = null;
          pointerRef.current = { ...pointerRef.current, valid: false };
          setDrag(null);
          if (current === null) return;
          /*
           * 判定整个交给模型里的纯函数（`resolveDrop`）：命中哪张卡片、这条边能不能加，
           * 两个问题的答案都只取决于数据，因此可以在离线测试里逐条喂。视图这边只负责
           * 把指针换算成画布坐标。
           */
          const resolved = graph.resolveDrop(edges, layout, current.from, toCanvas(event));
          if (resolved.over === null) return;
          if (resolved.verdict.ok === true) {
            setRejectCode(null);
            actions.addEdge(current.from, resolved.over);
            return;
          }
          setRejectCode(resolved.verdict.code);
        };
        const onUp = (event) => finish(event);
        const onCancel = () => {
          dragRef.current = null;
          pointerRef.current = { ...pointerRef.current, valid: false };
          setDrag(null);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        /*
         * 拖到画布边缘时自动滚动。
         *
         * 为什么不在 `onMove` 里做：指针停在边缘不动时不会再触发 pointermove，
         * 而用户恰恰需要「停住、让画布继续滚」。所以用一个 rAF 循环，每帧按
         * 指针与视口的距离算速度；滚动后同步更新连线端点，线会跟着卡片走。
         */
        const tick = () => {
          const scroll = scrollRef.current;
          const canvas = canvasRef.current;
          const pointer = pointerRef.current;
          if (scroll !== null && canvas !== null && pointer.valid) {
            /*
             * 边缘检测用**滚动容器的视口矩形**（用户看到的那块区域）；
             * 坐标换算再用内容层矩形（它带 padding，且会随滚动移动）。
             */
            const viewport = scroll.getBoundingClientRect();
            const velocity = typeof graph.edgeScrollVelocity === 'function'
              ? graph.edgeScrollVelocity(viewport, { x: pointer.x, y: pointer.y })
              : { dx: 0, dy: 0 };
            if (velocity.dx !== 0 || velocity.dy !== 0) {
              const beforeX = scroll.scrollLeft;
              const beforeY = scroll.scrollTop;
              scroll.scrollLeft += velocity.dx;
              scroll.scrollTop += velocity.dy;
              /*
               * 滚到顶/底时 scrollTop 不再变化，此时不能更新端点：
               * 否则线会在视觉上「追着指针跑」，但卡片其实没动。
               */
              if (scroll.scrollLeft !== beforeX || scroll.scrollTop !== beforeY) {
                const current = dragRef.current;
                if (current !== null) {
                  const canvasRect = canvas.getBoundingClientRect();
                  const next = {
                    ...current,
                    x: pointer.x - canvasRect.left + scroll.scrollLeft,
                    y: pointer.y - canvasRect.top + scroll.scrollTop,
                  };
                  dragRef.current = next;
                  setDrag(next);
                }
              }
            }
          }
          autoScrollRef.current = requestAnimationFrame(tick);
        };
        if (typeof requestAnimationFrame === 'function') {
          autoScrollRef.current = requestAnimationFrame(tick);
        }
        return () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          if (autoScrollRef.current !== null) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(autoScrollRef.current);
            autoScrollRef.current = null;
          }
        };
      }, [dragging, toCanvas, layout, edges, graph, actions]);

      /** 打开某条边的说明编辑器，草稿从这条边现有的说明起头。 */
      const openEditor = (edge) => {
        setRejectCode(null);
        setEditing({ from: edge.from, to: edge.to });
        setDraft(typeof edge.note === 'string' ? edge.note : '');
      };
      const saveNote = () => {
        if (editing === null) return;
        actions.setNote(editing.from, editing.to, draft);
        setEditing(null);
      };
      const removeEditing = () => {
        if (editing === null) return;
        actions.removeEdge(editing.from, editing.to);
        setEditing(null);
      };

      const rejectText = rejectCode === null ? null : (
        rejectCode === 'cycle' ? t('graph.rejectCycle')
          : rejectCode === 'has-parent' ? t('graph.rejectHasParent')
            : rejectCode === 'duplicate' ? t('graph.rejectDuplicate')
              : t('graph.rejectGeneric')
      );
      const cards = cardList.map((card) => {
        const item = itemsByKey.get(card.key);
        if (item === undefined) return null;
        /*
         * 未命名会话不给改名；未命名员工可以（先起名再连到画布）。
         * 能不能改由视图层的 `renameable` 决定，这里只负责不给入口 ——
         * 判断只在**一处**，卡片与左侧列表用的是同一份数据。
         */
        const canRenameCard = canRename && card.renameable !== false;
        /** 工作说明只依赖 Host 的读写方法；老 Host 没挂上时按钮不出现。 */
        const canWorkNoteCard = typeof actions.readWorkNote === 'function'
          && typeof actions.saveWorkNote === 'function'
          && typeof actions.clearWorkNote === 'function';
        /*
         * 「待连线」以布局结果为准，而不是看 staged 集合：会话连上箭头之后仍会留在
         * 集合里（删掉箭头要能回到待连线），但布局已经把它当成树节点，卡片就不该
         * 再显示虚线边框和移除按钮。
         */
        const isStaged = item.staged === true;
        /** 这张卡片右上角有没有动作按钮；有的话正文要给按钮让出一列，标题不会被压住。 */
        const hasActions = canRenameCard
          || canWorkNoteCard
          || isStaged
          || (card.target === true && typeof actions.deleteSession === 'function');
        const label = card.label === undefined || card.label === '' ? t('pane.untitled') : card.label;
        const badges = stateBadges(states === undefined || states === null ? undefined : states[card.key], t);
        return h('div', {
          key: card.key,
          className: css.graphCard,
          style: {
            left: item.x + 'px',
            top: item.y + 'px',
            width: item.w + 'px',
            height: item.h + 'px',
            // 同一个工作区同一色；顶层光条、悬停边框和出线端口都跟着它走。
            '--card-accent': accentFor(card.workspaceKey === undefined || card.workspaceKey === '' ? card.key : card.workspaceKey),
          },
          'data-session': card.key,
          'data-running': card.running === true ? 'true' : 'false',
          'data-staged': isStaged ? 'true' : 'false',
          // data-workspace：卡片所属工作区 key（未归属工作区为空串），拖动排序按它把待连线卡片归组。
          'data-actions': hasActions ? 'true' : undefined, 'data-workspace': card.workspaceKey === undefined ? '' : card.workspaceKey,
          /*
           * 点卡片 = 打开这张卡片对应会话的浮动窗格（输入、切会话都照旧）。
           * 不再切回平铺：任务分派里点开一段对话看细节，不该把画布本身关掉。
           */
          onClick: () => actions.openFloating(card.key),
          title: isStaged ? t('graph.stagedHint') : t('graph.openFloatingHint'),
        },
          /*
           * 卡片左侧的小人与右侧内容分成两块：小人块固定在最左边，用一条竖线
           * 与内容隔开。竖线只占视觉宽度，不参与点击（agent 整块 pointer-events:none）。
           */
          h('div', { key: 'agent', className: css.graphCardAgent }, agentGlyph(css)),
          h('div', { key: 'body', className: css.graphCardBody },
            h('div', { key: 'ws', className: css.graphCardWorkspace }, card.workspaceTitle),
            h('div', { key: 'title', className: css.graphCardTitle }, label),
            h('div', { key: 'meta', className: css.graphCardMeta },
              card.running === true
                ? h('span', { key: 'dot', className: css.graphCardRunning }, t('pane.running'))
                : null,
              badges.map((badge) => h('span', {
                key: badge.key,
                className: css.graphCardState,
                'data-tone': badge.tone,
              }, badge.label)),
              isStaged
                ? h('span', { key: 'staged', className: css.graphCardStaged }, t('graph.stagedBadge'))
                : null)),
          /*
           * 右上角的一列动作按钮。
           *
           * 放进同一个纵向容器（而不是各自 absolute 定位）有两个好处：
           *   - 谁出现谁消失都不用重算「下一个按钮放第几行」，卡片状态再多也不会叠住；
           *   - 悬停/聚焦时整块一起变清楚，视觉上是一个动作区而不是几个散落的点。
           *
           * 顺序固定：改名 → 移出画布（待连线） → 删除（目标）。
           */
          hasActions
            ? h('div', { key: 'actions', className: css.graphCardActions },
              canRenameCard
                ? h('button', {
                    key: 'rename',
                    type: 'button',
                    className: css.graphCardRename,
                    title: t('graph.renameCard'),
                    'aria-label': t('graph.renameNamed', { title: label }),
                    onPointerDown: (event) => {
                      // 阻止卡片开始拖动；点击落到按钮上时不该同时打开浮窗。
                      event.preventDefault();
                      event.stopPropagation();
                    },
                    onClick: (event) => {
                      event.stopPropagation();
                      openRename(card.key, card.renameTitle);
                    },
                  }, renameIcon())
                : null,
              canWorkNoteCard
                ? h('button', {
                    key: 'work-note',
                    type: 'button',
                    className: css.graphCardWorkNote,
                    title: t('graph.workNote'),
                    'aria-label': t('graph.workNoteNamed', { title: label }),
                    onPointerDown: (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    },
                    onClick: (event) => {
                      event.stopPropagation();
                      openWorkNote(card.key, label);
                    },
                  }, workNoteIcon())
                : null,
              /*
               * 待连线卡片右上角的「移出画布」。连上箭头之后它就不再是待连线，
               * 这个按钮也跟着消失 —— 移除关系走箭头上的编辑面板，两个动作不混。
               */
              isStaged
                ? h('button', {
                    key: 'remove',
                    type: 'button',
                    className: css.graphCardRemove,
                    title: t('graph.removeStaged'),
                    'aria-label': t('graph.removeStaged'),
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      actions.unstageSession(card.key);
                    },
                  }, h('svg', { width: 9, height: 9, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('path', {
                      d: 'M4 4l8 8M12 4l-8 8',
                      stroke: 'currentColor',
                      strokeWidth: 1.6,
                      strokeLinecap: 'round',
                    })))
                : null,
              /*
               * 目标卡片的删除入口。空目标不会出现在平台会话列表里，所以画布/左侧
               * 必须给一个删除位置；已连线的目标也允许从这里删，边会随会话一起清掉。
               */
              card.target === true && typeof actions.deleteSession === 'function'
                ? h('button', {
                    key: 'delete-target',
                    type: 'button',
                    className: css.graphCardDelete,
                    title: t('graph.deleteSessionNamed', { title: label }),
                    'aria-label': t('graph.deleteSessionNamed', { title: label }),
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      actions.deleteSession(card.key, label);
                    },
                  }, h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('path', {
                      d: 'M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8h4.8l.6-8',
                      stroke: 'currentColor',
                      strokeWidth: 1.2,
                      strokeLinecap: 'round',
                      strokeLinejoin: 'round',
                    })))
                : null)
            : null,
          /*
           * 出线端口：拖动起点。用 `pointerdown` 而不是 `click`，因为这是一次拖动；
           * `stopPropagation` 保证它不会顺带把卡片自己的点击也点出去。
           */
          h('button', {
            key: 'port',
            type: 'button',
            className: css.graphPort,
            title: t('graph.dragHint'),
            'aria-label': t('graph.dragHint'),
            onPointerDown: (event) => onPortDown(event, card.key),
            onClick: (event) => event.stopPropagation(),
          }));
      });

      const lines = edges.map((edge, index) => {
        const from = itemsByKey.get(edge.from);
        const to = itemsByKey.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const geometry = edgeGeometry(from, to);
        /*
         * 同一条源会话发出的箭头同色，不同的源换一种色：整张图因此能一眼分出
         * “这几条线是同一个上级派出去的”，也顺带满足视觉上的色彩层次。
         * 基础线用 60% 透明度的同色，叠一条流动的高光，光点沿箭头方向滑动。
         */
        const color = accentFor(edge.from);
        return h('g', { key: edge.from + '>' + edge.to, 'data-edge-from': edge.from, 'data-edge-to': edge.to },
          h('path', {
            key: 'line',
            d: geometry.d,
            className: css.graphEdge,
            fill: 'none',
            stroke: color + '99',
          }),
          h('path', {
            key: 'flow',
            d: geometry.d,
            className: css.graphEdgeFlow,
            fill: 'none',
            stroke: color,
            /*
             * `pathLength="100"` 把每条边的长度归一化：CSS 里只要写 `2 98`，
             * 无论实际路径多长，同一时刻路径上都**只有一个光点**在跑。
             * 不归一化的话，短边上会挤好几个点，看起来像一串虚线。
             */
            pathLength: '100',
            style: { animationDelay: (-index * 0.55) + 's' },
          }),
          h('polygon', {
            points: geometry.ax + ',' + geometry.ay + ' ' + (geometry.ax - 7) + ',' + (geometry.ay - 4) + ' ' + (geometry.ax - 7) + ',' + (geometry.ay + 4),
            className: css.graphArrow,
            fill: color,
          }),
          /*
           * 中点按钮 = 「编辑这条关系」。删除挪进了编辑面板里 —— 一个位置只放一个动作，
           * 免得误点；而「给这条箭头写说明」才是这里最常做的事。
           */
          h('g', {
            className: css.graphEdgeEdit,
            role: 'button',
            'aria-label': t('graph.editEdge'),
            onClick: (event) => {
              event.stopPropagation();
              openEditor(edge);
            },
            transform: 'translate(' + geometry.mx + ',' + geometry.my + ')',
          },
            h('circle', { r: 9 }),
            h('circle', { cx: -3.2, cy: 0, r: 1.25 }),
            h('circle', { cx: 0, cy: 0, r: 1.25 }),
            h('circle', { cx: 3.2, cy: 0, r: 1.25 })));
      });

      /*
       * 边上的说明标签：**只显示一个「说明」小徽标**，不铺开正文。
       *
       * 正文往往很长（“你负责接收主会话的任务，根据主会话要求……”），而两列卡片之间
       * 只有 84px，铺开必然压住左右两侧的卡片标题。折叠成小徽标后，线的中点只占一个
       * 圆角小胶囊；完整说明放在悬停提示里，点击徽标直接打开编辑面板看全文。
       */
      const noteLabels = edges.map((edge) => {
        if (typeof edge.note !== 'string' || edge.note === '') return null;
        const from = itemsByKey.get(edge.from);
        const to = itemsByKey.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const geometry = edgeGeometry(from, to);
        const color = accentFor(edge.from);
        const open = (event) => {
          event.stopPropagation();
          openEditor(edge);
        };
        return h('div', {
          key: 'note-' + edge.from + '>' + edge.to,
          className: css.graphEdgeNote,
          'data-edge-from': edge.from,
          'data-edge-to': edge.to,
          role: 'button',
          tabIndex: 0,
          title: edge.note,
          style: {
            left: geometry.mx + 'px',
            top: (geometry.my - 18) + 'px',
            // 说明标签左边用箭头同色，扫一眼就能把标签和线对上。
            borderLeftColor: color,
            borderLeftWidth: '2px',
          },
          onPointerDown: (event) => event.stopPropagation(),
          onClick: open,
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            open(event);
          },
        },
          h('span', { key: 'dot', className: css.graphEdgeNoteDot, 'aria-hidden': true }),
          h('span', { key: 'text', className: css.graphEdgeNoteText }, t('graph.noteBadge')));
      });

      /*
       * 说明编辑面板。挂在画布上（而不是弹到窗口里）：它的位置就是那条边中点的位置，
       * 用户不会搞不清自己在改哪一条。
       */
      const editor = editing === null ? null : (() => {
        const edge = edges.find((item) => item.from === editing.from && item.to === editing.to);
        if (edge === undefined) return null;
        const from = itemsByKey.get(edge.from);
        const to = itemsByKey.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const geometry = edgeGeometry(from, to);
        return h('div', {
          key: 'editor',
          className: css.graphEdgeEditor,
          style: { left: geometry.mx + 'px', top: geometry.my + 'px' },
          onPointerDown: (event) => event.stopPropagation(),
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { key: 'title', className: css.graphEdgeEditorTitle }, t('graph.noteTitle')),
          h('div', { key: 'hint', className: css.graphEdgeEditorHint }, t('graph.noteHint')),
          h('textarea', {
            key: 'input',
            className: css.graphEdgeEditorInput,
            value: draft,
            maxLength: graph.EDGE_NOTE_MAX,
            placeholder: t('graph.notePlaceholder'),
            onChange: (event) => setDraft(event.target.value),
          }),
          h('div', { key: 'actions', className: css.graphEdgeEditorActions },
            h('button', {
              key: 'save',
              type: 'button',
              className: cx(css.button, css.primary),
              onClick: saveNote,
            }, t('graph.noteSave')),
            h('button', {
              key: 'delete',
              type: 'button',
              className: css.button,
              onClick: removeEditing,
            }, t('graph.removeEdge')),
            h('button', {
              key: 'cancel',
              type: 'button',
              className: css.button,
              onClick: () => setEditing(null),
            }, t('graph.noteCancel'))));
      })();

      return h('div', { className: css.graphWrap },
        h('div', { className: css.graphBar },
          /*
           * 两个入口并排放在左侧组里。
           *
           * 视频按钮原本自带 `margin-right:auto`，用来把右侧的错误/降级提示推开；
           * 直接复用到第二个按钮会把图片编辑推到画布中间。把 auto 外边距移到组上，
           * 两个按钮就始终相邻靠左。
           */
          h('div', { className: css.graphActions },
          /*
           * 原来这里是一行拖拽说明，现在换成「视频逐帧查看」按钮：
           * 点击后由视频插件在 shell.overlay 上开出浮动窗口，平铺面板本身不卸载。
           *
           * 视频插件没安装 / 还没就绪时**整个按钮都不渲染** —— 用户要求
           * 「没有这个插件就不显示」，而不是留一个灰按钮或报错。可用性由
           * client.js 里的 ctx.inject 维护，缺失时它保持 false。
           */
          videoViewerAvailable === true
            ? h('button', {
                type: 'button',
                className: css.graphVideoButton,
                title: t('graph.openVideoHint'),
                'aria-label': t('graph.openVideo'),
                onClick: () => {
                  if (typeof onOpenVideoViewer === 'function') onOpenVideoViewer();
                },
              },
                h('span', { className: css.graphVideoIcon, 'aria-hidden': true },
                  h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
                    h('path', { d: 'M2 6h12M2 10h12', stroke: 'currentColor', strokeWidth: 1.1, opacity: 0.55 }),
                    h('path', { d: 'M6.6 6.7 10.4 8l-3.8 1.4Z', fill: 'currentColor' }))),
                t('graph.openVideo'))
            : null,
          /*
           * 「图片编辑」入口：与平铺模式标题栏那个按钮走同一个客户端服务。
           * 同样遵守「插件不在就不渲染」，而不是留一个灰按钮。
           */
          imageEditorAvailable === true
            ? h('button', {
                type: 'button',
                className: css.graphVideoButton,
                title: t('graph.openImageEditorHint'),
                'aria-label': t('graph.openImageEditor'),
                onClick: () => {
                  if (typeof onOpenImageEditor === 'function') onOpenImageEditor();
                },
              },
                h('span', { className: css.graphVideoIcon, 'aria-hidden': true },
                  h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('rect', { x: 1.6, y: 2.4, width: 12.8, height: 10.8, rx: 2, stroke: 'currentColor', strokeWidth: 1.25 }),
                    h('path', {
                      d: 'M2.2 10.9 5.9 7.2l2.1 2.1 1.8-1.7 3.5 3.4',
                      stroke: 'currentColor',
                      strokeWidth: 1.15,
                      strokeLinecap: 'round',
                      strokeLinejoin: 'round',
                      opacity: 0.6,
                    }),
                    h('path', {
                      d: 'M9.9 13.6 13.8 9.7l.9.9-3.9 3.9-1.7.5z',
                      fill: 'currentColor',
                      stroke: 'currentColor',
                      strokeWidth: 0.8,
                      strokeLinejoin: 'round',
                    }))),
                t('graph.openImageEditor'))
            : null),
          rejectText === null ? null : h('span', { className: css.graphReject, role: 'alert' }, rejectText),
          degraded === true ? h('span', { className: css.graphDegraded }, t('pane.dispatchUnavailable')) : null),
        h('div', { className: css.graphBody },
          pickerCollapsed
            ? h('button', {
                key: 'picker-expand',
                type: 'button',
                className: css.graphPickerExpand,
                title: t('graph.pickerExpand'),
                'aria-label': t('graph.pickerExpand'),
                onClick: () => setPickerCollapsed(false),
              }, '›')
            : h(GraphPicker, {
                groups: pickerGroups,
                icons,
                states,
                onStage: actions.stageSession,
                onCollapse: () => setPickerCollapsed(true),
                onDeleteSession: actions.deleteSession,
                onCreateSession: actions.createSession,
                onCreateTarget: actions.createTarget,
                // 左侧铅笔与画布卡片共用同一个改名弹层。
                onRenameSession: canRename ? openRename : undefined,
                t,
                css,
                cx,
                dragMime: SESSION_DRAG_MIME,
              }),
          h('div', {
            className: css.graphScroll,
            ref: scrollRef,
            'data-drop': dropActive ? 'true' : 'false',
            onDragOver,
            onDragLeave,
            onDrop,
          },
            h('div', {
              className: css.graphCanvas,
              ref: canvasRef,
              style: { width: layout.width + 'px', height: layout.height + 'px' },
              onPointerDown: () => setRejectCode(null),
            },
              h('svg', { className: css.graphSvg, width: layout.width, height: layout.height },
                lines,
                drag === null ? null : (() => {
                  const from = itemsByKey.get(drag.from);
                  if (from === undefined) return null;
                  const x1 = from.x + from.w;
                  const y1 = from.y + from.h / 2;
                  const dx = Math.max(38, Math.abs(drag.x - x1) * 0.45);
                  return h('path', {
                    key: 'pending',
                    d: 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (drag.x - dx) + ' ' + drag.y + ', ' + drag.x + ' ' + drag.y,
                    className: cx(css.graphEdge, css.graphEdgePending),
                    fill: 'none',
                  });
                })()),
              cards,
              noteLabels,
              editor,
              layout.items.length === 0
                ? h('div', { key: 'empty', className: css.graphEmpty }, t('graph.emptyCanvas'))
                : null),
            diagnostic === undefined ? null : h('div', { key: 'diag', className: css.graphDiagnostic }, diagnostic)),
          /*
           * 右侧栏：便签墙 / 目标墙两个页签，固定宽度。
           */
          renderRailFrame({
            rail, railResizing, railCollapsed, railWidth, beginRailResize,
            actions, t, workspaceId: props.workspaceId, goalWall: props.goalWall,
            meetingPanel: props.meetingPanel, workspaceOptions: props.workspaceOptions,
            workspaceSessions: props.workspaceSessions,
            setRailCollapsed, css, cx,
          }),
          /*
           * 改名弹层挂在 `graphBody` 之内、画布之外：它能盖住左侧选择器与画布，
           * 又不会跑到面板外面去（`graphWrap` 就是这块面板的边界）。
           */
          renameTarget === null ? null : h(GraphRenameDialog, {
                key: 'rename',
                request: renameTarget,
                onSubmit: actions.renameSession,
                onClose: closeRename,
                t,
                css,
                cx,
              }),
          workNoteTarget === null
            ? null
            : h(GraphWorkNoteDialog, {
                key: 'work-note',
                request: workNoteTarget,
                onLoad: actions.readWorkNote,
                onSave: actions.saveWorkNote,
                onClear: actions.clearWorkNote,
                onClose: closeWorkNote,
                t,
                css,
                cx,
              })));
    });
    GraphBoard.displayName = 'GraphBoard';

    return { GraphBoard };
  },
});
