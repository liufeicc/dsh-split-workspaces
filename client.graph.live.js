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

    /** 卡片条上认为「活跃」的阶段。 */
    const ACTIVE_PHASES = new Set(['running', 'blocked', 'paused']);

    /**
     * 空闲会话的保留窗口（毫秒）。
     *
     * 只显示「正在跑」会把刚跑完的会话立刻从条上抹掉 —— 用户刚发完一句话、它三秒
     * 就答完了，面板反而空了。所以最近 30 分钟有过活动的会话也留在条上，
     * 只是显示成灰色的「空闲 · X 前」。
     */
    const RECENT_MS = 30 * 60 * 1000;

    /** 阶段排序：正在跑的排最前，空闲的排最后。 */
    const PHASE_ORDER = { running: 0, blocked: 1, paused: 2, idle: 3, cold: 4 };

    /**
     * 从状态表里挑出要显示的会话。
     *
     * @param cards - 画布卡片 `[{ id, label }]`。
     * @param states - `{ [id]: { phase } }`。
     * @returns 活跃会话数组，保持画布顺序。
     */
    function activeCards(cards, states, now) {
      if (!Array.isArray(cards)) return [];
      const at = Number.isFinite(now) ? now : Date.now();
      const kept = cards.filter((card) => {
        const state = states === null || states === undefined ? undefined : states[card.id];
        if (state === undefined) return false;
        if (ACTIVE_PHASES.has(state.phase)) return true;
        /* 刚跑完的会话再留一会儿，见 RECENT_MS 的说明。 */
        return Number.isFinite(state.updatedAt) && at - state.updatedAt <= RECENT_MS;
      });
      return kept.sort((left, right) => {
        const a = states[left.id] ?? {};
        const b = states[right.id] ?? {};
        const order = (PHASE_ORDER[a.phase] ?? 9) - (PHASE_ORDER[b.phase] ?? 9);
        if (order !== 0) return order;
        return (Number.isFinite(b.updatedAt) ? b.updatedAt : 0) - (Number.isFinite(a.updatedAt) ? a.updatedAt : 0);
      });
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
        const before = previous === null || previous === undefined ? undefined : previous[card.id];
        const after = next === null || next === undefined ? undefined : next[card.id];
        if (after === undefined) continue;
        const beforeRevision = before === undefined ? -1 : before.revision;
        if (after.revision === beforeRevision) continue;
        const at = Number.isFinite(after.updatedAt) ? after.updatedAt : 0;
        if (at >= bestAt) {
          bestAt = at;
          best = card.id;
        }
      }
      return best;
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
      const followingRef = useRef(true);
      const statesRef = useRef(null);
      const stripRef = useRef(null);
      const contentRef = useRef(null);
      const chipRefs = useRef(new Map());

      const ids = useMemo(() => (Array.isArray(cards) ? cards.map((card) => card.id) : []), [cards]);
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
        if (!supported) return undefined;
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
              if (changed !== '' && followingRef.current) setSelected(changed);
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
      }, [actions, ids, cards, supported]);

      /* 选中的会话如果掉出活跃列表，退回第一个活跃会话。 */
      const live = activeCards(cards, states, Date.now());
      useEffect(() => {
        if (live.length === 0) {
          setSelected('');
          return;
        }
        if (selected === '' || !live.some((card) => card.id === selected)) setSelected(live[0].id);
      }, [live, selected]);

      /* 选中会话的内容：跟着 revision 变才重新拉。 */
      const revision = selected === '' || states === null ? 0 : (states[selected]?.revision ?? 0);
      useEffect(() => {
        if (!supported || selected === '') {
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
      }, [actions, selected, revision, supported]);

      /* 选中卡片的横向滚动：只滚卡片条，不滚页面。 */
      useEffect(() => {
        if (selected === '') return;
        const chip = chipRefs.current.get(selected);
        if (chip === undefined || chip === null) return;
        chip.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
      }, [selected]);

      /** 鼠标进内容区就停止跟随；离开恢复。 */
      const onEnterContent = useCallback(() => { followingRef.current = false; }, []);
      const onLeaveContent = useCallback(() => { followingRef.current = true; }, []);

      const current = live.find((card) => card.id === selected);
      const inputText = content?.input?.text ?? '';
      const answerText = content?.answer?.text ?? '';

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

      return h('div', { className: 'dshSplitWs_live' },
        h('div', { key: 'strip', className: 'dshSplitWs_liveStrip', ref: stripRef },
          live.map((card) => h('button', {
            key: card.id,
            type: 'button',
            ref: (node) => {
              if (node === null || node === undefined) chipRefs.current.delete(card.id);
              else chipRefs.current.set(card.id, node);
            },
            className: 'dshSplitWs_liveChip',
            'data-phase': states?.[card.id]?.phase ?? 'idle',
            'data-active': card.id === selected ? 'true' : undefined,
            title: card.label,
            onClick: () => {
              setSelected(card.id);
              followingRef.current = true;
            },
          },
            h('span', { key: 'dot', className: 'dshSplitWs_liveDot', 'aria-hidden': 'true' }),
            h('span', { key: 'name', className: 'dshSplitWs_liveName' }, card.label)))),
        failure === '' ? null : h('div', { key: 'fail', className: 'dshSplitWs_liveError' }, failure),
        h('div', {
          key: 'body',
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
              : phaseText(states?.[selected]?.phase, t))),
          h('div', { key: 'input', className: 'dshSplitWs_livePane dshSplitWs_liveInput' },
            h('span', { key: 'label', className: 'dshSplitWs_liveLabel' }, t('graph.live.input')),
            h('div', { key: 'text', className: 'dshSplitWs_liveText' },
              inputText === ''
                ? h('span', { className: 'dshSplitWs_liveMuted' }, t('graph.live.noInput'))
                : inputText)),
          h('div', { key: 'answer', className: 'dshSplitWs_livePane dshSplitWs_liveAnswer' },
            h('span', { key: 'label', className: 'dshSplitWs_liveLabel' }, t('graph.live.answer')),
            h('div', { key: 'text', className: 'dshSplitWs_liveText' },
              answerText === ''
                ? h('span', { className: 'dshSplitWs_liveMuted' }, t('graph.live.noAnswer'))
                : answerText))));
    }

    return { GraphLive, activeCards, latestChange, phaseText, agoText, POLL_MS, RECENT_MS };
  },
});
