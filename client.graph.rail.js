/**
 * 任务分派画布右侧的两栏：便签墙（上）+ 活动流（下）。
 *
 * ## 为什么单独一个代码块
 *
 * 画布本身（`client.graph.view.js`）已经很大了；右侧栏是**独立的一块信息**，
 * 与画布的拖拽/连线/布局没有耦合，拆出来既方便单独读，也避免那个文件继续膨胀。
 *
 * ## 便签
 *
 * 所有工作区共享一面墙。每条便签做成「真的纸条」：纸色、胶带、折角、轻微旋转，
 * 悬停时扶正并抬起。正文直接写在纸上（textarea），失焦保存、Esc 取消。
 *
 * ## 活动流
 *
 * 只看不改：谁派给谁、谁完成/受阻/被停止、谁产生了待审核、谁被纠正。点一条就打开
 * 相关会话的浮窗（用户明确不要「定位卡片」）。数据由 Host 记录并保留最近 50 条，
 * 这里按 `since` 增量轮询。
 *
 * @module @local/dsh-split-workspaces/client.graph.rail
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.rail.js',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    /** 便签可选颜色；与 Host 的 `NOTE_COLORS` 保持一致。 */
    const NOTE_COLORS = ['yellow', 'pink', 'blue', 'green'];

    /** 便签正文上限；与 Host 一致。 */
    const NOTE_MAX_CHARS = 500;

    /** 活动流轮询间隔（毫秒）。活动不频繁，1.5 秒足够。 */
    const ACTIVITY_POLL_MS = 1500;

    /**
     * 把时间戳格式化成 `HH:MM`。
     *
     * @param at - 毫秒时间戳。
     * @returns 两位小时:两位分钟；无效时间返回 `--:--`。
     */
    function clockOf(at) {
      if (!Number.isFinite(at)) return '--:--';
      const date = new Date(at);
      const hours = String(date.getHours()).padStart(2, '0');
      const minutes = String(date.getMinutes()).padStart(2, '0');
      return hours + ':' + minutes;
    }

    /**
     * 按颜色筛选便签。
     *
     * @param notes - 全部便签。
     * @param color - 颜色键；空串表示「全部」。
     * @returns 过滤后的数组；`color` 为空时原样返回。
     */
    function filterNotes(notes, color) {
      if (!Array.isArray(notes)) return [];
      if (typeof color !== 'string' || color === '') return notes;
      return notes.filter((note) => note !== null && note !== undefined && note.color === color);
    }

    /**
     * 一条活动翻成人话。
     *
     * @param event - `{ kind, source, target, detail }`。
     * @param titleOf - 会话 id → 显示名。
     * @param t - 词典函数。
     * @returns `{ text, tone }`；tone 决定左侧节点的颜色。
     */
    function describeActivity(event, titleOf, t) {
      const target = titleOf(event.target);
      const source = event.source === '' ? '' : titleOf(event.source);
      const arrow = source === '' ? '' : source + ' → ' + target;
      switch (event.kind) {
        case 'dispatch':
          return { text: t('graph.rail.kindDispatch', { from: source, to: target }), tone: 'dispatch' };
        case 'consult':
          return { text: t('graph.rail.kindConsult', { from: source, to: target }), tone: 'consult' };
        case 'active':
          return { text: t('graph.rail.kindActive', { target }), tone: 'active' };
        case 'complete':
          return { text: t('graph.rail.kindComplete', { target }), tone: 'complete' };
        case 'blocked':
          return {
            text: t('graph.rail.kindBlocked', { target, reason: event.detail === undefined ? '' : event.detail }),
            tone: 'blocked',
          };
        case 'paused':
          return { text: t('graph.rail.kindPaused', { target }), tone: 'paused' };
        case 'interrupted':
          return { text: t('graph.rail.kindInterrupted', { target }), tone: 'interrupted' };
        case 'review':
          return { text: t('graph.rail.kindReview', { from: source, to: target }), tone: 'review' };
        case 'corrected':
          return { text: t('graph.rail.kindCorrected', { from: source, to: target }), tone: 'corrected' };
        case 'stopped':
          return { text: t('graph.rail.kindStopped', { from: source, to: target }), tone: 'stopped' };
        default:
          return { text: t('graph.rail.kindUnknown', { target }), tone: 'unknown', fallback: arrow };
      }
    }

    /**
     * 一张便签。编辑态用 textarea 直接写在纸上。
     *
     * @param props - `{ note, index, actions, t }`。
     * @returns 元素。
     */
    function StickyNote(props) {
      const { note, index, actions, t, onUpdated, onDeleted } = props;
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState(note.text);
      const [busy, setBusy] = useState(false);
      const [copied, setCopied] = useState(false);
      const areaRef = useRef(null);

      useEffect(() => {
        setDraft(note.text);
      }, [note.text]);

      useEffect(() => {
        if (!editing) return;
        const node = areaRef.current;
        if (node === null || node === undefined) return;
        node.focus();
        node.setSelectionRange(node.value.length, node.value.length);
      }, [editing]);

      const save = async () => {
        if (busy) return;
        const text = draft.trim();
        if (text === '' || text === note.text) {
          setEditing(false);
          setDraft(note.text);
          return;
        }
        setBusy(true);
        try {
          const result = await actions.updateNote(note.id, { text });
          /*
           * 用 Host 返回的那条做状态更新：它是唯一的真相（含 updatedAt）。
           * 之前这里只关编辑态、不通知父组件，所以纸条上的字要等整页刷新才变。
           */
          if (result !== undefined && result !== null && result.ok === true && result.note !== undefined) {
            onUpdated(result.note);
          } else {
            onUpdated({ ...note, text });
          }
          setEditing(false);
        } finally {
          setBusy(false);
        }
      };

      /** 复制正文到剪贴板，按钮上短暂显示 ✓。 */
      const copy = async () => {
        try {
          await navigator.clipboard.writeText(note.text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        } catch {
          /* 没有剪贴板权限时静默失败，不要打断写便签 */
        }
      };

      const remove = async () => {
        if (busy) return;
        setBusy(true);
        try {
          const result = await actions.removeNote(note.id);
          if (result === undefined || result === null || result.ok !== false) onDeleted(note.id);
        } finally {
          setBusy(false);
        }
      };

      /*
       * 旋转角由索引决定而不是随机：同一条便签每次渲染都保持同一个角度，
       * 刷新后位置不会「跳一下」。
       */
      const tilt = (index % 5) - 2;

      return h('div', {
        className: 'dshSplitWs_railSticky',
        'data-color': note.color,
        'data-editing': editing ? 'true' : undefined,
        style: editing ? undefined : { '--tilt': String(tilt) + 'deg' },
      },
        h('span', { key: 'tape', className: 'dshSplitWs_railTape', 'aria-hidden': 'true' }),
        h('span', { key: 'fold', className: 'dshSplitWs_railFold', 'aria-hidden': 'true' }),
        editing
          ? h('textarea', {
              key: 'edit',
              ref: areaRef,
              className: 'dshSplitWs_railStickyInput',
              value: draft,
              maxLength: NOTE_MAX_CHARS,
              onChange: (event) => setDraft(event.target.value),
              onBlur: () => { void save(); },
              onKeyDown: (event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setDraft(note.text);
                  setEditing(false);
                  return;
                }
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void save();
                }
              },
            })
          : h('div', {
              key: 'text',
              className: 'dshSplitWs_railStickyText',
              role: 'button',
              tabIndex: 0,
              title: t('graph.rail.noteEditHint'),
              onClick: () => setEditing(true),
              onKeyDown: (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setEditing(true);
                }
              },
            }, note.text),
        h('div', { key: 'tools', className: 'dshSplitWs_railStickyTools' },
          NOTE_COLORS.map((color) => h('button', {
            key: color,
            type: 'button',
            className: 'dshSplitWs_railDot',
            'data-color': color,
            'data-active': note.color === color ? 'true' : undefined,
            title: t('graph.rail.noteColor'),
            'aria-label': t('graph.rail.noteColor'),
            onClick: async (event) => {
              event.stopPropagation();
              const result = await actions.updateNote(note.id, { color });
              if (result !== undefined && result !== null && result.ok === true && result.note !== undefined) {
                onUpdated(result.note);
              } else {
                onUpdated({ ...note, color });
              }
            },
          })),
          h('button', {
            key: 'copy',
            type: 'button',
            className: 'dshSplitWs_railStickyDel',
            title: t('graph.rail.noteCopy'),
            'aria-label': t('graph.rail.noteCopy'),
            onClick: (event) => {
              event.stopPropagation();
              void copy();
            },
          }, h('span', { key: 'glyph', className: 'dshSplitWs_railX' }, copied ? '✓' : '⧉')),
          h('button', {
            key: 'del',
            type: 'button',
            className: 'dshSplitWs_railStickyDel',
            title: t('graph.rail.noteDelete'),
            'aria-label': t('graph.rail.noteDelete'),
            onClick: (event) => {
              event.stopPropagation();
              void remove();
            },
          })));
    }

    /**
     * 右侧栏：便签墙 + 活动流。
     *
     * @param props - `{ actions, t, collapsed, onToggle }`。
     * @returns 元素。
     */
    function GraphRail(props) {
      const { actions, t, collapsed, onToggle, cards, live } = props;
      const [notes, setNotes] = useState(null);
      const [failure, setFailure] = useState('');
      const [feed, setFeed] = useState([]);
      const [drafting, setDrafting] = useState(false);
      const [draft, setDraft] = useState('');
      const [busy, setBusy] = useState(false);
      const sinceRef = useRef(0);
      const draftRef = useRef(null);
      /**
       * 便签区占整栏高度的比例（0.15 ~ 0.85）。
       *
       * 存比例而不是像素：用户拖动右栏宽度、或者窗口高度变化时，两栏的分配不会
       * 突然变成「便签只剩一条缝」。记在 localStorage，刷新保持。
       */
      /** 便签筛选：空串表示全部。 */
      const [noteFilter, setNoteFilter] = useState('');
      const [notesRatio, setNotesRatio] = useState(() => {
        try {
          const raw = Number(window.localStorage?.getItem('dsh.splitWorkspaces.railNotesRatio'));
          return Number.isFinite(raw) && raw >= 0.15 && raw <= 0.85 ? raw : 0.5;
        } catch {
          return 0.5;
        }
      });
      const notesRatioRef = useRef(notesRatio);
      notesRatioRef.current = notesRatio;
      const [splitting, setSplitting] = useState(false);
      const railRef = useRef(null);

      /* 便签：挂载时读一次。 */
      useEffect(() => {
        let alive = true;
        void Promise.resolve(actions.loadNotes())
          .then((result) => {
            if (!alive) return;
            if (result !== undefined && result !== null && result.ok === true) {
              setNotes(result.notes);
              setFailure('');
            } else {
              setFailure(result !== undefined && result !== null && typeof result.reason === 'string'
                ? result.reason
                : t('graph.rail.notesFailed'));
            }
          })
          .catch((reason) => {
            if (alive) setFailure(reason instanceof Error ? reason.message : t('graph.rail.notesFailed'));
          });
        return () => { alive = false; };
      }, [actions, t]);

      /* 活动流：按 since 轮询，增量追加。 */
      useEffect(() => {
        let alive = true;
        let timer = null;
        const pull = () => {
          void Promise.resolve(actions.readActivity(sinceRef.current))
            .then((result) => {
              if (!alive) return;
              if (result === undefined || result === null || result.ok !== true) return;
              if (result.events.length > 0) {
                sinceRef.current = result.latest;
                setFeed((current) => [...current, ...result.events].slice(-80));
              } else if (result.latest > sinceRef.current) {
                sinceRef.current = result.latest;
              }
            })
            .catch(() => undefined)
            .finally(() => {
              if (alive) timer = setTimeout(pull, ACTIVITY_POLL_MS);
            });
        };
        pull();
        return () => {
          alive = false;
          if (timer !== null) clearTimeout(timer);
        };
      }, [actions]);

      useEffect(() => {
        if (!drafting) return;
        const node = draftRef.current;
        if (node !== null && node !== undefined) node.focus();
      }, [drafting]);

      /** 上下拖动两栏之间的分隔条，改便签区高度（存比例）。 */
      const beginSplit = useCallback((event) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const box = railRef.current;
        const total = box === null || box === undefined ? 0 : box.getBoundingClientRect().height;
        if (!(total > 0)) return;
        const startY = event.clientY;
        const startRatio = notesRatioRef.current;
        setSplitting(true);
        document.body.style.cursor = 'row-resize';
        document.body.style.userSelect = 'none';
        const move = (moveEvent) => {
          const next = Math.min(0.85, Math.max(0.15, startRatio + (moveEvent.clientY - startY) / total));
          setNotesRatio(next);
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          setSplitting(false);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          try {
            window.localStorage?.setItem('dsh.splitWorkspaces.railNotesRatio', String(notesRatioRef.current));
          } catch {
            /* 隐私模式下写不进去，忽略 */
          }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      }, []);

      const create = async () => {
        const text = draft.trim();
        if (busy || text === '') return;
        setBusy(true);
        try {
          /* 正在按颜色筛选时，新便签直接落在那个颜色下，不然贴上去会立刻「消失」。 */
          const result = await actions.addNote(text, noteFilter === '' ? 'yellow' : noteFilter);
          if (result !== undefined && result !== null && result.ok === true) {
            setNotes((current) => [...(current ?? []), result.note]);
            setDraft('');
            setDrafting(false);
            setFailure('');
          } else {
            setFailure(result !== undefined && result !== null && typeof result.reason === 'string'
              ? result.reason
              : t('graph.rail.notesFailed'));
          }
        } finally {
          setBusy(false);
        }
      };

      const titleOf = useCallback((sessionId) => (typeof actions.titleOf === 'function'
        ? actions.titleOf(sessionId)
        : sessionId), [actions]);

      if (collapsed === true) {
        return h('div', { key: 'rail', className: 'dshSplitWs_railCollapsed' },
          h('button', {
            type: 'button',
            className: 'dshSplitWs_railExpand',
            title: t('graph.rail.expand'),
            'aria-label': t('graph.rail.expand'),
            onClick: onToggle,
          }, '‹'));
      }

      const rows = feed.slice().reverse();

      return h('aside', { key: 'rail', ref: railRef, className: 'dshSplitWs_rail' },
        h('div', {
          key: 'notes',
          className: 'dshSplitWs_railSection dshSplitWs_railNotes',
          style: { flex: '0 0 ' + String(Math.round(notesRatio * 100)) + '%' },
        },
          h('div', { key: 'head', className: 'dshSplitWs_railHead' },
            h('span', { key: 'title', className: 'dshSplitWs_railTitle' }, t('graph.rail.notesTitle')),
            /*
             * 颜色筛选：默认「全部」，点某个圆点只看这个颜色，再点一次回到全部。
             * 只在有便签时才显示，空墙不必占一行位置。
             */
            (notes ?? []).length === 0
              ? null
              : h('span', { key: 'filters', className: 'dshSplitWs_railFilters' },
                  /*
                   * 第一个圆点是「全部」：四色拼成一个环，选中时和其他圆点一样亮起。
                   * 用圆点而不是文字胶囊，是为了和后面四个颜色圆点排成一条整齐的队列。
                   */
                  h('button', {
                    key: 'all',
                    type: 'button',
                    className: 'dshSplitWs_railFilterDot',
                    'data-color': 'all',
                    'data-active': noteFilter === '' ? 'true' : undefined,
                    title: t('graph.rail.filterAll'),
                    'aria-label': t('graph.rail.filterAll'),
                    onClick: () => setNoteFilter(''),
                  }),
                  NOTE_COLORS.map((color) => h('button', {
                    key: color,
                    type: 'button',
                    className: 'dshSplitWs_railFilterDot',
                    'data-color': color,
                    'data-active': noteFilter === color ? 'true' : undefined,
                    title: t('graph.rail.filterByColor'),
                    'aria-label': t('graph.rail.filterByColor'),
                    onClick: () => setNoteFilter((current) => (current === color ? '' : color)),
                  }))),
            h('span', { key: 'count', className: 'dshSplitWs_railCount' },
              noteFilter === ''
                ? String((notes ?? []).length)
                : String(filterNotes(notes, noteFilter).length) + '/' + String((notes ?? []).length)),
            h('button', {
              key: 'add',
              type: 'button',
              className: 'dshSplitWs_railAdd',
              disabled: busy,
              onClick: () => setDrafting(true),
            }, t('graph.rail.noteAdd')),
            h('button', {
              key: 'fold',
              type: 'button',
              className: 'dshSplitWs_railFoldBtn',
              title: t('graph.rail.collapse'),
              'aria-label': t('graph.rail.collapse'),
              onClick: onToggle,
            }, '›')),
          failure === '' ? null : h('div', { key: 'fail', className: 'dshSplitWs_railError' }, failure),
          drafting
            ? h('div', { key: 'draft', className: 'dshSplitWs_railSticky', 'data-color': 'yellow', 'data-editing': 'true' },
                h('span', { key: 'tape', className: 'dshSplitWs_railTape', 'aria-hidden': 'true' }),
                h('textarea', {
                  key: 'input',
                  ref: draftRef,
                  className: 'dshSplitWs_railStickyInput',
                  value: draft,
                  maxLength: NOTE_MAX_CHARS,
                  placeholder: t('graph.rail.notePlaceholder'),
                  onChange: (event) => setDraft(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Escape') {
                      setDraft('');
                      setDrafting(false);
                    }
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      void create();
                    }
                  },
                }),
                h('div', { key: 'actions', className: 'dshSplitWs_railDraftActions' },
                  h('button', { key: 'save', type: 'button', className: 'dshSplitWs_railMini', disabled: busy, onClick: () => { void create(); } }, t('graph.rail.noteSave')),
                  h('button', {
                    key: 'cancel',
                    type: 'button',
                    className: 'dshSplitWs_railMini',
                    onClick: () => { setDraft(''); setDrafting(false); },
                  }, t('graph.rail.noteCancel'))))
            : null,
          notes === null
            ? null
            : notes.length === 0 && !drafting
              ? h('div', { key: 'empty', className: 'dshSplitWs_railEmpty' }, t('graph.rail.notesEmpty'))
              : filterNotes(notes, noteFilter).length === 0
                ? h('div', { key: 'empty', className: 'dshSplitWs_railEmpty' }, t('graph.rail.notesEmptyFiltered'))
                : h('div', { key: 'list', className: 'dshSplitWs_railList' },
                  filterNotes(notes, noteFilter).map((note, index) => h(StickyNote, {
                    key: note.id,
                    note,
                    index,
                    actions,
                    t,
                    onUpdated: (next) => setNotes((current) => (current ?? []).map((item) => (item.id === next.id ? next : item))),
                    onDeleted: (id) => setNotes((current) => (current ?? []).filter((item) => item.id !== id)),
                  })))),
        /* 上下分栏的分隔条：拖动改高度；拖到 15%/85% 就停住。 */
        h('div', {
          key: 'split',
          className: splitting ? 'dshSplitWs_railSplit dshSplitWs_railSplitActive' : 'dshSplitWs_railSplit',
          role: 'separator',
          'aria-orientation': 'horizontal',
          title: t('graph.rail.dragHeight'),
          onPointerDown: beginSplit,
        }),
        /*
         * 下栏优先渲染实时面板（卡片条 + 输入/回答）；没有活跃会话时，
         * 实时面板会把 `fallback`（就是下面这块活动流）显示出来，避免空着。
         */
        typeof live === 'function'
          ? h(live, {
              key: 'live',
              actions,
              cards: cards ?? [],
              t,
              fallback: h('div', { key: 'feed-fallback', className: 'dshSplitWs_railSection dshSplitWs_railFeed' },
                h('div', { key: 'head', className: 'dshSplitWs_railHead' },
                  h('span', { key: 'title', className: 'dshSplitWs_railTitle' }, t('graph.rail.feedTitle')),
                  h('span', { key: 'count', className: 'dshSplitWs_railCount' }, String(rows.length))),
                rows.length === 0
                  ? h('div', { key: 'empty', className: 'dshSplitWs_railEmpty' }, t('graph.rail.feedEmpty'))
                  : h('div', { key: 'list', className: 'dshSplitWs_railFeedList' },
                      rows.map((event) => {
                        const described = describeActivity(event, titleOf, t);
                        return h('button', {
                          key: String(event.seq),
                          type: 'button',
                          className: 'dshSplitWs_railFeedRow',
                          'data-tone': described.tone,
                          title: t('graph.rail.feedOpen'),
                          onClick: () => actions.openFloating(event.target),
                        },
                          h('span', { key: 'dot', className: 'dshSplitWs_railFeedDot', 'aria-hidden': 'true' }),
                          h('span', { key: 'time', className: 'dshSplitWs_railFeedTime' }, clockOf(event.at)),
                          h('span', { key: 'text', className: 'dshSplitWs_railFeedText' }, described.text));
                      }))),
            })
          : h('div', { key: 'feed', className: 'dshSplitWs_railSection dshSplitWs_railFeed' },
          h('div', { key: 'head', className: 'dshSplitWs_railHead' },
            h('span', { key: 'title', className: 'dshSplitWs_railTitle' }, t('graph.rail.feedTitle')),
            h('span', { key: 'count', className: 'dshSplitWs_railCount' }, String(rows.length))),
          rows.length === 0
            ? h('div', { key: 'empty', className: 'dshSplitWs_railEmpty' }, t('graph.rail.feedEmpty'))
            : h('div', { key: 'list', className: 'dshSplitWs_railFeedList' },
                rows.map((event) => {
                  const described = describeActivity(event, titleOf, t);
                  return h('button', {
                    key: String(event.seq),
                    type: 'button',
                    className: 'dshSplitWs_railFeedRow',
                    'data-tone': described.tone,
                    title: t('graph.rail.feedOpen'),
                    onClick: () => actions.openFloating(event.target),
                  },
                    h('span', { key: 'dot', className: 'dshSplitWs_railFeedDot', 'aria-hidden': 'true' }),
                    h('span', { key: 'time', className: 'dshSplitWs_railFeedTime' }, clockOf(event.at)),
                    h('span', { key: 'text', className: 'dshSplitWs_railFeedText' }, described.text));
                }))));
    }

    return { GraphRail, describeActivity, clockOf, filterNotes, NOTE_COLORS, NOTE_MAX_CHARS };
  },
});
