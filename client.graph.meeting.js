/**
 * 画布右侧「会议」面板：选工作区 → 勾会话 → 写主题 → 依次发言。
 *
 * ## 三种形态
 *
 * ```
 *   未开始：主题输入 + 参会者勾选 + 开始按钮
 *   进行中：发言流水 + 停止按钮（每轮结束转「暂停」）
 *   暂停后：继续下一轮 / 结束并生成结论
 *   已结束：发言 + 结论 + 历史列表
 * ```
 *
 * ## 为什么只勾「空闲」会话
 *
 * 正在跑回合的会话没法立刻开会（投递会被排队或拒绝），所以列表里直接禁用并
 * 标出「执行中」。开始前 Host 还会再查一次 —— 勾选到点开始之间状态可能变。
 *
 * ## 状态怎么更新
 *
 * 会议在 Host 后台跑，这里靠轮询（1.5 秒）拿进度。会议本身是低频操作，
 * 页面隐藏时降频到 6 秒。
 *
 * 加载方式：入口 `client.js` 用 `require.async('./client.graph.meeting.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.meeting.js',
  factory(require) {
    const React = require('react');
    const { memo, useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    /** 轮询间隔：前台 1.5 秒，后台 6 秒。 */
    const POLL_MS = 1500;
    const POLL_HIDDEN_MS = 6000;

    /** 会议状态 → 中文。 */
    const STATUS_TEXT = {
      idle: '未开始',
      running: '进行中',
      paused: '已暂停',
      summarizing: '正在汇总',
      done: '已结束',
      cancelled: '已取消',
      failed: '失败',
    };

    /**
     * 列表里的展示档位：决定小圆点的外观和整行的边框颜色。
     *
     * 后端有 6 个状态，但用户只需要一眼分清「没开始 / 在跑 / 暂停 / 结束了」，
     * 所以这里收成 4 档；`failed` 单独留一档，避免把它和正常结束混在一起。
     */
    const STATUS_TONE = {
      idle: 'idle',
      running: 'live',
      summarizing: 'live',
      paused: 'paused',
      done: 'done',
      cancelled: 'done',
      failed: 'failed',
    };

    /**
     * 给发言人分配一个稳定的色相序号。
     *
     * 用参与者在会议里的**固定顺序**取模，而不是哈希：同一场会议里同一个人
     * 每次都得到同一个颜色，换一场会议重新从 0 开始也不影响。
     *
     * @param turn - 一条发言记录。
     * @param participants - 会议参与者列表。
     * @returns 0..PALETTE_SIZE-1 的下标。
     */
    function speakerTone(turn, participants) {
      /* 用户自己发言（sessionId 为空）固定用第 0 个色。 */
      if (typeof turn?.sessionId !== 'string' || turn.sessionId === '') return 0;
      const index = participants.findIndex((item) => item.sessionId === turn.sessionId);
      return index < 0 ? 0 : (index + 1) % 6;
    }

    /**
     * 把时间戳格式化成列表里的短时间。
     *
     * 今天只显示时分（`16:01`），更早显示月日（`12-13`），跨年再带年份 ——
     * 会议列表是「找最近那场」用的，精确到秒没有意义。
     *
     * @param stamp - 毫秒时间戳。
     * @returns 形如 `16:01` / `12-13` / `2025-12-13`；非法值返回空串。
     */
    function shortTime(stamp) {
      if (!Number.isFinite(stamp) || stamp <= 0) return '';
      const date = new Date(stamp);
      const now = new Date();
      const pad = (value) => String(value).padStart(2, '0');
      const sameDay = date.getFullYear() === now.getFullYear()
        && date.getMonth() === now.getMonth()
        && date.getDate() === now.getDate();
      if (sameDay) return pad(date.getHours()) + ':' + pad(date.getMinutes());
      if (date.getFullYear() === now.getFullYear()) return pad(date.getMonth() + 1) + '-' + pad(date.getDate());
      return String(date.getFullYear()) + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
    }

    /**
     * 会议面板。
     *
     * @param props.actions - 会议动作（来自 `graphActions.meetingActions`）。
     * @param props.workspaceId - 当前工作区。
     * @param props.workspaceOptions - 工作区下拉选项。
     * @param props.workspaceSessions - `Map<workspaceId, sessions>`。
     * @param props.t / props.css / props.cx - 文案与类名。
     * @returns React 元素。
     */
    const MeetingPanel = memo(function MeetingPanel(props) {
      const { actions, t, css, cx, workspaceId, workspaceOptions, workspaceSessions } = props;

      /** 当前操作的工作区：默认跟随画布。 */
      const [activeWorkspace, setActiveWorkspace] = useState(workspaceId);
      /** 主题。 */
      const [topic, setTopic] = useState('');
      /** 勾选的会话 id。 */
      const [picked, setPicked] = useState(() => new Set());
      /** 当前会议（进行中/暂停/结束都会在这里）。 */
      const [meeting, setMeeting] = useState(null);
      /** 历史会议列表。 */
      const [history, setHistory] = useState([]);
      /**
       * 当前视图：`list`（会议列表）、`new`（新建）、`detail`（某场详情）。
       *
       * 用显式视图而不是「meeting 为 null 就算列表」：会议进行中用户切走再回来，
       * 要能重新点进列表里那一场，而不是只能看到新建表单。
       */
      const [view, setView] = useState('list');
      const [failure, setFailure] = useState('');
      const [busy, setBusy] = useState(false);
      /** 暂停时用户要说的话。 */
      const [userInput, setUserInput] = useState('');
      /** 执行中的会话 id（定时刷新，用于禁用勾选）。 */
      const [blockedIds, setBlockedIds] = useState(() => new Set());

      const meetingRef = useRef(meeting);
      meetingRef.current = meeting;

      /* 画布换工作区时跟随。 */
      useEffect(() => {
        setActiveWorkspace(workspaceId);
      }, [workspaceId]);

      const rows = workspaceSessions instanceof Map
        ? (workspaceSessions.get(activeWorkspace) ?? [])
        : [];

      /**
       * 刷新「哪些会话正在执行」。
       *
       * 列表里禁用这些会话，避免用户勾了一个刚跑起来的会话。
       */
      const refreshBlocked = useCallback(async () => {
        const ids = rows.map((row) => row.id);
        if (ids.length === 0) {
          setBlockedIds(new Set());
          return;
        }
        const result = await actions.checkMeetingParticipants?.(ids);
        if (result !== undefined && result !== null && result.ok === true) {
          setBlockedIds(new Set(result.blocked ?? []));
        }
      }, [actions, rows]);

      /* 挂载 / 切工作区时刷新一次忙碌状态。 */
      useEffect(() => {
        void refreshBlocked();
      }, [refreshBlocked, activeWorkspace]);

      /**
       * 拉一场会议的最新状态。
       *
       * @param meetingId - 会议 id。
       * @returns 会议，或 undefined。
       */
      const pullMeeting = useCallback(async (meetingId) => {
        const result = await actions.readMeeting?.(meetingId);
        if (result === undefined || result === null || result.ok !== true) return undefined;
        return result.meeting;
      }, [actions]);

      /*
       * 会议进行中轮询：只有 running / summarizing 才需要高频拿进度。
       * paused / done / cancelled / failed 都是稳定态，不再轮询。
       */
      useEffect(() => {
        if (meeting === null) return undefined;
        if (meeting.status !== 'running' && meeting.status !== 'summarizing') return undefined;
        let alive = true;
        let timer = null;
        const tick = async () => {
          if (!alive) return;
          const next = await pullMeeting(meeting.id);
          if (!alive) return;
          if (next !== undefined) setMeeting(next);
          const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
          timer = setTimeout(tick, hidden ? POLL_HIDDEN_MS : POLL_MS);
        };
        timer = setTimeout(tick, POLL_MS);
        return () => {
          alive = false;
          if (timer !== null) clearTimeout(timer);
        };
      }, [meeting, pullMeeting]);

      /** 拉历史会议。 */
      const refreshHistory = useCallback(async () => {
        const result = await actions.listMeetings?.(activeWorkspace);
        if (result !== undefined && result !== null && result.ok === true) {
          setHistory(result.meetings ?? []);
        }
      }, [actions, activeWorkspace]);

      useEffect(() => {
        void refreshHistory();
      }, [refreshHistory]);

      /**
       * 删除一场会议。
       *
       * 未结束的会议由 Host 侧先取消（中断循环、清临时副本）再删文件，
       * 所以这里不需要先判断状态。
       *
       * @param row - 列表里的那一行。
       */
      const forgetMeeting = useCallback(async (row) => {
        if (row === undefined || row === null || busy) return;
        setBusy(true);
        const result = await actions.forgetMeeting?.(row.id);
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setFailure(typeof result?.reason === 'string' ? result.reason : t('meeting.forgetFailed'));
          return;
        }
        setFailure('');
        /* 删的是当前打开的这场就退回列表，否则只刷新历史。 */
        if (meeting !== null && meeting.id === row.id) {
          setMeeting(null);
          setView('list');
        }
        void refreshHistory();
      }, [actions, busy, meeting, refreshHistory, t]);

      /** 勾选 / 取消一个会话。 */
      const togglePick = useCallback((id) => {
        setPicked((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }, []);

      /** 开始会议。 */
      const start = useCallback(async () => {
        const participants = rows
          .filter((row) => picked.has(row.id))
          .map((row) => ({ sessionId: row.id, label: row.title !== undefined && row.title !== '' ? row.title : row.id.slice(0, 12) }));
        if (participants.length < 2) {
          setFailure(t('meeting.needTwo'));
          return;
        }
        if (topic.trim() === '') {
          setFailure(t('meeting.needTopic'));
          return;
        }
        setBusy(true);
        const result = await actions.startMeeting?.({
          workspaceId: activeWorkspace,
          topic: topic.trim(),
          participants,
        });
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setFailure(typeof result?.reason === 'string' ? result.reason : t('meeting.startFailed'));
          return;
        }
        setFailure('');
        setMeeting(result.meeting ?? null);
        setPicked(new Set());
        setView('detail');
      }, [actions, activeWorkspace, picked, rows, t, topic]);

      /** 取消会议（删掉临时副本）。 */
      const cancel = useCallback(async () => {
        if (meeting === null) return;
        await actions.cancelMeeting?.(meeting.id);
        const next = await pullMeeting(meeting.id);
        setMeeting(next ?? null);
        void refreshHistory();
      }, [actions, meeting, pullMeeting, refreshHistory]);

      /** 回到会议列表。 */
      const backToList = useCallback(() => {
        setMeeting(null);
        setFailure('');
        setView('list');
        void refreshHistory();
      }, [refreshHistory]);

      /** 从列表进入某一场；顺带按 id 拉最新状态。 */
      const openMeeting = useCallback(async (row) => {
        setFailure('');
        /*
         * 先用列表行兜底填齐详情需要的字段。
         *
         * 列表接口给的字段比详情少（没有 summary / note / participants），
         * 拉详情失败时如果直接把列表行当详情用，渲染 `meeting.summary.text`
         * 就会整页崩掉。
         */
        setMeeting({
          summary: null,
          note: '',
          turns: [],
          participants: [],
          autoContinue: false,
          round: 0,
          speaking: '',
          ...row,
        });
        setView('detail');
        const next = await pullMeeting(row.id);
        if (next !== undefined) setMeeting(next);
      }, [pullMeeting]);

      /**
       * 暂停时用户插话：说完立刻开下一轮。
       *
       * 一轮结束后最常见的动作就是「我补两句，再继续」，所以主入口是输入框
       * 而不是一个干巴巴的「下一轮」按钮。
       */
      const sayAndContinue = useCallback(async () => {
        const text = userInput.trim();
        if (meeting === null || text === '') return;
        setBusy(true);
        const result = await actions.sayMeeting?.(meeting.id, text);
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setFailure(typeof result?.reason === 'string' ? result.reason : t('meeting.sayFailed'));
          return;
        }
        setFailure('');
        setUserInput('');
        if (result.meeting !== undefined && result.meeting !== null) setMeeting(result.meeting);
        void refreshHistory();
      }, [actions, meeting, refreshHistory, t, userInput]);

      /** 用户不补充意见，直接推进下一轮。 */
      const nextRound = useCallback(async () => {
        if (meeting === null) return;
        setBusy(true);
        const result = await actions.continueMeeting?.(meeting.id);
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setFailure(typeof result?.reason === 'string' ? result.reason : t('meeting.roundFailed'));
          return;
        }
        setFailure('');
        if (result.meeting !== undefined && result.meeting !== null) setMeeting(result.meeting);
      }, [actions, meeting, t]);

      /** 切换「自动继续」；打开时后端会顺手把下一轮跑起来。 */
      const toggleAuto = useCallback(async (next) => {
        if (meeting === null) return;
        const result = await actions.setAutoContinue?.(meeting.id, next);
        if (result === undefined || result === null || result.ok !== true) {
          setFailure(typeof result?.reason === 'string' ? result.reason : t('meeting.roundFailed'));
          return;
        }
        setFailure('');
        if (result.meeting !== undefined && result.meeting !== null) setMeeting(result.meeting);
        void refreshHistory();
      }, [actions, meeting, refreshHistory, t]);

      /** 结束会议并让主持人汇总。 */
      const finish = useCallback(async () => {
        if (meeting === null) return;
        setBusy(true);
        const result = await actions.finishMeeting?.(meeting.id);
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setFailure(typeof result?.reason === 'string' ? result.reason : t('meeting.finishFailed'));
          return;
        }
        setFailure('');
        if (result.meeting !== undefined && result.meeting !== null) setMeeting(result.meeting);
        void refreshHistory();
      }, [actions, meeting, refreshHistory, t]);

      /* ── 渲染 ─────────────────────────────────────────────── */

      const wsSelect = (workspaceOptions ?? []).length <= 1 ? null : h('select', {
        key: 'ws',
        className: css.meetingWsSelect,
        value: activeWorkspace,
        onChange: (event) => setActiveWorkspace(event.target.value),
      }, (workspaceOptions ?? []).map((option) => h('option', { key: option.id, value: option.id }, option.label)));

      const head = h('div', { key: 'head', className: css.meetingHead },
        h('span', { key: 'title', className: css.meetingTitle }, t('meeting.title')),
        wsSelect);

      /* 会议详情：发言流水 + 操作。 */
      if (meeting !== null) {
        const canNext = meeting.status === 'paused';
        const canFinish = meeting.status === 'paused' || meeting.status === 'running';
        const running = meeting.status === 'running' || meeting.status === 'summarizing';
        /* 未开始：等用户开口，这是「用户先发言」的落点。 */
        const idle = meeting.status === 'idle';
        /*
         * 谁在思考：Host 每轮开跑前把当前发言者写进 `speaking`，这里换成名字。
         * 没有它的话，跑起来只有一排旧发言，看不出当前轮到谁。
         */
        const speakingLabel = (() => {
          if (!running || typeof meeting.speaking !== 'string' || meeting.speaking === '') return '';
          const who = (meeting.participants ?? []).find((item) => item.sessionId === meeting.speaking);
          if (who === undefined) return '';
          return who.label !== undefined && who.label !== '' ? who.label : meeting.speaking.slice(0, 12);
        })();
        return h('div', { className: css.meetingPanel },
          /*
           * 顶部显示会议主题本身，不再放「会议」标题和工作区下拉：
           * 进到某场会议里，用户关心的是「这是哪场会」，不是"再选一次工作区"。
           */
          h('div', { key: 'nav', className: css.meetingNav },
            h('button', {
              key: 'back',
              type: 'button',
              className: css.meetingBack,
              title: t('meeting.back'),
              'aria-label': t('meeting.back'),
              onClick: backToList,
            }, '‹'),
            h('span', {
              key: 'title',
              className: css.meetingTitle,
              title: meeting.topic,
            }, meeting.topic)),
          h('div', { key: 'meta', className: css.meetingMeta },
            h('span', { key: 'status', className: css.meetingStatus, 'data-status': meeting.status },
              STATUS_TEXT[meeting.status] ?? meeting.status),
            h('span', { key: 'round', className: css.meetingRound },
              t('meeting.roundLabel', { round: String(meeting.round) }))),
          speakingLabel === ''
            ? null
            : h('div', { key: 'speaking', className: css.meetingSpeaking },
                h('span', { key: 'dot', className: css.meetingSpeakingDot }),
                t('meeting.thinking', { name: speakingLabel })),
          failure === '' ? null : h('div', { key: 'fail', className: css.meetingError }, failure),
          meeting.note === '' ? null : h('div', { key: 'note', className: css.meetingNote }, meeting.note),

          h('div', { key: 'turns', className: css.meetingTurns },
            meeting.turns.length === 0
              ? h('div', { key: 'empty', className: css.meetingEmpty }, t('meeting.emptyTurns'))
              : meeting.turns.map((turn, index) => h('div', {
                  key: String(index) + turn.sessionId,
                  className: css.meetingTurn,
                  'data-status': turn.status,
                  /*
                   * 按发言人取一个稳定的色相：同一场会议里同一个人永远同色，
                   * 扫一眼就能把不同人的发言分开，不用去读名字。
                   */
                  'data-speaker': String(speakerTone(turn, meeting.participants ?? [])),
                },
                  h('div', { key: 'who', className: css.meetingTurnWho },
                    h('span', { key: 'name', className: css.meetingTurnName },
                      t('meeting.turnTag', { round: String(turn.round) }) + ' ' + turn.label),
                    turn.status === 'ok'
                      ? null
                      : h('span', { key: 'flag', className: css.meetingTurnFlag },
                          turn.status === 'timeout' ? t('meeting.timeout') : (turn.status === 'skipped' ? t('meeting.skipped') : t('meeting.failed')))),
                  h('div', { key: 'text', className: css.meetingTurnText },
                    turn.status === 'ok' ? turn.text : t('meeting.noSpeech')))),

            meeting.summary === null || meeting.summary === undefined
              ? null
              : h('div', { key: 'summary', className: css.meetingSummary },
                  h('div', { key: 'label', className: css.meetingSummaryLabel }, t('meeting.summaryLabel')),
                  h('div', { key: 'text', className: css.meetingSummaryText }, meeting.summary.text))),

          /*
           * 暂停时给用户一个输入框：一轮结束后最常见的动作是"我补两句，再继续"，
           * 不该只有干巴巴的「下一轮」按钮。
           */
          /*
           * 输入框在「暂停」和「未开始」时都出现：
           *   - paused：一轮结束后补两句再继续；
           *   - idle：新建完就等你开口，说完会议才真正开跑。
           */
          (canNext || idle) && meeting.autoContinue !== true
            ? h('div', { key: 'say', className: css.meetingSay },
                h('textarea', {
                  key: 'input',
                  className: css.meetingSayInput,
                  value: userInput,
                  /* 未开始时这句话是开场，占位文案也跟着换。 */
                  placeholder: idle ? t('meeting.openingSayPlaceholder') : t('meeting.sayPlaceholder'),
                  onChange: (event) => setUserInput(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                      event.preventDefault();
                      void sayAndContinue();
                    }
                  },
                }),
                h('button', {
                  key: 'send',
                  type: 'button',
                  className: css.meetingPrimary,
                  disabled: busy || userInput.trim() === '',
                  onClick: () => void sayAndContinue(),
                }, t('meeting.sayAndContinue')))
            : null,

          h('div', { key: 'auto', className: css.meetingAuto },
            h('label', { key: 'switch', className: css.meetingAutoLabel },
              h('input', {
                type: 'checkbox',
                checked: meeting.autoContinue === true,
                disabled: running,
                onChange: (event) => void toggleAuto(event.target.checked),
              }),
              h('span', { key: 'text' }, t('meeting.autoContinue'))),
            meeting.autoContinue === true
              ? h('span', { key: 'hint', className: css.meetingAutoHint },
                  t('meeting.autoHint', { max: String(meeting.maxRounds ?? 10) }))
              : null),

          h('div', { key: 'actions', className: css.meetingActions },
            running
              ? h('button', { key: 'cancel', type: 'button', className: css.meetingDanger, onClick: () => void cancel() },
                  t('meeting.stop'))
              : null,
            /* 不想补充意见时，也要能直接推进下一轮。 */
            canNext && meeting.autoContinue !== true
              ? h('button', { key: 'next', type: 'button', className: css.meetingSecondary, disabled: busy, onClick: () => void nextRound() },
                  /* 未开始时这个按钮是「开始讨论」，语义比重启一轮更准。 */
                  idle ? t('meeting.startDiscuss') : t('meeting.nextRound'))
              : null,
            canFinish
              ? h('button', { key: 'finish', type: 'button', className: css.meetingPrimary, disabled: busy, onClick: () => void finish() },
                  t('meeting.finish'))
              : null,
            /*
             * 不额外放「返回列表」按钮：左上角的 `‹` 就是返回，
             * 底部只留和当前状态相关的操作。
             */
            ));
      }

      /* 会议列表：进行中的排最前，其余按时间倒序。 */
      if (view === 'list') {
        const active = history.filter((row) => row.status === 'running' || row.status === 'summarizing');
        const pending = history.filter((row) => row.status === 'paused');
        const closed = history.filter((row) => row.status !== 'running' && row.status !== 'summarizing' && row.status !== 'paused');
        const ordered = [...active, ...pending, ...closed];
        const rowOf = (row) => {
          const tone = STATUS_TONE[row.status] ?? 'done';
          const created = shortTime(row.createdAt);
          return h('div', {
            key: row.id,
            className: css.meetingRow,
            'data-tone': tone,
          },
            /* 左侧状态点：四档用颜色 + 形状区分，不看文字也能扫。 */
            h('span', { key: 'dot', className: css.meetingRowDot, 'data-tone': tone, title: STATUS_TEXT[row.status] ?? row.status }),
            h('button', {
              key: 'open',
              type: 'button',
              className: css.meetingRowOpen,
              onClick: () => void openMeeting(row),
            },
              h('span', { key: 'topic', className: css.meetingRowTopic }, row.topic),
              h('span', { key: 'sub', className: css.meetingRowSub },
                (STATUS_TEXT[row.status] ?? row.status)
                + ' · '
                + t('meeting.roundLabel', { round: String(row.round) })
                + ' · '
                + t('meeting.speakerCount', { count: String(row.turns.length) })
                + (created === '' ? '' : ' · ' + created))),
            h('button', {
              key: 'forget',
              type: 'button',
              className: css.meetingRowForget,
              title: t('meeting.forget'),
              'aria-label': t('meeting.forget'),
              disabled: busy,
              onClick: (event) => {
                /* 别让点击冒泡到整行，否则会顺手把会议打开。 */
                event.stopPropagation();
                void forgetMeeting(row);
              },
            }));
        };
        return h('div', { className: css.meetingPanel },
          head,
          failure === '' ? null : h('div', { key: 'fail', className: css.meetingError }, failure),
          h('button', {
            key: 'new',
            type: 'button',
            className: css.meetingPrimary,
            /*
             * 开新会议必须清掉上一次的草稿。
             *
             * topic / picked 都活在组件里，不清的话这次打开还是上次那份主题
             * 和勾选，用户以为系统自动填了内容。
             */
            onClick: () => {
              setFailure('');
              setTopic('');
              setPicked(new Set());
                    setView('new');
            },
          }, t('meeting.newMeeting')),
          ordered.length === 0
            ? h('div', { key: 'empty', className: css.meetingEmpty }, t('meeting.noMeetings'))
            : h('div', { key: 'rows', className: css.meetingRows }, ordered.map(rowOf)));
      }

      /* 新建会议：主题 + 勾选。 */
      const pickable = rows.filter((row) => !blockedIds.has(row.id));
      return h('div', { className: css.meetingPanel },
        /*
         * 新建页不再放「会议」标题和工作区下拉：右栏外面已经选了工作区，
         * 再摆一个同样的选择器既重复又占地方。只留返回 + 一句标题。
         */
        h('div', { key: 'nav', className: css.meetingNav },
          h('button', {
            key: 'back',
            type: 'button',
            className: css.meetingBack,
            title: t('meeting.back'),
            'aria-label': t('meeting.back'),
            onClick: backToList,
          }, '‹'),
          /*
           * 顶部显示**用户输入的会议主题**，一行、超长省略。
           *
           * 没填主题时退回「召开会议」这句提示，位置不空着。这样上方不会再
           * 出现一句固定的「新建会议」再跟一个「会议主题」标签 —— 标题本身
           * 就是主题。
           */
          /*
           * 顶部就是「会议主题」的预览：填了显示主题（单行省略），
           * 没填就什么都不显示 —— 不再摆一句固定的「召开会议」占位。
           */
          topic.trim() === ''
            ? null
            : h('span', {
                key: 'title',
                className: css.meetingTitle,
                title: topic.trim(),
              }, topic.trim())),
        h('textarea', {
          key: 'topic',
          className: css.meetingTopicInput,
          value: topic,
          placeholder: t('meeting.topicPlaceholder'),
          onChange: (event) => setTopic(event.target.value),
        }),
        h('div', { key: 'picks', className: css.meetingPicks },
          h('div', { key: 'picks-head', className: css.meetingPicksHead },
            h('span', { key: 'label', className: css.meetingLabel }, t('meeting.participants')),
            h('span', { key: 'count', className: css.meetingCount },
              String(picked.size) + ' / ' + String(rows.length))),
          rows.length === 0
            ? h('div', { key: 'empty', className: css.meetingEmpty }, t('meeting.noSessions'))
            : rows.map((row) => {
                const blocked = blockedIds.has(row.id);
                const title = row.title !== undefined && row.title !== '' ? row.title : row.id.slice(0, 12);
                return h('label', {
                  key: row.id,
                  className: cx(css.meetingPick, blocked ? css.meetingPickBlocked : null),
                  'data-blocked': blocked ? 'true' : undefined,
                },
                  h('input', {
                    type: 'checkbox',
                    checked: picked.has(row.id),
                    disabled: blocked,
                    onChange: () => togglePick(row.id),
                  }),
                  h('span', { key: 'name', className: css.meetingPickName }, title),
                  blocked
                    ? h('span', { key: 'flag', className: css.meetingPickFlag }, t('meeting.busy'))
                    : null);
              })),
        failure === '' ? null : h('div', { key: 'fail', className: css.meetingError }, failure),
        h('button', {
          key: 'start',
          type: 'button',
          className: css.meetingPrimary,
          disabled: busy || picked.size < 2 || pickable.length < 2,
          onClick: () => void start(),
        }, t('meeting.start')),
      );
    });
    MeetingPanel.displayName = 'MeetingPanel';

    return { MeetingPanel, STATUS_TEXT };
  },
});
