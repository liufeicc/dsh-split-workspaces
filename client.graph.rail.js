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
    const { memo, useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    /** 便签可选颜色；与 Host 的 `NOTE_COLORS` 保持一致。 */
    const NOTE_COLORS = ['yellow', 'pink', 'blue', 'green'];

    /** 便签正文上限；与 Host 一致。 */
    const NOTE_MAX_CHARS = 500;

    /** 活动流轮询间隔（毫秒）。活动不频繁，1.5 秒足够。 */
    const ACTIVITY_POLL_MS = 1500;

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
            setEditing(false);
            return;
          }
          /*
           * 失败**不关编辑框、不改本地内容**：早先失败也乐观更新并关闭编辑态，
           * 纸条上显示新文字、用户以为存好了，刷新后又退回旧内容。
           */
          setFailure(result !== undefined && result !== null && typeof result.reason === 'string'
            ? result.reason
            : t('graph.rail.notesFailed'));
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
     * @param props - `{ actions, t, collapsed, onToggle, workspaceId, goalWall, css, cx }`。
     * @returns 元素。
     */
    /**
     * 判断一个值是不是可渲染的组件。
     *
     * `React.memo()` 返回的是带 `$$typeof` 的**对象**而不是函数；只判断
     * `typeof === 'function'` 会把加过 memo 的组件当成缺失，渲染成空的兜底。
     * 右侧栏和目标墙都踩过这个坑，所以统一从这里判断。
     *
     * @param value - 待判断的值。
     * @returns 是否可以作为组件渲染。
     */
    function isComponent(value) {
      if (typeof value === 'function') return true;
      return value !== null && typeof value === 'object' && value.$$typeof !== undefined;
    }

    const GraphRail = memo(function GraphRail(props) {
      const { actions, t, collapsed, onToggle, workspaceId, goalWall, meetingPanel, css, cx } = props;
      /** 右侧栏当前页签：便签 / 目标墙。两个页签各占整条右栏。 */
      const [tab, setTab] = useState('goals');
      const [notes, setNotes] = useState(null);
      const [failure, setFailure] = useState('');
      const [drafting, setDrafting] = useState(false);
      const [draft, setDraft] = useState('');
      const [busy, setBusy] = useState(false);
      const draftRef = useRef(null);
      /**
       * 便签区占整栏高度的比例（0.15 ~ 0.85）。
       *
       * 存比例而不是像素：用户拖动右栏宽度、或者窗口高度变化时，两栏的分配不会
       * 突然变成「便签只剩一条缝」。记在 localStorage，刷新保持。
       */
      /** 便签筛选：空串表示全部。 */
      const [noteFilter, setNoteFilter] = useState('');
      const railRef = useRef(null);
      /** 最新 props 的引用：effect 只在挂载时跑一次，但要调用最新的回调。 */
      const actionsRef = useRef(actions);
      actionsRef.current = actions;
      const tRef = useRef(t);
      tRef.current = t;

      /*
       * 便签：挂载时读一次。
       *
       * 依赖必须是 `[]`：`actions` 每次父级重渲染都是新对象（浮窗拖动时每个
       * pointermove 都会重建），挂在它上面等于「拖一下就以指针频率发一次远端
       * 请求，还拿服务端结果覆盖本地便签」。
       */
      useEffect(() => {
        let alive = true;
        void Promise.resolve(actionsRef.current.loadNotes())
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
            if (alive) setFailure(reason instanceof Error ? reason.message : tRef.current('graph.rail.notesFailed'));
          });
        return () => { alive = false; };
      }, []);


      useEffect(() => {
        if (!drafting) return;
        const node = draftRef.current;
        if (node !== null && node !== undefined) node.focus();
      }, [drafting]);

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

      /*
       * 收起态：只留一条窄图标栏（IDEA 右侧工具窗的做法）。
       * 点哪个图标就展开并切到那一页，不必先展开再切换。
       */
      /**
       * 点一个图标：切到那一页；如果点的正是当前页且已经展开，就收起。
       *
       * IDEA 右侧工具窗就是这个语义 —— 不再需要单独的「收起」箭头按钮，
       * 图标本身就是开关。
       *
       * @param next - 目标页签。
       */
      const pickTab = (next) => {
        if (next === tab && collapsed !== true) {
          onToggle();
          return;
        }
        setTab(next);
        if (collapsed === true) onToggle();
      };

      /*
       * 图标栏：展开和收起都常驻在右栏最左侧。
       * 抽成变量而不是重复两段 JSX，两条分支用完全一致的状态与点击语义。
       */
      /*
       * 图标栏，自上而下：目标墙、便签。
       * 目标墙放第一位，因为它是这个工作区当前要做什么，比随手记的便签更常用。
       */
      const iconBar = h('div', { key: 'icons', className: 'dshSplitWs_railIcons' },
        h('button', {
          key: 'goals',
          type: 'button',
          className: 'dshSplitWs_railIcon',
          'data-active': tab === 'goals' ? 'true' : undefined,
          title: t('graph.goals.title'),
          'aria-label': t('graph.goals.title'),
          onClick: () => pickTab('goals'),
        }, '🎯'),
        h('button', {
          key: 'meeting',
          type: 'button',
          className: 'dshSplitWs_railIcon',
          'data-active': tab === 'meeting' ? 'true' : undefined,
          title: t('meeting.title'),
          'aria-label': t('meeting.title'),
          onClick: () => pickTab('meeting'),
        }, '👥'),
        h('button', {
          key: 'notes',
          type: 'button',
          className: 'dshSplitWs_railIcon',
          'data-active': tab === 'notes' ? 'true' : undefined,
          title: t('graph.rail.notesTitle'),
          'aria-label': t('graph.rail.notesTitle'),
          onClick: () => pickTab('notes'),
        }, '🗒'));

      /*
       * 收起态：复用同一个 `rail` 外壳，只额外挂一个收窄类。
       *
       * 不能换成另一套容器：那会多一层 padding / 边框 / align-items，图标在
       * 展开和收起之间会左右偏一两个像素。共用外壳后两种状态结构完全同构。
       */
      if (collapsed === true) {
        return h('aside', {
          key: 'rail',
          className: 'dshSplitWs_rail dshSplitWs_railCollapsed',
        }, iconBar);
      }

      return h('aside', { key: 'rail', ref: railRef, className: 'dshSplitWs_rail' },
        iconBar,
        h('div', { key: 'panel', className: 'dshSplitWs_railPanel' },
        /*
         * 目标墙组件可能因为代码块加载失败而缺席：这时给一行说明，
         * 而不是渲染 `undefined` 让整条右栏崩掉。
         */
        tab === 'meeting'
          ? (isComponent(meetingPanel)
              ? h(meetingPanel, {
                  key: 'meeting',
                  actions,
                  workspaceId,
                  workspaceOptions: props.workspaceOptions,
                  workspaceSessions: props.workspaceSessions,
                  t,
                  css,
                  cx,
                })
              : h('div', { key: 'meeting-missing', className: 'dshSplitWs_railEmpty' }, t('meeting.startFailed')))
          : tab === 'goals'
          ? (isComponent(goalWall)
              ? h(goalWall, {
                key: 'goals',
                actions,
                workspaceId,
                workspaceOptions: props.workspaceOptions,
                workspaceSessions: props.workspaceSessions,
                t,
                css,
                cx,
              })
              : h('div', { key: 'goals-missing', className: 'dshSplitWs_railEmpty' }, t('graph.goals.loadFailed')))
          : h('div', {
              key: 'notes',
              className: 'dshSplitWs_railSection dshSplitWs_railNotes',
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
            }, t('graph.rail.noteAdd'))),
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
        ));
    });

    return { GraphRail, filterNotes, NOTE_COLORS, NOTE_MAX_CHARS };
  },
});
